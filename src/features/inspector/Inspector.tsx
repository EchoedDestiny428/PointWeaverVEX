import type { HeadingAction, MoveParams, PathDefinition, TurnDirection } from '../../editor/types';
import { DEFAULTS } from '../../editor/types';
import type { HistoryMode } from '../../hooks/useLibrary';
import { IconButton } from '../../components/Icon';
import { NoteField, NumberField, Segmented, Toggle } from '../../components/Controls';
import {
  arrivals, removePoint, resolveParams, shownHeading, updatePathParams, updatePoint, updatePointParams, wrapDeg, type Offsets,
} from '../../editor/pathOps';
import { estimateKey, type EarlyExits, type Estimates } from '../../editor/codegen';
import { targetById } from '../../editor/targets';
import { MechSection, StartMech } from './MechSection';

interface Props {
  path: PathDefinition;
  name: string;
  selectedIndex: number | null;
  selectionCount: number;
  onDeleteSelection: () => void;
  update: (def: PathDefinition, mode?: HistoryMode) => void;
  onSelect: (i: number | null) => void;
  duration: number;
  auton: { name: string; rotated: boolean; first: boolean; onRotate: (v: boolean) => void } | null;
  estimates: Estimates;
  offsets: Offsets & { mechCode?: number };
  exits: EarlyExits;
}

const show = (v: number | null | undefined, fallback: number | string) => (v != null ? String(v) : String(fallback));
const speed = (v: number | null) => (v == null ? null : Math.max(0, Math.min(127, Math.round(v))));
const positive = (v: number | null) => (v == null ? null : Math.max(0, v));

const ACTIONS: { value: HeadingAction; label: string; title: string }[] = [
  { value: 'pose', label: 'Drive into', title: 'chassis.moveToPose: arrive facing the heading' },
  { value: 'turn', label: 'Turn', title: 'chassis.moveToPoint, then chassis.turnToHeading in place' },
  { value: 'donut', label: 'Donut', title: 'chassis.moveToPoint, then chassis.donut (orbit turn) to the heading' },
];

const DIRECTIONS: { value: TurnDirection; label: string; title: string }[] = [
  { value: 'auto', label: 'Auto', title: 'The shorter way' },
  { value: 'cw', label: 'CW', title: 'Clockwise' },
  { value: 'ccw', label: 'CCW', title: 'Counterclockwise' },
];

