import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import './App.css';
import './vex.css';

import { useLibrary } from './hooks/useLibrary';
import { usePlayback } from './hooks/usePlayback';
import { useDebounced } from './hooks/useDebounced';
import { useTheme } from './hooks/useTheme';
import { Sidebar } from './features/sidebar/Sidebar';
import { FieldCanvas, type LogOverlay, type StepPath } from './features/canvas/FieldCanvas';
import { LogPanel, type LoadedLog } from './features/log/LogPanel';
import { TelemetryLogError, parseTelemetryCsv } from './log/telemetryCsv';
import { RobotRunError, robotRun } from './log/robotRun';
import { compareRun, type Comparison } from './log/compareGhost';
import { Toolbar } from './features/canvas/Toolbar';
import { PointList } from './features/inspector/PointList';
import { Inspector } from './features/inspector/Inspector';
import { AutonPanel } from './features/inspector/AutonPanel';
import { CodeView } from './features/inspector/CodeView';
import { Icon } from './components/Icon';
import { appendPoint, movePoint, removePoints, rotate180, stepView } from './editor/pathOps';
import { autonCode, exitsOf, pathCode, type SimStep } from './editor/codegen';
import { estimatesFor, routeEstimates, simulateSteps } from './editor/ghost';
import type { PathDefinition } from './editor/types';

const GRID = 'pw:grid';
const SPEED = 'pw:speedColors';
const TAB = 'pw:tab';
const EMPTY: PathDefinition = { points: [], params: null };

type Tab = 'edit' | 'code' | 'log';

const readPref = (key: string, on: string, fallback: boolean) => {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : v === on;
  } catch {
    return fallback;
  }
};

