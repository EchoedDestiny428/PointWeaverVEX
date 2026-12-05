import type { MechAction, MechKind, MechRaise, PathDefinition } from '../../editor/types';
import type { HistoryMode } from '../../hooks/useLibrary';
import { MECH_KINDS, MECH_LEVEL_MAX, MECH_LEVEL_MIN, goalTier, mechFits, mechTitle, scoresBefore, suggestMech } from '../../editor/mech';
import { Icon } from '../../components/Icon';
import { NumberField, Segmented, Toggle } from '../../components/Controls';
import { editMech, mechChoices, mechTime, mechTimeoutDefault, pickMech, seconds, setPointMech } from './mechUi';

type Choice = MechKind | 'none';
type Update = (def: PathDefinition, mode?: HistoryMode) => void;

const KINDS: Record<MechKind, { label: string; title: string }> = {
  score: {
    label: 'Score',
    title: 'At a goal: raise the elevator to the stage, drop the piece once the robot is there, then home',
  },
  pickup: { label: 'Pickup', title: 'At a loader or pin: macros::pickup() closes the claw on the piece once the robot is there' },
  home: { label: 'Home', title: 'macros::home_async(): home the elevator while the robot drives on' },
  start: {
    label: 'Grab + home',
    title: 'claw::grab() holds the preload, then macros::home_async() homes the elevator during the wait at the start',
  },
};

const NONE = { value: 'none' as const, label: 'None', title: 'No elevator action here' };

const TIER_NAMES = ['Alliance', 'Neutral', 'Centre'] as const;

const RAISES: { value: MechRaise; label: string; title: string }[] = [
  {
    value: 'drive', label: 'Lift first',
    title: 'Lift while driving (the default): macros::aim_lift(P) right after the move, so the lift rises on the way; macros::swing_arm() swings the arm out at the goal',
  },
  {
    value: 'swingFirst', label: 'Swing first',
    title: 'macros::aim_swing_first(P) right after the move: the arm swings out low while driving, then the lift rises; macros::wait_settled() at the goal. Only where the claw has room to swing low without hitting a stack',
  },
  {
    value: 'atGoal', label: 'At the goal',
    title: 'macros::aim(P) once the robot is at the goal, then macros::wait_settled(): the lift and arm move together there. Simplest and slowest',
  },
];

/** What the robot does at the point, in the section head: the stage it scores at, or the macro it calls. */
const headCall = (mech: MechAction, autoTier: number) => {
  switch (mech.kind) {
    case 'score':
      return `stage(${mech.level ?? MECH_LEVEL_MIN}, ${mech.tier ?? autoTier})`;
    case 'pickup':
      return 'pickup';
    case 'home':
      return mech.waitHome ? 'home' : 'home_async';
    case 'start':
      return 'grab';
  }
};

/** Why an action that is on a point doesn't fit it (it stays until it's changed). */
const misfit = (kind: MechKind, pointIndex: number) => {
  switch (kind) {
    case 'score':
      return 'Not at a goal: snap the point to a goal to score there.';
    case 'pickup':
      return 'Not at a loader or pin: snap the point to one to pick up there.';
    case 'start':
      return pointIndex === 0
        ? 'Only the auton\'s first path grabs the preload, and this path is a later step.'
        : 'Only point 0 of the auton\'s first path grabs the preload.';
    case 'home':
      return '';
  }
};

/** What the ghost's time leaves out, or why there's nothing to wait for. */
const timeNote = (mech: MechAction) => {
  switch (mech.kind) {
    case 'score': {
      const raise = mech.raise ?? 'drive';
      const how = raise === 'drive'
        ? 'aim_lift returns at once, so the lift rising on the way takes no time here.'
        : raise === 'swingFirst'
          ? 'aim_swing_first returns at once: the swing and the lift run during the drive.'
          : 'aim returns at once; wait_settled waits for the lift and arm.';
      const home = mech.homeAfter === false ? '' : ' home_async after the drop takes no time (it homes while the robot drives on).';
      return `${how}${home} The real time depends on the level and how far the lift goes.`;
    }
    case 'pickup':
      return mech.waitHome ? 'wait_settled waits for the arm to be home before the claw closes.' : '';
    case 'home':
      return mech.waitHome ? 'macros::home() waits until the elevator is home.' : 'Nothing to wait for: home_async() homes while the robot drives on.';
    case 'start':
      return 'Nothing to wait for: claw::grab() and home_async() return at once, so the home runs during the wait at the start.';
  }
};

