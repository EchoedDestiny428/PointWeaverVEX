import { useEffect, useRef, useState } from 'react';
import { Icon, IconButton } from '../../components/Icon';
import { Toggle } from '../../components/Controls';
import type { Comparison, FitResult, MoveRow } from '../../log/compareGhost';
import { fitGhost } from '../../log/compareGhost';
import type { RobotRun } from '../../log/robotRun';
import type { RobotConfig } from '../../robot/config';

export interface LoadedLog {
  file: string;
  run: RobotRun;
  codeRobot: RobotConfig;
}

interface Props {
  log: LoadedLog | null;
  cmp: Comparison | null;
  error: string | null;
  otherAuton: string | null;
  inStep: boolean;
  onOpenAuton: (name: string) => void;
  onLoad: (file: File) => void;
  onClear: () => void;
  sync: boolean;
  onSync: (v: boolean) => void;
  onSeek: (t: number) => void;
  robot: RobotConfig;
  onUseSettings: (patch: Partial<RobotConfig>) => void;
}

const s1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '—');
const s2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : '—');
const signed = (v: number, d = 2) => (Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}` : '—');
const NOTABLE = 0.15;

const moveLabel = (m: MoveRow) => {
  const what = m.kind === 'slow' ? 'slow' : m.kind === 'turn' ? (m.call === 'donut' ? 'donut' : 'turn') : 'move';
  return `${m.point != null ? `p${m.point}` : ''} ${what}`;
};

const statusMark = (s: string | undefined) => (s === 'timeout' ? 'timed out' : s === 'cancelled' ? 'cut' : s === 'unfinished' ? 'unfinished' : '');

/**
 * A robot run from its SD-card log next to the ghost: where it fell behind, what timed out, how far each goal reset
 * moved the pose, where it ran into something, and the ghost settings that would match it.
 */
export function LogPanel({
  log, cmp, error, otherAuton, inStep, onOpenAuton, onLoad, onClear, sync, onSync, onSeek, robot, onUseSettings,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [biggest, setBiggest] = useState(false);
  const [fit, setFit] = useState<FitResult | null>(null);
  const [fitting, setFitting] = useState<number | null>(null);
  const [fitNote, setFitNote] = useState<string | null>(null);
  const run = log?.run ?? null;

  const fitRun = useRef<{ aborted: boolean } | null>(null);
  useEffect(() => {
    setFit(null);
    setFitNote(null);
    setFitting(null);
    return () => {
      if (fitRun.current) fitRun.current.aborted = true;
      fitRun.current = null;
    };
  }, [cmp]);

  const pick = () => input.current?.click();
  const fileInput = (
    <input ref={input} type="file" accept=".csv,text/csv" hidden
      onChange={e => {
        const f = e.target.files?.[0];
        if (f) onLoad(f);
        e.target.value = '';
      }} />
  );

  if (!log) {
    return (
      <div className="inspector scroll log-panel">
        {fileInput}
        <div className="section-head"><span>Robot log</span></div>
        <div className="pad stack">
          {error && <div className="log-note warn"><Icon name="warn" size={13} />{error}</div>}
          <span className="hint">
            Open a run from the robot&apos;s SD card (telemetry_NNNN_name.csv) to see it next to the ghost: its path on the
            field, where it fell behind, what timed out, and what it ran into. You can also drop the file on the window.
          </span>
          <span className="hint">
            For every move to line up, turn on <b>Log marks</b> in the robot settings, copy the code again, and run that.
            Without marks, the goal resets still line the two up.
          </span>
          <button type="button" className="primary-btn" onClick={pick}><Icon name="folder" size={14} />Open a log…</button>
        </div>
      </div>
    );
  }

  const runFit = async () => {
    if (!cmp || !run) return;
    if (fitRun.current) fitRun.current.aborted = true;
    const me = { aborted: false };
    fitRun.current = me;
    setFitting(0);
    setFitNote(null);
    const result = await fitGhost(cmp, robot, { measured: run.measured, signal: me, onProgress: f => !me.aborted && setFitting(f) });
    if (me.aborted) return;
    fitRun.current = null;
    setFitting(null);
    if (!result) setFitNote('Not enough lined-up points to fit (it needs at least 3 before anything went wrong).');
    else if (!result.changes.length) setFitNote(`The settings as they are fit this run as well as anything nearby (${s2(result.before)} s off, rms).`);
    setFit(result?.changes.length ? result : null);
  };

  const moves = cmp?.moves ?? [];
  const shownMoves = biggest
    ? [...moves].filter(m => Number.isFinite(m.diff)).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 25)
    : moves;
  const problems = [
    ...run!.events.map(e => ({
      t: e.t,
      text: `Stalled ${s2(e.until - e.t)} s at (${s1(e.at.x)}, ${s1(e.at.y)})`,
      title: `In a move, one side pushing ${Math.round(e.current)} mA, getting nowhere${Number.isFinite(e.jolt) ? `; a ${e.jolt.toFixed(1)} g jolt` : ''}: it ran into something`,
    })),
    ...run!.resets.filter(r => r.skipped).map(r => (cmp?.resets.find(row => row.robot === r)?.kind === 'donut'
      ? {
        t: r.t,
        text: `Donut re-anchor skipped at (${s1(r.at.x)}, ${s1(r.at.y)})`,
        title: 'donut: it ended too far off its goal (heading or drift), so the pose was left as it was',
      }
      : {
        t: r.t,
        text: `Goal reset skipped at (${s1(r.at.x)}, ${s1(r.at.y)})`,
        title: 'setPoseFromGoal: too far from the goal to be touching it, so the pose was left as it was',
      })),
  ].sort((a, b) => a.t - b.t);
  const hashOff = cmp && cmp.hash.logged && cmp.hash.now && cmp.hash.logged !== cmp.hash.now;
  const behind = cmp ? cmp.robotTime - cmp.ghostTime : NaN;

  return (
    <div className="inspector scroll log-panel">
      {fileInput}
      <div className="section-head">
        <span className="ellipsis" title={log.file}>Robot log <b className="count">{log.file}</b></span>
        <span className="head-actions">
          <IconButton icon="folder" title="Open another log" onClick={pick} />
          <IconButton icon="x" title="Close the log" onClick={onClear} />
        </span>
      </div>
      <div className="pad stack">
        {error && <div className="log-note warn"><Icon name="warn" size={13} />{error}</div>}
        {otherAuton && (
          <div className="log-note">
            This run was <b>{otherAuton}</b>.
            <button type="button" className="link-btn" onClick={() => onOpenAuton(otherAuton)}>Open it</button>
          </div>
        )}
        {!cmp && !otherAuton && (
          <div className="log-note">
            {inStep ? 'The run shows with the whole auton: go back to the auton view (Esc) to see it next to its ghost.'
              : 'Open the auton this run was, to see it next to its ghost.'}
          </div>
        )}
        {cmp && !cmp.marks && (
          <div className="log-note">
            <Icon name="warn" size={13} />
            <span>
              No marks in this log, so it&apos;s lined up by its goal resets only, and it assumes the robot ran the code
              PointWeaver writes now. Turn on <b>Log marks</b> in the robot settings and copy the code again to see every move.
            </span>
          </div>
        )}
        {hashOff && (
          <div className="log-note warn">
            <Icon name="warn" size={13} />
            <span>The robot ran other code (#{cmp!.hash.logged}) than PointWeaver writes now (#{cmp!.hash.now}): a path or a setting changed since it was copied. The moves may not line up.</span>
          </div>
        )}
        {cmp?.marks?.problem && <div className="log-note warn"><Icon name="warn" size={13} />{cmp.marks.problem}</div>}
        {cmp && log.codeRobot !== robot && (
          <div className="log-note">
            The robot settings changed since this log was opened: the ghost drives with the new ones, but its code (the
            timeouts) is still the code the robot ran. Open the log again to compare with the new code.
          </div>
        )}

        <div className="stats">
          <div title="How long the robot took, to the last place both got to"><b>{s1(cmp?.robotTime ?? run!.track.duration)}</b><span>s robot</span></div>
          <div title="How long the ghost took to the same place"><b>{s1(cmp?.ghostTime ?? NaN)}</b><span>s ghost</span></div>
        </div>
        {cmp && Number.isFinite(behind) && (
          <span className="hint">
            The robot was {Math.abs(behind).toFixed(1)} s {behind >= 0 ? 'slower' : 'faster'}
            {cmp.marks ? `, ${cmp.marks.matched} of ${cmp.marks.total} marks lined up` : ''}.
            {run!.droppedRows > 0 ? ` The SD card fell behind and lost ${run!.droppedRows} rows.` : ''}
          </span>
        )}
        {cmp?.sync && (
          <div className="row-between" title="Play the ghost at the same place in the code as the robot, instead of at the same time">
            <span className="field-label">Ghost follows the robot</span>
            <Toggle checked={sync} title="Line the ghost up with the robot by the code" onChange={onSync} />
          </div>
        )}
      </div>

      {problems.length > 0 && (
        <>
          <div className="section-head sub"><span>Went wrong <b className="count">{problems.length}</b></span></div>
          <div className="list">
            {problems.map((p, k) => (
              <div key={k} className="list-row log-row" title={p.title} onClick={() => onSeek(p.t)}>
                <span className="log-t">{s1(p.t)}</span>
                <span className="grow ellipsis">{p.text}</span>
              </div>
            ))}
          </div>
        </>
      )}

      {cmp && cmp.resets.length > 0 && (
        <>
          <div className="section-head sub" title="Each goal reset and donut re-anchor, robot vs ghost: when, and how far it moved the pose (how far off the odometry was)">
            <span>Goal resets <b className="count">{cmp.resets.length}</b></span>
          </div>
          <div className="log-table">
            <div className="log-tr head"><span>at</span><span>robot</span><span>behind</span><span>moved</span></div>
            {cmp.resets.map((r, k) => {
              const prev = k > 0 ? cmp.resets[k - 1].behind : 0;
              const gained = r.behind - (Number.isFinite(prev) ? prev : 0);
              const moved = r.robot && !r.robot.skipped ? Math.hypot(r.robot.dx, r.robot.dy) : NaN;
              return (
                <div key={k} className={`log-tr ${r.robot?.skipped ? 'bad' : ''}`} onClick={() => r.robot && onSeek(r.robot.t)}
                  title={`${r.label || 'a reset no line accounts for'}\nrobot ${s2(r.robot?.t ?? NaN)} s, ghost ${s2(r.ghost?.t ?? NaN)} s`
                    + `${r.kind === 'donut' ? ' (the donut ending)' : ''} (${signed(gained)} s since the reset before)`
                    + (r.robot?.skipped && r.kind === 'donut' ? '\nskipped: the donut ended too far off its goal' : '')
                    + (r.robot && !r.robot.skipped ? `\nthe pose moved ${s2(r.robot.dx)}, ${s2(r.robot.dy)} in` : '')}>
                  <span className="ellipsis">{r.label.replace(/^.*\//, '') || '?'}</span>
                  <span className="num">{s1(r.robot?.t ?? NaN)}</span>
                  <span className={`num ${gained > NOTABLE * 3 ? 'hot' : ''}`}>{signed(r.behind, 1)}</span>
                  <span className={`num ${moved > 1.5 ? 'hot' : ''}`}>{r.robot?.skipped ? 'skipped' : `${s1(moved)} in`}</span>
                </div>
              );
            })}
          </div>
        </>
      )}

      {cmp && cmp.steps.length > 0 && (
        <>
          <div className="section-head sub"><span>Paths</span></div>
          <div className="log-table">
            <div className="log-tr head"><span>path</span><span>robot</span><span>ghost</span><span>diff</span></div>
            {cmp.steps.map(s => (
              <div key={s.step} className="log-tr">
                <span className="ellipsis" title={s.path}>{s.step + 1} · {s.path.replace(/^.*\//, '')}</span>
                <span className="num">{s2(s.robot)}</span>
                <span className="num">{s2(s.ghost)}</span>
                <span className={`num ${Math.abs(s.robot - s.ghost) > NOTABLE * 2 ? 'hot' : ''}`}>{signed(s.robot - s.ghost)}</span>
              </div>
            ))}
          </div>
        </>
      )}

      {moves.length > 0 && (
        <>
          <div className="section-head sub">
            <span>Moves <b className="count">{moves.length}</b></span>
            <span className="head-actions">
              <span className="field-label">Biggest first</span>
              <Toggle checked={biggest} title="Sort by the biggest difference" onChange={setBiggest} />
            </span>
          </div>
          <div className="log-table moves">
            <div className="log-tr head"><span>move</span><span>robot</span><span>ghost</span><span>diff</span></div>
            {shownMoves.map(m => {
              const rs = statusMark(m.robot?.status);
              const gs = statusMark(m.ghost?.status);
              const dur = m.robot && Number.isFinite(m.robot.end) ? m.robot.end - m.robot.start : NaN;
              return (
                <div key={m.index} className={`log-tr ${m.robot?.status === 'timeout' && m.ghost?.status !== 'timeout' ? 'bad' : ''}`}
                  onClick={() => m.robot && onSeek(m.robot.start)}
                  title={[
                    `${m.path} · ${m.code}`,
                    `robot ${s2(dur)} s${rs ? ` (${rs})` : ''}${m.robot?.guessed ? ', a mark was missed: times are close, not exact' : ''}`,
                    `ghost ${m.ghost ? s2(m.ghost.end - m.ghost.start) : '—'} s${gs ? ` (${gs})` : ''}`,
                    Number.isFinite(m.timeoutMs) ? `timeout ${m.timeoutMs} ms` : '',
                    Number.isFinite(m.endGap) ? `${s1(m.startGap)} in apart at the start, ${s1(m.endGap)} in at the end` : '',
                  ].filter(Boolean).join('\n')}>
                  <span className="ellipsis">{m.step != null ? `${m.step + 1}` : ''} {moveLabel(m)}</span>
                  <span className="num">{s2(dur)}{rs === 'timed out' ? ' ⏱' : ''}</span>
                  <span className="num">{m.ghost ? s2(m.ghost.end - m.ghost.start) : '—'}{gs === 'timed out' ? ' ⏱' : ''}</span>
                  <span className={`num ${Math.abs(m.diff) > NOTABLE ? 'hot' : ''}`}>{signed(m.diff)}</span>
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="section-head sub"><span>Measured</span></div>
      <div className="pad stack">
        <div className="readout" title="The fastest it really went: the third highest of its moves' peak odometry speeds (most moves are capped or short, so its speed at full power is at least this)">
          <span className="field-label">Fastest</span><span className="num">{s1(run!.measured.topSpeed)} in/s <i>ghost {robot.maxSpeed}</i></span>
        </div>
        <div className="readout" title="The fastest it really turned: the third highest of its moves' peak IMU turn rates">
          <span className="field-label">Fastest turn</span><span className="num">{Math.round(run!.measured.turnRate) || '—'} °/s <i>ghost {robot.maxTurnRate}</i></span>
        </div>
        <div className="readout">
          <span className="field-label">Battery</span><span className="num">{s1(run!.measured.batteryStart)} → {s1(run!.measured.batteryEnd)}%</span>
        </div>
      </div>

      {cmp && (
        <>
          <div className="section-head sub"><span>Fit the ghost</span></div>
          <div className="pad stack">
            <span className="hint">
              Finds the ghost settings that line its run up with this one: speed, acceleration, braking, turning and donut
              rate, never below the fastest the robot really went and turned
              {cmp.trouble != null ? ` (up to ${s1(cmp.trouble)} s, where it went wrong)` : ''}.
              {!cmp.marks ? ' With only the goal resets to line up, take it as a rough guide.' : ''}
            </span>
            {fitting == null ? (
              <button type="button" className="primary-btn" onClick={() => void runFit()}><Icon name="sliders" size={14} />Fit to this run</button>
            ) : (
              <div className="log-progress"><div style={{ width: `${Math.round(fitting * 100)}%` }} /></div>
            )}
            {fitNote && <span className="hint">{fitNote}</span>}
            {fit && (
              <>
                <div className="log-table fit">
                  <div className="log-tr head"><span>setting</span><span>now</span><span>fitted</span></div>
                  {fit.changes.map(c => (
                    <div key={c.key} className="log-tr" title={c.label}>
                      <span className="ellipsis">{c.label.replace(/ \(.*$/, '')}</span>
                      <span className="num">{c.from}</span>
                      <span className="num hot">{c.to} {c.unit}</span>
                    </div>
                  ))}
                </div>
                <span className="hint">
                  The ghost&apos;s times between {fit.points} lined-up points go from {s2(fit.before)} s off to {s2(fit.after)} s
                  off (rms). It still stops dead on each point where the robot coasts past, so some of the difference stays.
                </span>
                {fit.changes.length > 0 && (
                  <button type="button" className="primary-btn"
                    onClick={() => onUseSettings(Object.fromEntries(fit.changes.map(c => [c.key, c.to])) as Partial<RobotConfig>)}>
                    <Icon name="check" size={14} />Use these settings
                  </button>
                )}
                <span className="hint">The timeouts in the code come from the ghost, so copy the code again after.</span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