export default function App() {
  const lib = useLibrary();
  const { theme, toggle: toggleTheme } = useTheme();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [hoverStep, setHoverStep] = useState<number | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const [grid, setGrid] = useState(() => readPref(GRID, 'on', false));
  const [speedColors, setSpeedColors] = useState(() => readPref(SPEED, 'on', false));
  const [tab, setTab] = useState<Tab>(() => (readPref(TAB, 'code', false) ? 'code' : 'edit'));
  const [naming, setNaming] = useState<{ auton: string | null; at?: number } | null>(null);
  const [log, setLog] = useState<LoadedLog | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [logSync, setLogSync] = useState(true);
  const toggleGrid = () => setGrid(g => !g);
  const toggleSpeedColors = () => setSpeedColors(s => !s);

  useEffect(() => {
    try {
      localStorage.setItem(GRID, grid ? 'on' : 'off');
      localStorage.setItem(SPEED, speedColors ? 'on' : 'off');
      localStorage.setItem(TAB, tab);
    } catch {}
  }, [grid, speedColors, tab]);

  const {
    focus, paths, currentPath: path, currentPathName, currentAuton, currentAutonName, rotated,
    selection, setSelection, selectedIndex, setSelectedIndex, update,
  } = lib;
  const editing = currentPathName != null && !!paths[currentPathName];
  const activeStep = focus?.kind === 'step' ? focus.step : null;

  const steps: StepPath[] = useMemo(
    () => (currentAuton
      ? currentAuton.steps.flatMap((s, k) => (paths[s.path] ? [{ step: k, def: stepView(paths[s.path], s) }] : []))
      : []),
    [currentAuton, paths],
  );

  const autonView = focus?.kind === 'auton' && !!currentAuton;
  const simSteps: SimStep[] = useMemo(() => {
    if (autonView) return currentAuton!.steps.map(s => ({ def: paths[s.path] ?? EMPTY, rotate: s.rotate }));
    return editing ? [{ def: path }] : [];
  }, [autonView, currentAuton, paths, path, editing]);
  const limit = currentAuton?.skills ? 60 : 15;
  const ghost = useMemo(() => simulateSteps(simSteps, lib.robot, limit), [simSteps, lib.robot, limit]);

  const logAuton = log?.run.route?.auton ?? null;
  const otherAuton = logAuton && logAuton !== currentAutonName && lib.autons[logAuton] ? logAuton : null;
  const logHere = !!log && !!currentAuton && !otherAuton && autonView;
  const cmpPaths = useDebounced(paths, 300);
  const cmpRobot = useDebounced(lib.robot, 300);
  const cmp: Comparison | null = useMemo(() => {
    if (!log || !logHere || !currentAutonName || !currentAuton) return null;
    try {
      return compareRun(log.run, { name: currentAutonName, auton: currentAuton, paths: cmpPaths, robot: log.codeRobot, drive: cmpRobot });
    } catch (e) {
      console.error(e);
      return null;
    }
  }, [log, logHere, currentAutonName, currentAuton, cmpPaths, cmpRobot]);
  const logOverlay: LogOverlay | null = useMemo(() => (log && logHere
    ? {
      track: log.run.track,
      marks: [
        ...log.run.events.map(e => ({ x: e.at.x, y: e.at.y, kind: 'stall' as const })),
        ...log.run.resets.filter(r => r.skipped).map(r => ({ x: r.at.x, y: r.at.y, kind: 'skipped' as const })),
      ],
      ghostTime: logSync ? cmp?.sync ?? null : null,
    }
    : null), [log, logHere, logSync, cmp]);
  const playback = usePlayback(ghost, logOverlay?.track.duration ?? 0);

  const loadLog = async (file: File) => {
    try {
      const run = robotRun(parseTelemetryCsv(await file.text()));
      setLog({ file: file.name, run, codeRobot: lib.robot });
      setLogError(null);
    } catch (e) {
      const known = e instanceof TelemetryLogError || e instanceof RobotRunError;
      setLogError(`${file.name}: ${known ? (e as Error).message : `couldn't read it (${(e as Error).message})`}`);
    }
    setTab('log');
  };
  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  const onDrop = (e: DragEvent) => {
    const file = [...e.dataTransfer.files].find(f => /\.csv$/i.test(f.name));
    if (!file) return;
    e.preventDefault();
    void loadLog(file);
  };
  const pointTimeouts = useMemo(() => (autonView ? [] : ghost.timeouts.map(t => t.point)), [ghost, autonView]);
  const stepTimeouts = useMemo(() => (autonView ? [...new Set(ghost.timeouts.map(t => t.step))] : []), [ghost, autonView]);

  const focusKey = JSON.stringify(focus);
  const stopPlayback = useRef(playback.stop);
  stopPlayback.current = playback.stop;
  useEffect(() => {
    stopPlayback.current();
    setHoverIndex(null);
    setHoverStep(null);
  }, [focusKey]);

  const robot = lib.robot;
  const autonEstimates = useMemo(
    () => (currentAuton ? routeEstimates(currentAuton.steps.map(s => ({ def: paths[s.path] ?? EMPTY, rotate: s.rotate })), robot) : null),
    [currentAuton, paths, robot],
  );
  const code = useMemo(() => {
    const opts = {
      clawOffset: robot.clawOffset, goalOffset: robot.goalOffset, exits: exitsOf(robot), telemetry: robot.logMarks >= 1, mech: (robot.mechCode ?? 0) >= 1,
      frame: robot.frame ?? 'standard', library: robot.library ?? 'lemlib',
      estimates: (def: PathDefinition) => estimatesFor(def, robot),
    };
    if (currentAutonName && currentAuton) return autonCode(currentAutonName, currentAuton, paths, { ...opts, estimates: autonEstimates ?? opts.estimates });
    if (currentPathName && paths[currentPathName]) return pathCode(currentPathName, paths[currentPathName], opts);
    return '';
  }, [currentAutonName, currentAuton, currentPathName, paths, robot, autonEstimates]);
  const estimates = useMemo(() => estimatesFor(editing ? path : EMPTY, robot), [editing, path, robot]);

  const addPoint = () => {
    if (!editing) return;
    update(appendPoint(path));
    setSelectedIndex(path.points.length);
  };

  /** Delete the selected point, or the whole selected group (one undo step). */
  const deleteSelected = () => {
    if (!editing || selection.length === 0) return;
    update(removePoints(path, selection));
    setSelection([]);
  };

  const reorder = (from: number, to: number) => {
    update(movePoint(path, from, to));
    const order = path.points.map((_, i) => i);
    const [m] = order.splice(from, 1);
    order.splice(to, 0, m);
    setSelection(selection.map(i => order.indexOf(i)));
  };

  const stepSelection = (dir: 1 | -1) => {
    const n = path.points.length;
    if (!editing || !n) return;
    setSelectedIndex(selectedIndex == null ? (dir > 0 ? 0 : n - 1) : Math.max(0, Math.min(n - 1, selectedIndex + dir)));
  };

  const openStep = (k: number) => {
    if (currentAutonName) lib.setFocus({ kind: 'step', auton: currentAutonName, step: k });
  };

  const setStepRotate = (v: boolean) => {
    if (focus?.kind !== 'step' || !currentAuton) return;
    lib.updateAuton(focus.auton, {
      ...currentAuton,
      steps: currentAuton.steps.map((s, j) => (j === focus.step ? { ...s, rotate: v ? true : undefined } : s)),
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      const k = e.key.toLowerCase();

      if (mod && k === 's') {
        e.preventDefault();
        void lib.saveAll();
        return;
      }
      if (typing) return;

      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) lib.redo();
        else lib.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        lib.redo();
      } else if (mod) {
        return;
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        deleteSelected();
      } else if (e.key === 'Escape') {
        if (selection.length === 0 && focus?.kind === 'step') lib.setFocus({ kind: 'auton', auton: focus.auton });
        else setSelectedIndex(null);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        stepSelection(e.key === 'ArrowDown' ? 1 : -1);
      } else if (e.key === ' ') {
        e.preventDefault();
        playback.playPause();
      } else if (k === 'f') {
        setFitToken(t => t + 1);
      } else if (k === 'g') {
        toggleGrid();
      } else if (k === 'v') {
        toggleSpeedColors();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!lib.ready) return <div className="welcome" />;

  const pathDirty = currentPathName != null && lib.dirty.has(`path:${currentPathName}`);
  const autonDirty = currentAutonName != null && lib.dirty.has(`auton:${currentAutonName}`);
  const hint = !focus ? 'Pick or make an auton on the left'
    : focus.kind === 'auton' ? 'Add paths to this auton with + on the right'
      : 'Double-click the field to add points';

  return (
    <div className={`app ${tab === 'code' ? 'code-open' : tab === 'log' ? 'log-open' : ''}`} onDragOver={onDragOver} onDrop={onDrop}>
      <Sidebar lib={lib} theme={theme} onToggleTheme={toggleTheme} grid={grid} onToggleGrid={toggleGrid}
        speedColors={speedColors} onToggleSpeedColors={toggleSpeedColors}
        onNewPath={(auton, at) => setNaming({ auton, at })} naming={naming} onNamingDone={() => setNaming(null)} />

      <main className="stage">
        <FieldCanvas
          path={editing ? path : null}
          steps={steps}
          activeStep={activeStep}
          hoverStep={hoverStep}
          onHoverStep={setHoverStep}
          onPickStep={openStep}
          selectedIndex={selectedIndex}
          selection={selection}
          hoverIndex={hoverIndex}
          onSelect={setSelectedIndex}
          onSelectMany={setSelection}
          onHover={setHoverIndex}
          update={update}
          checkpoint={lib.checkpoint}
          playback={playback}
          timeouts={pointTimeouts}
          fitToken={fitToken}
          theme={theme}
          robot={lib.robot}
          grid={grid}
          speedColors={speedColors}
          emptyHint={hint}
          log={logOverlay}
        />
        {focus && (
          <div className={`crumbs ${focus.kind === 'step' ? 'has-back' : ''}`}>
            {focus.kind === 'step' && (
              <button type="button" className="crumb-back" title="Back to the auton (Esc)"
                onClick={() => lib.setFocus({ kind: 'auton', auton: focus.auton })}>
                <Icon name="chevron" size={12} />
              </button>
            )}
            {currentAutonName ? (
              <button type="button" className={`crumb ${focus.kind === 'auton' ? 'here' : ''}`}
                onClick={() => lib.setFocus({ kind: 'auton', auton: currentAutonName })}>{currentAutonName}</button>
            ) : <span className="crumb">Paths</span>}
            {focus.kind === 'step' && <><span className="crumb-sep">/</span><span className="crumb here">{activeStep! + 1} · {currentPathName}</span></>}
            {focus.kind === 'path' && <><span className="crumb-sep">/</span><span className="crumb here">{currentPathName}</span></>}
            {rotated && <span className="crumb-tag" title="This auton drives the path turned 180°"><Icon name="rotate" size={12} />180°</span>}
          </div>
        )}
        {(editing || autonView) && (
          <Toolbar
            playback={playback}
            limit={limit}
            timeouts={ghost.timeouts.length}
            dirty={lib.dirty.size > 0}
            editing={editing}
            onAdd={addPoint}
            onRotate={() => update(rotate180(path))}
            onFit={() => setFitToken(t => t + 1)}
            onSave={() => void lib.saveAll()}
            robotDuration={logOverlay ? logOverlay.track.duration : null}
          />
        )}
      </main>

      <aside className="panel right">
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'edit'} className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>
            <Icon name={autonView ? 'folder' : 'route'} size={14} />
            {autonView ? 'Auton' : 'Path'}
            {(autonView ? autonDirty : pathDirty) && <span className="dirty-dot" />}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'code'} className={tab === 'code' ? 'on' : ''} onClick={() => setTab('code')}>
            <Icon name="code" size={14} />
            Code
          </button>
          <button type="button" role="tab" aria-selected={tab === 'log'} className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}
            title="A robot run from its SD-card log, next to the ghost">
            <Icon name="log" size={14} />
            Log
            {log && <span className="dirty-dot" />}
          </button>
        </div>
        {tab === 'log' ? (
          <LogPanel
            log={log}
            cmp={cmp}
            error={logError}
            otherAuton={otherAuton}
            inStep={focus?.kind === 'step' && !otherAuton}
            onOpenAuton={name => lib.setFocus({ kind: 'auton', auton: name })}
            onLoad={file => void loadLog(file)}
            onClear={() => {
              setLog(null);
              setLogError(null);
            }}
            sync={logSync}
            onSync={setLogSync}
            onSeek={t => playback.seek(t)}
            robot={robot}
            onUseSettings={patch => lib.setRobot(patch)}
          />
        ) : tab === 'code' ? (
          code ? <CodeView code={code} label={currentAutonName ?? currentPathName ?? ''} /> : <div className="empty pad">Open an auton or a path</div>
        ) : autonView ? (
          <AutonPanel
            name={currentAutonName!}
            auton={currentAuton!}
            paths={paths}
            update={(def, mode) => lib.updateAuton(currentAutonName!, def, mode)}
            onOpenStep={openStep}
            hoverStep={hoverStep}
            onHoverStep={setHoverStep}
            onNewPath={at => setNaming({ auton: currentAutonName, at })}
            onInsert={(at, p) => lib.insertStep(currentAutonName!, at, p)}
            onRemove={k => lib.removeStep(currentAutonName!, k)}
            onMove={(from, to) => lib.moveStep(currentAutonName!, from, to)}
            duration={ghost.duration}
            timeoutSteps={stepTimeouts}
            offsets={robot}
          />
        ) : editing ? (
          <>
            <PointList
              path={path}
              selectedIndex={selectedIndex}
              selection={selection}
              hoverIndex={hoverIndex}
              onSelect={setSelectedIndex}
              onHover={setHoverIndex}
              onAdd={addPoint}
              onMove={reorder}
              timeouts={pointTimeouts}
              offsets={robot}
            />
            <Inspector
              path={path}
              name={currentPathName!}
              selectedIndex={selectedIndex}
              selectionCount={selection.length}
              onDeleteSelection={deleteSelected}
              update={update}
              onSelect={setSelectedIndex}
              duration={ghost.duration}
              estimates={estimates}
              offsets={robot}
              exits={exitsOf(robot)}
              auton={focus?.kind === 'step' && currentAutonName
                ? { name: currentAutonName, rotated, first: focus.step === 0, onRotate: setStepRotate }
                : null}
            />
          </>
        ) : (
          <div className="empty pad">Nothing open</div>
        )}
      </aside>
    </div>
  );
}