/** The ghost's fixed time for the action, the way the move estimates show. */
function MechTime({ mech, column }: { mech: MechAction; column?: boolean }) {
  const { parts, ms } = mechTime(mech);
  const from = parts.length
    ? `The ghost's fixed times: ${parts.map(p => `${p.call.replace(/^macros::/, '')} ${seconds(p.ms)}`).join(' + ')}. `
    : '';
  return (
    <div className={`readout ${column ? 'est' : ''}`} title={`${from}${timeNote(mech)}`}>
      <span className="field-label">Ghost time</span>
      <span className="num">{ms > 0 ? `≈ ${seconds(ms)}` : '0 s'}</span>
    </div>
  );
}

/** Pickup: wait for the arm to be home before the claw closes. Home: wait until it's home. */
function WaitHome({ mech, onChange }: { mech: MechAction; onChange: (v: boolean) => void }) {
  if (mech.kind === 'pickup') {
    return (
      <div className="row-between" title="macros::wait_settled() before macros::pickup(), so the arm is home before the claw closes">
        <span className="field-label">Wait for home first</span>
        <Toggle checked={!!mech.waitHome} title="Wait for the arm to be home first" onChange={onChange} />
      </div>
    );
  }
  if (mech.kind === 'home') {
    return (
      <div className="row-between" title="macros::home(): wait until the elevator is home (at most 2 s), instead of homing while the robot drives on (home_async)">
        <span className="field-label">Wait until home</span>
        <Toggle checked={!!mech.waitHome} title="Wait until the elevator is home" onChange={onChange} />
      </div>
    );
  }
  return null;
}

/** An action that doesn't fit its point: it stays (and shows) until it's changed. */
const Misfit = ({ text }: { text: string }) => (text ? <span className="hint mech-warn"><Icon name="warn" size={12} />{text}</span> : null);

/** With the robot's Mechanism code off, the action is only saved. */
const OffHint = () => (
  <span className="hint" title="Robot panel: Mech code (Mechanism code). 0 leaves every elevator action out of the code, which is then exactly as without them.">
    Saved, but not in the code until Mech code is 1 in the Robot panel.
  </span>
);

