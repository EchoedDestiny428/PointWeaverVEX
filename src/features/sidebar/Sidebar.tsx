import { Fragment, useEffect, useRef, useState } from 'react';
import type { LibraryState } from '../../hooks/useLibrary';
import type { Theme } from '../../hooks/useTheme';
import { ROBOT_FIELDS, type CodeFrame, type CodeLibrary, type NumericRobotKey, type RobotConfig } from '../../robot/config';
import { store } from '../../editor/store';
import { LOADERS, LOADER_NOMINAL, type LoaderOffsets } from '../../editor/targets';
import { folderOf, leafOf } from '../../editor/names';
import type { AutonDefinition } from '../../editor/types';
import { Icon, IconButton } from '../../components/Icon';
import { NumberField, Segmented } from '../../components/Controls';
import { MenuButton } from '../../components/Menu';

interface Props {
  lib: LibraryState;
  theme: Theme;
  onToggleTheme: () => void;
  grid: boolean;
  onToggleGrid: () => void;
  speedColors: boolean;
  onToggleSpeedColors: () => void;
  onNewPath: (auton: string | null, at?: number) => void;
  naming: { auton: string | null; at?: number } | null;
  onNamingDone: () => void;
}

const DRAG_TYPE = 'application/x-pointweaver-path';