export function Inspector({
  path, name, selectedIndex, selectionCount, onDeleteSelection, update, onSelect, duration, auton, estimates, offsets, exits,
}: Props) {
  const point = selectedIndex != null ? path.points[selectedIndex] : null;
  const pp = path.params ?? {};
  const mechOn = (offsets.mechCode ?? 0) >= 1;

  if (selectionCount > 1) {
    return (
      <div className="inspector scroll">
        <div className="section-head">
          <span>Selected <b className="count">{selectionCount}</b></span>
          <IconButton icon="trash" title="Delete selected points (Del)" onClick={onDeleteSelection} />
        </div>
        <div className="pad stack">
          <span className="hint">
            Drag any selected point to move them all. Click empty field, another point, or a heading handle
            to go back to one point. Shift + drag on empty field selects a new group.
          </span>
        </div>
      </div>
    );
  }

  if (!point || selectedIndex == null) {
    const setPath = (patch: Partial<MoveParams>, key: string) => update(updatePathParams(path, patch), key);
    return (
      <div className="inspector scroll">
        <div className="section-head"><span className="ellipsis">Path <b className="count">{name}</b></span></div>
        <div className="pad stack">
          {auton && (
            <div className="row-between" title="This auton drives the path turned 180° about the field centre (the other half of the field). The path itself doesn't change.">
              <span className="field-label">Turned 180° in {auton.name}</span>
              <Toggle checked={auton.rotated} title="Turn this use 180°" onChange={auton.onRotate} />
            </div>
          )}
          <div className="row-between" title="chassis.setPose at point 0 when this path starts">
            <span className="field-label">Set pose at start</span>
            <Toggle checked={!!path.resetPose || !!auton?.first} disabled={!!auton?.first}
              title={auton?.first ? 'The first path of an auton always sets the start pose' : 'Set pose to point 0'}
              onChange={v => update({ ...path, resetPose: v ? true : undefined })} />
          </div>
        </div>
        <div className="section-head sub"><span>Defaults</span></div>
        <div className="pad stack">
          <div className="grid-2">
            <NumberField label="Timeout" suffix="ms" step={100} nullable value={pp.timeout} placeholder="auto"
              title="Every move's timeout. Empty: each move's own estimate from the ghost (its time plus a quarter, plus the leeway set under Robot)."
              onChange={v => setPath({ timeout: positive(v) }, 'path-timeout')} />
            <NumberField label="Turn timeout" suffix="ms" step={100} nullable value={pp.turnTimeout} placeholder="auto"
              title="Every turn's and donut's timeout. Empty: each one's estimate from the ghost."
              onChange={v => setPath({ turnTimeout: positive(v) }, 'path-turn')} />
            <NumberField label="Max" suffix="/127" step={5} nullable value={pp.maxSpeed} placeholder="127"
              onChange={v => setPath({ maxSpeed: speed(v) }, 'path-max')} />
            <NumberField label="Min" suffix="/127" step={5} nullable value={pp.minSpeed} placeholder="0"
              onChange={v => setPath({ minSpeed: speed(v) }, 'path-min')} />
            <NumberField label="Exit" suffix="in" nullable value={pp.earlyExitRange} placeholder="off" title="Early exit range"
              onChange={v => setPath({ earlyExitRange: positive(v) }, 'path-exit')} />
          </div>
          <div className="stats">
            <div><b>{duration.toFixed(2)}</b><span>s</span></div>
            <div><b>{Math.max(0, path.points.length - 1)}</b><span>moves</span></div>
          </div>
        </div>
      </div>
    );
  }

  const i = selectedIndex;
  const set = (patch: Parameters<typeof updatePoint>[2], key: string) => update(updatePoint(path, i, patch), `pt-${i}-${key}`);
  const setParam = (patch: Partial<MoveParams>, key: string) => update(updatePointParams(path, i, patch), `pt-${i}-${key}`);
  const del = (
    <IconButton icon="trash" title="Delete point (Del)" onClick={() => {
      update(removePoint(path, i));
      onSelect(null);
    }} />
  );
  const arrival = arrivals(path, offsets)[i];
  const shown = shownHeading(point, arrival, i);
  const hasNext = i < path.points.length - 1;
  const faced = !!arrival?.faced;
  const faceRow = (label: string, title: string) => (
    <div className="row-between" title={hasNext ? title : 'This is the last point of the path, so there is no next point to face'}>
      <span className="field-label">{label}</span>
      <Toggle checked={!!point.faceNext && hasNext} disabled={!hasNext} title={label}
        onChange={v => update(updatePoint(path, i, { faceNext: v ? true : null, ...(v ? {} : { theta: shown ?? point.theta }) }))} />
    </div>
  );
  const spot = targetById(point.target);
  const position = (
    <>
      {spot && (
        <div className="snapped" title={spot.kind === 'goal'
          ? "The robot's centre drives to the goal's centre (it clips into the goal)"
          : "The robot stops with its claw's centre on this spot (Claw offset under Robot)"}>
          <span className="glow-dot" />
          <span className="grow ellipsis">{spot.kind === 'goal' ? `At ${spot.label}` : `Claw on ${spot.label}`}</span>
          <IconButton icon="x" title="Unsnap (keep the position)" onClick={() => update(updatePoint(path, i, { target: null }))} />
        </div>
      )}
      <div className="grid-2">
        <NumberField label="X" suffix="in" value={point.x}
          onChange={v => v != null && set({ x: Math.max(0, Math.min(144, v)), target: null }, 'x')} />
        <NumberField label="Y" suffix="in" value={point.y}
          onChange={v => v != null && set({ y: Math.max(0, Math.min(144, v)), target: null }, 'y')} />
      </div>
      <NoteField label="Note" value={point.note} placeholder="Why it's here (optional)"
        title="Saved with the path and written as a comment on this point's move in the code"
        onChange={v => set({ note: v }, 'note')} />
    </>
  );

  if (i === 0) {
    const start = point.params ?? {};
    const startAtGoal = spot?.kind === 'goal';
    const backed = resolveParams(pp, start).reverse;
    const setBacked = (v: boolean) => update(updatePointParams(path, 0, { reverse: v ? true : null }), 'pt-0-reverse');
    return (
      <div className="inspector scroll">
        <div className="section-head">
          <span>Start <b className="count">0</b></span>
          {del}
        </div>
        <div className="pad stack">
          {position}
          <div className="heading-row">
            <Toggle checked={point.theta != null} title="Start heading"
              onChange={on => update(updatePoint(path, i, { theta: on ? 0 : null }))} />
            <NumberField label="Heading" suffix="°" step={5} value={shown} disabled={point.theta == null || faced} placeholder="0"
              title={faced ? 'Facing point 1' : '0 faces red, clockwise'} onChange={v => v != null && set({ theta: wrapDeg(v) }, 'theta')} />
          </div>
          {point.theta != null && faceRow('Face point 1', 'Start facing point 1 (its back, when that move is reversed)')}
          {startAtGoal && (
            <div className="row-between" title={`The robot can't be in the goal: it starts ${offsets.goalOffset} in from the goal's centre, along its heading, with the goal ${backed ? 'behind' : 'in front of'} it`}>
              <span className="field-label">Back against the goal</span>
              <Toggle checked={backed} title="Goal behind the robot (off: in front)" onChange={setBacked} />
            </div>
          )}
          <StartMech path={path} firstPath={auton ? auton.first : null} mechOn={mechOn} update={update} />
          <NumberField label="Wait at the start" suffix="ms" step={100} nullable value={start.wait} placeholder="none"
            title="pros::delay(ms) before the path's first move (after the start's setPose), e.g. for a spin at the start"
            onChange={v => update(updatePointParams(path, 0, { wait: positive(v) || null }), 'pt-0-wait')} />
          <span className="hint">
            Where the path starts. The robot drives to the points after it.
            {startAtGoal ? ` At a goal, the robot starts ${offsets.goalOffset} in from its centre, with the goal ${backed ? 'behind' : 'in front of'} it.` : ''}
            {auton?.first ? ' The auton sets its pose here.' : path.resetPose ? ' The path sets the pose here.' : ''}
            {auton && !auton.first && !path.resetPose
              ? ' After the path before it, the robot drives here first (unless it\'s already within 1 in).' : ''}
          </span>
        </div>
        {auton && !auton.first && !path.resetPose && (
          <>
            <div className="section-head sub">
              <span>Move here <b className="count call-name">{point.theta != null ? 'moveToPose' : 'moveToPoint'}</b></span>
            </div>
            <div className="pad stack">
              <div className="grid-2">
                <NumberField label="Timeout" suffix="ms" step={100} nullable value={start.timeout} placeholder={show(pp.timeout, 'auto')}
                  title="Empty: the ghost's time for this move, plus the leeway"
                  onChange={v => update(updatePointParams(path, 0, { timeout: positive(v) }), 'pt-0-timeout')} />
                <NumberField label="Max" suffix="/127" step={5} nullable value={start.maxSpeed} placeholder={show(pp.maxSpeed, 127)}
                  onChange={v => update(updatePointParams(path, 0, { maxSpeed: speed(v) }), 'pt-0-max')} />
              </div>
              {!startAtGoal && (
                <div className="row-between" title="Drive backwards to the start (forwards = false)">
                  <span className="field-label">Reverse</span>
                  <Toggle checked={backed} title="Drive backwards" onChange={setBacked} />
                </div>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  const r = resolveParams(pp, point.params);
  const ov = point.params ?? {};
  const heading = point.theta != null;
  const atGoal = spot?.kind === 'goal';
  const atPin = spot?.kind === 'pin';
  const action = point.action === 'donut' && !atGoal ? 'turn' : point.action ?? 'pose';
  const turns = heading && action !== 'pose';
  const chained = r.minSpeed !== 0;
  const robotExit = atGoal ? (exits.goal > offsets.goalOffset ? exits.goal : 0) : exits.move;
  const exitShown = chained || !(robotExit > 0) ? 'off' : `${robotExit}${atGoal ? ' goal' : ''}`;
  const exitHint = chained
    ? "earlyExitRange for this point's own Min speed (motion chaining)"
    : atGoal
      ? "Ends when the robot's centre is this far from the goal's centre, then it coasts in (empty: the robot's Goal exit). More than the goal offset, or it waits for the timeout"
      : "Ends this far before the point and coasts the rest (empty: the robot's Stop exit)";
  const est = (call: 'move' | 'slow' | 'turn') => estimates.get(estimateKey(i, call));
  const auto = (given: number | null | undefined, call: 'move' | 'slow' | 'turn', fallback: number) =>
    show(given, est(call) ?? fallback);
  const estHint = (call: 'move' | 'slow' | 'turn') => {
    const e = est(call);
    return e != null
      ? `Empty: ${e} ms, the ghost's time plus a quarter, plus the leeway (Robot)`
      : 'Empty: no estimate (the ghost never finishes it)';
  };

  return (
    <div className="inspector scroll">
      <div className="section-head">
        <span>Point <b className="count">{i}</b></span>
        {del}
      </div>

      <div className="pad stack">
        {position}
        <div className="heading-row">
          <Toggle checked={heading} title="Heading (off = moveToPoint)"
            onChange={on => update(updatePoint(path, i, { theta: on ? 0 : null }))} />
          <NumberField label="Heading" suffix="°" step={5} value={shown} disabled={!heading || faced} placeholder="—"
            title={faced ? `Facing point ${i + 1}` : '0 faces red, clockwise'} onChange={v => v != null && set({ theta: wrapDeg(v) }, 'theta')} />
        </div>
        {heading && faceRow(`Face the next point (${i + 1})`, action === 'pose'
          ? 'chassis.moveToPose arriving facing the next point (its back, when that move is reversed)'
          : action === 'turn'
            ? 'chassis.turnToPoint toward the next point (its back, when that move is reversed)'
            : 'Donut until the robot faces the next point (its back, when that move is reversed)')}
        {heading && (
          <Segmented label="At the heading" value={action} options={atGoal ? ACTIONS : ACTIONS.filter(a => a.value !== 'donut')}
            onChange={v => update(updatePoint(path, i, { action: v === 'pose' ? null : v }))} />
        )}
        {heading && !atGoal && <span className="hint">Snap the point to a goal to donut there.</span>}
      </div>

      <div className="section-head sub">
        <span>Move <b className="count call-name">{heading && action === 'pose' ? 'moveToPose' : 'moveToPoint'}</b></span>
      </div>
      <div className="pad stack">
        <div className="grid-2">
          <NumberField label="Timeout" suffix="ms" step={100} nullable value={ov.timeout}
            placeholder={auto(pp.timeout, 'move', DEFAULTS.timeout)} title={estHint('move')}
            onChange={v => setParam({ timeout: positive(v) }, 'timeout')} />
          <NumberField label="Exit" suffix="in" nullable value={ov.earlyExitRange}
            placeholder={show(pp.earlyExitRange, exitShown)} title={exitHint}
            onChange={v => setParam({ earlyExitRange: positive(v) }, 'exit')} />
          <NumberField label="Max" suffix="/127" step={5} nullable value={ov.maxSpeed} placeholder={show(pp.maxSpeed, 127)}
            onChange={v => setParam({ maxSpeed: speed(v) }, 'max')} />
          <NumberField label="Min" suffix="/127" step={5} nullable value={ov.minSpeed} placeholder={show(pp.minSpeed, 0)}
            onChange={v => setParam({ minSpeed: speed(v) }, 'min')} />
        </div>
        <div className="row-between" title="Drive backwards into this point (forwards = false)">
          <span className="field-label">Reverse</span>
          <Toggle checked={r.reverse} title="Drive backwards" onChange={v => setParam({ reverse: v ? true : null }, 'reverse')} />
        </div>
        <NumberField label="Wait after" suffix="ms" step={100} nullable value={ov.wait} placeholder="none"
          title="Once this point is done (move, reset, turn or donut): chassis.waitUntilDone(), then pros::delay(ms)"
          onChange={v => setParam({ wait: positive(v) || null }, 'wait')} />
        <div className="field" title="For the last part of the move, a lower max speed: the code waits until that far in, cancels the move and drives the rest slower. Drag the diamond on the field too.">
          <span className="field-label">Slow down for the last</span>
          <div className="event-slider">
            <input type="range" min={0} max={0.95} step={0.05} value={r.slowdown} aria-label="Slow down for the last part of the move"
              onChange={el => {
                const v = Number(el.target.value);
                setParam({ slowdown: v > 0 ? v : null }, 'slowdown');
              }} />
            <span className="num">{Math.round(r.slowdown * 100)}%</span>
          </div>
        </div>
        {r.slowdown > 0 && (
          <div className="grid-2">
            <NumberField label="Slow max" suffix="/127" step={5} nullable value={ov.slowSpeed} placeholder={String(DEFAULTS.slowSpeed)}
              title="Max speed for the slow part" onChange={v => setParam({ slowSpeed: speed(v) }, 'slow-speed')} />
            <div className="readout est" title={estHint('slow')}>
              <span className="field-label">Slow part</span>
              <span className="num">{est('slow') != null ? `≈ ${est('slow')} ms` : '—'}</span>
            </div>
          </div>
        )}
        {atGoal && (
          <div className="row-between" title="chassis.waitUntilDone, then chassis.setPoseFromGoal: the robot is pushed against the goal, so its pose is set from the goal's">
            <span className="field-label">Reset pose from goal</span>
            <Toggle checked={r.goalReset} title="setPoseFromGoal after arriving"
              onChange={v => setParam({ goalReset: v ? null : false }, 'goal-reset')} />
          </div>
        )}
        {atGoal && r.goalReset && (
          <NumberField label="Coast before reset" suffix="ms" step={50} nullable value={ov.goalSettle} placeholder="none"
            title="When the move ends early (the goal exit): pros::delay(ms) before setPoseFromGoal, so a fast arrival coasts in before the push. None: the push carries straight on from the exit."
            onChange={v => setParam({ goalSettle: positive(v) || null }, 'goal-settle')} />
        )}
        {atGoal && r.goalReset && (
          <NumberField label="Hold into the goal" suffix="/127" step={5} nullable value={ov.goalHold} placeholder="off"
            title={`After the reset's push, keep driving into the goal at this power until the next motion takes over (setPoseFromGoal holdPower; the robot's code needs it), so the elevator's swing on the goal can't rock the robot off it${turns ? ` before the ${action === 'turn' ? 'turn' : 'donut'}` : ''}. Off: the drive stops after the push.`}
            onChange={v => setParam({ goalHold: speed(v) || null }, 'goal-hold')} />
        )}
        {atPin && (
          <div className="grid-2" title="Drive the claw this far off the pin, relative to the robot on its drive in: Aim right = to its right (negative: left), Aim ahead = further along the drive (negative: shorter). For a claw that keeps landing to one side of the pin, or short of it, although odometry puts it there (run 120: ~1 in to the right). It means the same on the other half of the field.">
            <NumberField label="Aim right" suffix="in" step={0.25} nullable value={ov.aimRight} placeholder="0"
              onChange={v => setParam({ aimRight: v || null }, 'aim-right')} />
            <NumberField label="Aim ahead" suffix="in" step={0.25} nullable value={ov.aimAhead} placeholder="0"
              onChange={v => setParam({ aimAhead: v || null }, 'aim-ahead')} />
          </div>
        )}
        {atPin && (
          <div className="grid-2" title="Once there, keep driving on at this power until the robot stops against what's in front of it (chassis.pushUntilStopped, as at a loader), for a wall pin whose claw only seats when the robot rams the wall. Off: the drive ends at the pin.">
            <NumberField label="Push on at" suffix="/127" step={5} nullable value={ov.pinPush} placeholder="off"
              onChange={v => setParam({ pinPush: speed(v) || null }, 'pin-push')} />
            <NumberField label="...for up to" suffix="ms" step={50} nullable value={ov.pinPushMs} placeholder="400"
              disabled={!(r.pinPush > 0)}
              onChange={v => setParam({ pinPushMs: positive(v) || null }, 'pin-push-ms')} />
          </div>
        )}
        {atGoal && (
          <div className="grid-2" title="Drive at the goal plus this offset (field inches) instead of the goal itself, for a goal the robot keeps meeting off-centre; the reset, re-seat and donut still use the goal">
            <NumberField label="Aim x" suffix="in" step={0.5} nullable value={ov.aimDx} placeholder="0"
              onChange={v => setParam({ aimDx: v || null }, 'aim-dx')} />
            <NumberField label="Aim y" suffix="in" step={0.5} nullable value={ov.aimDy} placeholder="0"
              onChange={v => setParam({ aimDy: v || null }, 'aim-dy')} />
          </div>
        )}
        {atGoal && r.goalReset && turns && (
          <div className="row-between" title={`chassis.setPoseFromGoal again (no push) right before the ${action === 'turn' ? 'turn' : 'donut'}: for when work on the goal after the reset (the elevator's score) may have rocked the robot, so the ${action === 'turn' ? 'turn' : 'donut'} starts from the real goal`}>
            <span className="field-label">Re-seat before the {action === 'turn' ? 'turn' : 'donut'}</span>
            <Toggle checked={r.reseat} title="Reset the pose from the goal again"
              onChange={v => setParam({ reseat: v ? true : null }, 'reseat')} />
          </div>
        )}
      </div>

      <MechSection path={path} i={i} mechOn={mechOn} update={update} />

      {turns && (
        <>
          <div className="section-head sub">
            <span>{action === 'turn' ? 'Turn' : 'Donut'} <b className="count call-name">{action === 'turn' ? 'turnToHeading' : 'donut'}</b></span>
          </div>
          <div className="pad stack">
            <div className="grid-2">
              <NumberField label="Timeout" suffix="ms" step={100} nullable value={ov.turnTimeout}
                placeholder={auto(pp.turnTimeout, 'turn', DEFAULTS.turnTimeout)}
                title={`Its own timeout, separate from the move's. ${estHint('turn')}`}
                onChange={v => setParam({ turnTimeout: positive(v) }, 'turn-timeout')} />
              <Segmented label="Direction" value={r.turnDirection} options={DIRECTIONS}
                onChange={v => setParam({ turnDirection: v === 'auto' ? null : v }, 'turn-dir')} />
              {action === 'donut' && (
                <>
                  <NumberField label="Fast" suffix="/127" step={5} nullable value={ov.donutFast} placeholder={String(DEFAULTS.donutFast)}
                    title="Outside wheels" onChange={v => setParam({ donutFast: speed(v) }, 'donut-fast')} />
                  <NumberField label="Slow" suffix="/127" step={5} nullable value={ov.donutSlow} placeholder={String(DEFAULTS.donutSlow)}
                    title="Inside wheels" onChange={v => setParam({ donutSlow: speed(v) }, 'donut-slow')} />
                  <NumberField label="Min inner" suffix="/127" step={5} nullable value={ov.donutMinInner} placeholder="off"
                    disabled={r.donutKP > 0}
                    title={r.donutKP > 0
                      ? "Not used with the donut's own kP: it would hold the full split through the PID's brake, so it's left out of the code."
                      : "The least drive the inside wheels keep until the donut's exit (DonutParams minInner; the robot's code needs it). Off, a donut parked on its goal stops ~8° short and sits out its timeout."}
                    onChange={v => setParam({ donutMinInner: speed(v) || null }, 'donut-min-inner')} />
                  <NumberField label="Stall rescue" suffix="/127" step={5} nullable value={ov.donutStallInner} placeholder="off"
                    title="If the donut stops turning (under 25°/s for 150 ms, after 300 ms), drive the inside wheels this hard for a moment to break it free (DonutParams stallInner; the robot's code needs it). Off: it sits out its timeout."
                    onChange={v => setParam({ donutStallInner: speed(v) || null }, 'donut-stall-inner')} />
                  <NumberField label="kP" step={5} nullable value={ov.donutKP} placeholder={pp.donutKP ? String(pp.donutKP) : 'chassis'}
                    title="A PID of the donut's own (DonutParams kP; the robot's code needs DonutParams kP / kD, or it won't compile). Empty: the chassis's turn PID (5.5 / 40, which the turns keep), which parks a donut ~8° short on its goal, hence Min inner. 40 with kD 240 and Exit 2 (run 115 bench) ended within 0.6° of the heading, about as fast as Exit 6; under ~30 it parks short. Min inner is left out while it's set."
                    onChange={v => setParam({ donutKP: positive(v) || null }, 'donut-kp')} />
                  <NumberField label="kD" suffix="/tick" step={10} nullable value={ov.donutKD} placeholder={pp.donutKD ? String(pp.donutKD) : '0'}
                    disabled={!(r.donutKP > 0)}
                    title={r.donutKP > 0
                      ? "The donut PID's kD (DonutParams kD), per 10 ms tick, so about 5× kP: 200 at kP 40. Left at the chassis's 40 with a high kP, it brakes too late and overshoots 2.5-5°."
                      : "Set kP first: kD only goes with the donut's own kP."}
                    onChange={v => setParam({ donutKD: positive(v) || null }, 'donut-kd')} />
                  <NumberField label="Exit hold" suffix="ms" step={10} nullable value={ov.donutExitHold} placeholder={pp.donutExitHold ? String(pp.donutExitHold) : 'off'}
                    disabled={!(r.donutKP > 0)}
                    title={r.donutKP > 0
                      ? "After the exit, keep the donut's PID and its push into the goal running up to this long, ending once it turns under 20°/s (DonutParams exitHold; the robot's code needs it). Without it the push stops while the robot still orbits at ~90°/s and it slides 0.25-0.55 in off the post (run 115). For a donut before a short drive that has to start on its line, like a wall pin's (80 ms)."
                      : "Set kP first: the hold keeps the donut's own PID running past the exit."}
                    onChange={v => setParam({ donutExitHold: positive(v) || null }, 'donut-exit-hold')} />
                  <NumberField label="Exit" suffix="°" step={0.5} nullable value={ov.donutExit}
                    placeholder={exits && exits.donut > 0 ? String(exits.donut) : 'off'}
                    title={`Ends this close to its heading (earlyExitRange), so it coasts the rest. Empty: the robot's Donut exit. 0: no early exit (it settles on the heading, LemLib's exit).${r.donutKP > 0 ? " With the donut's own kP, 2: its PID has already braked it by then." : ''}`}
                    onChange={v => setParam({ donutExit: v == null ? null : Math.max(0, v) }, 'donut-exit')} />
                </>
              )}
            </div>
            {action === 'donut' && (
              <div className="row-between" title="Orbit a point behind the robot (forwards = false). Follows Reverse until you set it.">
                <span className="field-label">Orbit behind</span>
                <Toggle checked={r.donutBehind} title="Orbit behind" onChange={v => setParam({ donutBehind: v }, 'donut-behind')} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