/** The Mechanism section of points 1 and up: what the elevator does at the point. */
export function MechSection({ path, i, mechOn, update }: { path: PathDefinition; i: number; mechOn: boolean; update: Update }) {
  const point = path.points[i];
  const mech = point.mech ?? null;
  const set = (m: MechAction | null, key: string) => update(setPointMech(path, i, m), `pt-${i}-mech-${key}`);
  const fit = { pointIndex: i, firstPath: false };
  const kinds = mechChoices(MECH_KINDS, point, fit);
  const options = [NONE, ...kinds.map(k => ({ value: k as Choice, ...KINDS[k] }))];
  const suggestion = mech ? null : suggestMech(path, i);
  const autoTier = goalTier(point.target);
  const nextLevel = Math.min(MECH_LEVEL_MAX, 1 + scoresBefore(path, i, point.target));

  return (
    <>
      <div className="section-head sub">
        <span>Mechanism {mech && <b className="count call-name">{headCall(mech, autoTier)}</b>}</span>
      </div>
      <div className="pad stack">
        <Segmented<Choice> label="Action" value={mech?.kind ?? 'none'} options={options}
          onChange={v => set(pickMech(mech, v === 'none' ? null : v), 'kind')} />
        {mech && !mechFits(mech.kind, point, fit) && <Misfit text={misfit(mech.kind, i)} />}
        {suggestion && (
          <button type="button" className="mech-suggest"
            title={`The usual action at this spot: ${mechTitle(suggestion)}. Nothing is added until you click.`}
            onClick={() => set(suggestion, 'kind')}>
            <Icon name="plus" size={12} />
            <span className="ellipsis">Add: {mechTitle(suggestion)}</span>
          </button>
        )}
        {!mech && !suggestion && <span className="hint">Snap the point to a goal to score there, or to a loader or pin to pick up.</span>}

        {mech?.kind === 'score' && (
          <>
            <Segmented label="Level" value={String(mech.level ?? MECH_LEVEL_MIN)}
              options={Array.from({ length: MECH_LEVEL_MAX - MECH_LEVEL_MIN + 1 }, (_, k) => {
                const n = MECH_LEVEL_MIN + k;
                return {
                  value: String(n), label: String(n),
                  title: `macros::stage(${n}, tier)${n === nextLevel ? '. The next one on this goal, after the scores on it earlier in this path' : ''}`,
                };
              })}
              onChange={v => set(editMech(mech, { level: Number(v) }), 'level')} />
            <Segmented label={`Tier (auto: ${TIER_NAMES[autoTier]})`} value={mech.tier == null ? 'auto' : String(mech.tier)}
              options={[
                { value: 'auto', label: 'Auto', title: `From the goal the point is on: ${TIER_NAMES[autoTier]} (tier ${autoTier})` },
                { value: '0', label: 'Alliance', title: 'Tier 0: a red or blue goal' },
                { value: '1', label: 'Neutral', title: 'Tier 1: a neutral goal (the lift 7 cm higher)' },
                { value: '2', label: 'Centre', title: 'Tier 2: the centre goal (the lift 14 cm higher)' },
              ]}
              onChange={v => set(editMech(mech, { tier: v === 'auto' ? null : (Number(v) as 0 | 1 | 2) }), 'tier')} />
            <Segmented label="Raise" value={mech.raise ?? 'drive'} options={RAISES}
              onChange={v => set(editMech(mech, { raise: v }), 'raise')} />
            <div className="row-between" title="macros::home_async() after the drop, so the elevator homes while the robot drives on">
              <span className="field-label">Home after the drop</span>
              <Toggle checked={mech.homeAfter !== false} title="Home after the drop"
                onChange={v => set(editMech(mech, { homeAfter: v ? null : false }), 'home-after')} />
            </div>
            <div className="grid-2">
              <NumberField label="Timeout" suffix="ms" step={100} nullable value={mech.timeout}
                placeholder={String(mechTimeoutDefault(mech))}
                title={`${(mech.raise ?? 'drive') === 'drive' ? 'macros::swing_arm' : 'macros::wait_settled'}(ms) gives up after this long. Empty: the macro's own ${mechTimeoutDefault(mech)} ms`}
                onChange={v => set(editMech(mech, { timeout: v != null && v > 0 ? v : null }), 'timeout')} />
              <MechTime mech={mech} column />
            </div>
          </>
        )}
        {mech && mech.kind !== 'score' && (
          <>
            <WaitHome mech={mech} onChange={v => set(editMech(mech, { waitHome: v ? true : null }), 'wait-home')} />
            <MechTime mech={mech} />
          </>
        )}
        {mech && !mechOn && <OffHint />}
      </div>
    </>
  );
}

/**
 * Point 0's "At the start": grab the preload and home (the auton's first path only), or just home. `firstPath` is
 * null when the path is open on its own, so the Inspector can't tell which autons start with it.
 */
export function StartMech({ path, firstPath, mechOn, update }: {
  path: PathDefinition;
  firstPath: boolean | null;
  mechOn: boolean;
  update: Update;
}) {
  const point = path.points[0];
  const mech = point.mech ?? null;
  const set = (m: MechAction | null, key: string) => update(setPointMech(path, 0, m), `pt-0-mech-${key}`);
  const fit = { pointIndex: 0, firstPath: firstPath ?? true };
  const offered: MechKind[] = ['start', 'home'];
  const kinds = mechChoices(mech && !offered.includes(mech.kind) ? [...offered, mech.kind] : offered, point, fit);
  const options = [NONE, ...kinds.map(k => ({
    value: k as Choice,
    ...KINDS[k],
    ...(k === 'start' && firstPath == null ? { title: `${KINDS.start.title}. Only counts on an auton's first path` } : {}),
  }))];

  return (
    <>
      <Segmented<Choice> label="At the start" value={mech?.kind ?? 'none'} options={options}
        onChange={v => set(pickMech(mech, v === 'none' ? null : v), 'kind')} />
      {mech && !mechFits(mech.kind, point, fit) && <Misfit text={misfit(mech.kind, 0)} />}
      {mech && (
        <>
          <WaitHome mech={mech} onChange={v => set(editMech(mech, { waitHome: v ? true : null }), 'wait-home')} />
          <MechTime mech={mech} />
        </>
      )}
      {mech && !mechOn && <OffHint />}
    </>
  );
}