/** Inline name box. Submits once (Enter or blur), Escape cancels. */
function InlineInput({ initial, placeholder, onSubmit, onDone }: {
  initial: string;
  placeholder?: string;
  onSubmit: (v: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = async (submit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (submit && value.trim() && value.trim() !== initial) await onSubmit(value);
    onDone();
  };
  return (
    <input autoFocus className="inline-input" placeholder={placeholder} value={value} onChange={e => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={e => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }} />
  );
}

const shortDir = (dir: string) => {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('\\');
};

/** The auton's paths in the order it first runs them, each with how many times it runs it. */
const autonPaths = (auton: AutonDefinition | undefined) => {
  const uses = new Map<string, number>();
  for (const s of auton?.steps ?? []) uses.set(s.path, (uses.get(s.path) ?? 0) + 1);
  return [...uses.entries()];
};

/**
 * Where an auton's new paths go on disk: the folder its paths share (skills-148/...), or one named after the auton
 * when it has none yet. Paths named with a / keep their own folder.
 */
const folderFor = (name: string, auton: AutonDefinition | undefined) => {
  const folders = [...new Set((auton?.steps ?? []).map(s => folderOf(s.path)))];
  if (folders.length === 1) return folders[0];
  return folders.length === 0 ? name : '';
};
const inAutonFolder = (raw: string, auton: string, def: AutonDefinition | undefined) => {
  if (raw.includes('/')) return raw;
  const folder = folderFor(auton, def);
  return folder ? `${folder}/${raw.trim()}` : raw;
};

const GROUPS = [
  { key: 'match', label: 'Match', time: '15 s', skills: false },
  { key: 'skills', label: 'Skills', time: '60 s', skills: true },
] as const;

export function Sidebar({
  lib, theme, onToggleTheme, grid, onToggleGrid, speedColors, onToggleSpeedColors, onNewPath, naming, onNamingDone,
}: Props) {
  const [creatingAuton, setCreatingAuton] = useState<'match' | 'skills' | null>(null);
  const [renaming, setRenaming] = useState<{ kind: 'path' | 'auton'; name: string } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [robotOpen, setRobotOpen] = useState(false);
  const [fieldOpen, setFieldOpen] = useState(false);
  const { focus, autons, paths } = lib;

  const current = lib.currentAutonName;
  useEffect(() => {
    if (current && !expanded.has(current)) setExpanded(new Set(expanded).add(current));
  }, [current]);

  const [linkedName, setLinked] = useState<string | null>(current);
  useEffect(() => {
    if (current) setLinked(current);
  }, [current]);
  const linkedAuton = linkedName ? autons[linkedName] : undefined;
  const linked = linkedAuton ? linkedName : null;
  const shown = linkedAuton ? autonPaths(linkedAuton) : [];

  const toggle = (name: string) => {
    const next = new Set(expanded);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setExpanded(next);
  };

  const addStep = (auton: string, path: string) => {
    const a = autons[auton];
    if (!a) return;
    lib.updateAuton(auton, { ...a, steps: [...a.steps, { path }] });
    setExpanded(new Set(expanded).add(auton));
  };

  const autonNames = Object.keys(autons).sort((a, b) => a.localeCompare(b));
  const pathNames = Object.keys(paths).sort((a, b) => a.localeCompare(b));
  const newPathIn = (auton: string, at?: number) => (v: string) => lib.createPath(inAutonFolder(v, auton, autons[auton]), auton, at);

  const pathRow = (name: string, uses: number) => {
    const active = focus?.kind === 'path' && focus.path === name;
    const missing = !paths[name];
    if (renaming?.kind === 'path' && renaming.name === name) {
      const folder = folderOf(name);
      return (
        <div key={name} className="list-row editing">
          <InlineInput initial={leafOf(name)} onSubmit={v => lib.renamePath(name, v.includes('/') || !folder ? v : `${folder}/${v.trim()}`)}
            onDone={() => setRenaming(null)} />
        </div>
      );
    }
    return (
      <div key={name} className={['list-row', active && 'selected', missing && 'missing'].filter(Boolean).join(' ')} draggable={!missing}
        title={missing ? `"${name}" is missing` : `${name}\nClick to open it on its own; drag onto an auton to add it there`}
        onDragStart={e => {
          e.dataTransfer.setData(DRAG_TYPE, name);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={() => !missing && lib.setFocus({ kind: 'path', path: name })}
        onDoubleClick={() => !missing && setRenaming({ kind: 'path', name })}>
        <Icon name="route" size={14} />
        <span className="grow ellipsis">{leafOf(name)}</span>
        {uses > 1 && <span className="uses" title={`${linked} runs it ${uses} times`}>{uses}×</span>}
        {lib.dirty.has(`path:${name}`) && <span className="dirty-dot" title="Saving…" />}
        {!missing && (
          <span className="row-actions" onClick={e => e.stopPropagation()}>
            {linked && <IconButton icon="addPath" title={`Run it once more, at the end of ${linked}`} onClick={() => addStep(linked, name)} />}
            <IconButton icon="pencil" title="Rename (every auton follows)" onClick={() => setRenaming({ kind: 'path', name })} />
            <IconButton icon="x" title="Delete path" onClick={() => lib.deletePath(name)} />
          </span>
        )}
      </div>
    );
  };

  const autonRow = (name: string) => {
    const auton = autons[name];
    const open = expanded.has(name);
    const active = focus?.kind === 'auton' && focus.auton === name;
    if (renaming?.kind === 'auton' && renaming.name === name) {
      return (
        <div key={name} className="list-row editing">
          <InlineInput initial={name} onSubmit={v => lib.renameAuton(name, v)} onDone={() => setRenaming(null)} />
        </div>
      );
    }
    return (
      <Fragment key={name}>
        <div
          className={['list-row auton-row', active && 'selected', dropOn === name && 'drop-into'].filter(Boolean).join(' ')}
          onClick={() => lib.setFocus({ kind: 'auton', auton: name })}
          onDoubleClick={() => setRenaming({ kind: 'auton', name })}
          onDragOver={e => {
            if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setDropOn(name);
          }}
          onDragLeave={() => setDropOn(d => (d === name ? null : d))}
          onDrop={e => {
            const path = e.dataTransfer.getData(DRAG_TYPE);
            setDropOn(null);
            if (path) {
              e.preventDefault();
              addStep(name, path);
            }
          }}
        >
          <button type="button" className={`chevron ${open ? 'open' : ''}`} aria-label={open ? 'Fold' : 'Unfold'}
            onClick={e => {
              e.stopPropagation();
              toggle(name);
            }}>
            <Icon name="chevron" size={12} />
          </button>
          <span className="grow ellipsis">{name}</span>
          {lib.dirty.has(`auton:${name}`) && <span className="dirty-dot" title="Saving…" />}
          <span className="row-actions" onClick={e => e.stopPropagation()}>
            <IconButton icon="pencil" title="Rename" onClick={() => setRenaming({ kind: 'auton', name })} />
            <IconButton icon="x" title="Delete auton" onClick={() => lib.deleteAuton(name)} />
          </span>
        </div>
        {open && (
          <div className={`sub-list ${active || current === name ? 'selected' : ''}`}>
            {auton.steps.map((s, k) => {
              const on = focus?.kind === 'step' && focus.auton === name && focus.step === k;
              const namingHere = naming?.auton === name && naming.at === k + 1 && k + 1 < auton.steps.length;
              return (
                <Fragment key={k}>
                  <div className={`sub-row ${on ? 'selected' : ''} ${paths[s.path] ? '' : 'missing'}`}
                    title={paths[s.path] ? s.path : `"${s.path}" is missing`}
                    onClick={() => paths[s.path] && lib.setFocus({ kind: 'step', auton: name, step: k })}>
                    <span className="idx">{k + 1}</span>
                    <span className="grow ellipsis">{leafOf(s.path)}</span>
                    {s.rotate && <span className="rot" title="Turned 180°"><Icon name="rotate" size={12} /></span>}
                    <span className="row-actions" onClick={e => e.stopPropagation()}>
                      <MenuButton icon="plus" title={`Insert a path after ${k + 1}`} heading={`Insert after ${k + 1}`}
                        align="left" empty="No paths yet"
                        items={[
                          { label: 'New path…', onSelect: () => onNewPath(name, k + 1) },
                          ...(pathNames.length ? [null] : []),
                          ...pathNames.map(p => ({ label: p, onSelect: () => lib.insertStep(name, k + 1, p) })),
                        ]} />
                      <IconButton icon="x" title="Take out of this auton (the path stays in the library)"
                        onClick={() => lib.removeStep(name, k)} />
                    </span>
                  </div>
                  {namingHere && (
                    <div className="sub-row editing">
                      <InlineInput initial="" placeholder="path name" onSubmit={newPathIn(name, k + 1)} onDone={onNamingDone} />
                    </div>
                  )}
                </Fragment>
              );
            })}
            {naming?.auton === name && (naming.at == null || naming.at >= auton.steps.length) ? (
              <div className="sub-row editing">
                <InlineInput initial="" placeholder="path name" onSubmit={newPathIn(name)} onDone={onNamingDone} />
              </div>
            ) : (
              <div className="sub-row add">
                <MenuButton icon="plus" title="Add a path at the end of this auton" heading="Add at the end" align="left" empty="No paths yet"
                  items={[
                    { label: 'New path…', onSelect: () => onNewPath(name) },
                    ...(pathNames.length ? [null] : []),
                    ...pathNames.map(p => ({ label: p, onSelect: () => addStep(name, p) })),
                  ]} />
                <span className="faint">{auton.steps.length ? 'Add path' : 'Add a path, or drag one here'}</span>
              </div>
            )}
          </div>
        )}
      </Fragment>
    );
  };

  const openAlone = focus?.kind === 'path' && !shown.some(([p]) => p === focus.path) ? focus.path : null;

  return (
    <aside className="panel left">
      <div className="brand">
        <Icon name="logo" size={18} />
        <span className="grow">PointWeaver</span>
        <IconButton icon={theme === 'day' ? 'moon' : 'sun'} title={theme === 'day' ? 'Night mode' : 'Day mode'} onClick={onToggleTheme} />
      </div>

      <button type="button" className="project-btn" disabled={!store.reveal}
        title={lib.dir ? `Saved in ${lib.dir}. Click to open the folder.` : 'Saved in this browser'}
        onClick={() => store.reveal?.().catch(e => alert(`Couldn't open the folder: ${(e as Error).message}`))}>
        <Icon name="folder" />
        <span>{lib.dir ? shortDir(lib.dir) : 'Browser storage'}</span>
      </button>

      <div className="side-scroll scroll">
        <div className="section-head">
          <span>Autons <b className="count">{autonNames.length}</b></span>
        </div>
        {GROUPS.map(g => {
          const names = autonNames.filter(n => !!autons[n].skills === g.skills);
          return (
            <Fragment key={g.key}>
              <div className="group-head" title={g.skills ? 'Skills runs: 60 s (the Skills switch in an auton moves it here)' : 'Match autons: 15 s'}>
                <span>{g.label} <span className="group-time">{g.time}</span> <b className="count">{names.length}</b></span>
                <IconButton icon="plus" title={`New ${g.label.toLowerCase()} auton (${g.time})`} onClick={() => setCreatingAuton(g.key)} />
              </div>
              <div className="list">
                {names.map(autonRow)}
                {creatingAuton === g.key && (
                  <div className="list-row editing">
                    <InlineInput initial="" placeholder={`${g.label.toLowerCase()} auton name`}
                      onSubmit={v => lib.createAuton(v, g.skills)} onDone={() => setCreatingAuton(null)} />
                  </div>
                )}
                {names.length === 0 && creatingAuton !== g.key && (
                  <div className="empty">{g.skills ? 'No skills runs yet' : 'No match autons yet'}</div>
                )}
              </div>
            </Fragment>
          );
        })}

        <div className="section-head sub" title={linked ? `The paths ${linked} runs, in order` : undefined}>
          <span className="ellipsis">Paths {linked && <b className="count">{linked}</b>}</span>
          <IconButton icon="plus" title={linked ? `New path, at the end of ${linked}` : 'New path'}
            onClick={() => onNewPath(linked)} />
        </div>
        <div className="list">
          {shown.map(([name, uses]) => pathRow(name, uses))}
          {openAlone && pathRow(openAlone, 0)}
          {naming && naming.auton == null && (
            <div className="list-row editing">
              <InlineInput initial="" placeholder="path name" onSubmit={v => lib.createPath(v)} onDone={onNamingDone} />
            </div>
          )}
          {!linked && !openAlone && !naming && <div className="empty">Open an auton to see its paths</div>}
          {linked && !shown.length && !openAlone && !naming && <div className="empty">{linked} has no paths yet: add one with +</div>}
        </div>
      </div>

      <div className="panel-foot">
        <RobotSection robot={lib.robot} setRobot={lib.setRobot} open={robotOpen} onToggle={() => setRobotOpen(!robotOpen)} />
        <FieldDrawer offsets={lib.loaderOffsets} setOffset={lib.setLoaderOffset} open={fieldOpen} />
        <div className="section-head">
          <span>Field</span>
          <span className="head-actions">
            {Object.keys(lib.loaderOffsets).length > 0 && (
              <IconButton icon="x" title="Loaders back where the manual puts them (12 in from the corner)"
                onClick={() => lib.setLoaderOffset(Object.fromEntries(Object.keys(LOADERS).map(id => [id, 0])))} />
            )}
            <IconButton icon="grid" title={grid ? 'Hide 6 in grid (G)' : 'Show 6 in grid (G)'} active={grid} onClick={onToggleGrid} />
            <IconButton icon="speed" title={speedColors ? 'Plain ghost trail (V)' : 'Color the ghost trail by speed (V)'}
              active={speedColors} onClick={onToggleSpeedColors} />
            <IconButton icon="sliders" title="Loader offsets: for a field whose loaders aren't where the manual puts them"
              active={fieldOpen} onClick={() => setFieldOpen(!fieldOpen)} />
          </span>
        </div>
      </div>
    </aside>
  );
}

const LOADER_OFFSET_LIMIT = 10;

/**
 * How this field was built: each loader's offset from where the manual puts it (12 in from the corner, along its wall).
 * Moving one moves its glow, its drawing and every point snapped to it, so the code drives to the loader as built.
 */
function FieldDrawer({ offsets, setOffset, open }: {
  offsets: LoaderOffsets;
  setOffset: (patch: LoaderOffsets) => void;
  open: boolean;
}) {
  const order = ['loader-blue-bottom', 'loader-blue-top', 'loader-red-top', 'loader-red-bottom'];
  return (
    <div className={`drawer ${open ? 'open' : ''}`} inert={!open} aria-hidden={!open}>
      <div className="drawer-inner">
        <div className="grid-2 drawer-body">
          <span className="drawer-label" title={`The manual centres each loader ${LOADER_NOMINAL} in from the corner along its wall. Measure this field's and put in how far off it is: + is farther from the corner. Left and right are as seen from that alliance's driver station.`}>
            Loader offsets (0 = {LOADER_NOMINAL} in from the corner)
          </span>
          {order.map(id => {
            const off = offsets[id] ?? 0;
            const name = LOADERS[id].name;
            return (
              <NumberField key={id} label={name[0].toUpperCase() + name.slice(1)} suffix="in" step={0.25} value={off}
                title={`${name} loader: ${Math.round((LOADER_NOMINAL + off) * 100) / 100} in from the corner (${LOADER_NOMINAL} + ${off}); points on it move with it`}
                onChange={v => v != null && setOffset({ [id]: Math.max(-LOADER_OFFSET_LIMIT, Math.min(LOADER_OFFSET_LIMIT, v)) })} />
            );
          })}
        </div>
      </div>
    </div>
  );
}

const LIBRARIES: { value: CodeLibrary; label: string; title: string }[] = [
  { value: 'lemlib', label: 'LemLib', title: 'PROS + LemLib 0.5' },
  { value: 'miklib', label: 'mikLib', title: 'VEXcode + mikLib (always the standard frame)' },
];

const FRAMES: { value: CodeFrame; label: string; title: string }[] = [
  { value: 'standard', label: 'Standard', title: '(0, 0) at the field centre, +X toward red, heading 0 is +Y, clockwise' },
  { value: '4253z', label: "4253Z's", title: "(0, 0) at the corner on blue's right, +X toward red, heading 0 faces red, clockwise" },
];

/**
 * The ghost's robot: size and how fast it drives. The settings slide up out of the Robot header (a drawer above it)
 * so the header and its buttons never move.
 */
function RobotSection({ robot, setRobot, open, onToggle }: {
  robot: RobotConfig;
  setRobot: (patch: Partial<RobotConfig>) => void;
  open: boolean;
  onToggle: () => void;
}) {
  const short: Record<NumericRobotKey, string> = {
    width: 'Width', length: 'Length', trackWidth: 'Track', maxSpeed: 'Speed', acceleration: 'Accel', deceleration: 'Braking',
    maxTurnRate: 'Turn', turnAcceleration: 'Turn accel', clawOffset: 'Claw', goalOffset: 'Goal', timeoutLeeway: 'Leeway', donutRate: 'Donut', horizontalDrift: 'Drift',
    linearSmallError: 'Move small', linearSmallTime: 'for', linearLargeError: 'Move large', linearLargeTime: 'for',
    angularSmallError: 'Turn small', angularSmallTime: 'for', angularLargeError: 'Turn large', angularLargeTime: 'for',
    linearKP: 'Move kP', exitMove: 'Stop exit', exitGoal: 'Goal exit', exitTurn: 'Turn exit', exitDonut: 'Donut exit', turnSettle: 'Settle', donutTimeoutMargin: 'Donut TO', logMarks: 'Log marks', mechCode: 'Mech code',
    loaderPush: 'Loader push', loaderPushTime: 'for',
  };
  const field = (f: (typeof ROBOT_FIELDS)[number]) => (
    <NumberField key={f.key} label={short[f.key]} suffix={f.unit} step={f.step} value={robot[f.key]}
      title={`${f.label} (${f.min}–${f.max} ${f.unit})`}
      onChange={v => v != null && setRobot({ [f.key]: Math.max(f.min, Math.min(f.max, v)) })} />
  );
  return (
    <>
      <div className={`drawer ${open ? 'open' : ''}`} inert={!open} aria-hidden={!open}>
        <div className="drawer-inner">
          <div className="grid-2 drawer-body">
            {ROBOT_FIELDS.filter(f => f.group === 'robot').map(field)}
            <span className="drawer-label" title="Copy these from lemlib::ControllerSettings and lemlib::Drivetrain in your robot's code">
              LemLib (from your robot's code)
            </span>
            {ROBOT_FIELDS.filter(f => f.group === 'lemlib').map(field)}
            <span className="drawer-label" title="How the generated code ends moves, pushes and estimates timeouts">
              Code output
            </span>
            <div className="drawer-wide">
              <Segmented<CodeLibrary> label="Library" value={robot.library ?? 'lemlib'} options={LIBRARIES}
                onChange={library => setRobot({ library })} />
            </div>
            <div className="drawer-wide">
              <Segmented<CodeFrame> label="Frame" value={(robot.library ?? 'lemlib') === 'miklib' ? 'standard' : robot.frame ?? 'standard'}
                options={(robot.library ?? 'lemlib') === 'miklib' ? FRAMES.filter(f => f.value === 'standard') : FRAMES}
                onChange={frame => setRobot({ frame })} />
            </div>
            {ROBOT_FIELDS.filter(f => f.group === 'code').map(field)}
          </div>
        </div>
      </div>
      <div className="section-head">
        <span>Robot</span>
        <span className="head-actions">
          <IconButton icon="sliders" title="Robot settings: size and speed for the ghost, LemLib's settings, and how the code is written" active={open} onClick={onToggle} />
        </span>
      </div>
    </>
  );
}
