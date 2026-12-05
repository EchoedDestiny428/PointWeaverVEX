import { MECH_LEVEL_MAX, MECH_LEVEL_MIN, mechFits, MECH_TIMES } from '../../editor/mech';
import type { MechAction, MechKind, PathDefinition, PathPoint } from '../../editor/types';

export const SWING_ARM_TIMEOUT = 1500;
export const WAIT_SETTLED_TIMEOUT = 2000;

/** The macro a score waits with at the goal: swing_arm after aim_lift, wait_settled for the other two ways. */
export const mechTimeoutDefault = (mech: MechAction) =>
  mech.kind === 'score' && (mech.raise ?? 'drive') === 'drive' ? SWING_ARM_TIMEOUT : WAIT_SETTLED_TIMEOUT;

/**
 * An action with its default values left out (level 1, raise 'drive', home after on, no timeout, no wait for home),
 * so a file only says what was changed. Any other field (from a later version) is kept as it is.
 */
export function tidyMech(mech: MechAction): MechAction {
  const out: MechAction = { ...mech };
  if (out.level != null) out.level = Math.min(MECH_LEVEL_MAX, Math.max(MECH_LEVEL_MIN, Math.round(out.level)));
  if (out.level == null || out.level === MECH_LEVEL_MIN) delete out.level;
  if (out.tier == null) delete out.tier;
  if (out.raise == null || out.raise === 'drive') delete out.raise;
  if (out.homeAfter !== false) delete out.homeAfter;
  if (out.timeout == null || !(out.timeout > 0)) delete out.timeout;
  else out.timeout = Math.round(out.timeout);
  if (out.waitHome !== true) delete out.waitHome;
  return out;
}

/** The action with a change made (null in the patch = back to the default). */
export const editMech = (mech: MechAction, patch: Partial<MechAction>) => tidyMech({ ...mech, ...patch });

/** Picking an action: the same kind keeps its settings, another kind starts from its defaults, null is none. */
export const pickMech = (mech: MechAction | null | undefined, kind: MechKind | null): MechAction | null =>
  kind == null ? null : mech?.kind === kind ? mech : { kind };

/** The path with point i's action set; null takes the field off the point (as if it never had one). */
export function setPointMech(def: PathDefinition, i: number, mech: MechAction | null): PathDefinition {
  return {
    ...def,
    points: def.points.map((p, j) => {
      if (j !== i) return p;
      if (mech) return { ...p, mech: tidyMech(mech) };
      const { mech: _dropped, ...rest } = p;
      return rest;
    }),
  };
}

/**
 * The actions to offer at a point, in this order: the ones that fit it, plus the one it already has when that one
 * doesn't fit (so it can still be seen and taken off).
 */
export function mechChoices(
  kinds: readonly MechKind[], point: Pick<PathPoint, 'target' | 'mech'>, opts: { pointIndex: number; firstPath: boolean },
): MechKind[] {
  const current = point.mech?.kind;
  return kinds.filter(k => k === current || mechFits(k, point, opts));
}

/** One blocking call the ghost waits on at the point, with its fixed time. */
export interface MechPart {
  call: string;
  ms: number;
}

/** The blocking calls an action makes once the robot has arrived (the async ones take no time in the ghost). */
export function mechBlockingCalls(mech: MechAction): string[] {
  switch (mech.kind) {
    case 'score':
      return [(mech.raise ?? 'drive') === 'drive' ? 'macros::swing_arm' : 'macros::wait_settled', 'macros::drop'];
    case 'pickup':
      return [...(mech.waitHome ? ['macros::wait_settled'] : []), 'macros::pickup'];
    case 'home':
      return mech.waitHome ? ['macros::home'] : [];
    case 'start':
      return [];
  }
}

/**
 * The ghost's fixed time for an action, call by call: the profile's mechanismTimes (the profile the ghost drives
 * with, editor/ghost.ts), or the phase 1 numbers above for a call it doesn't list.
 */
export function mechTime(mech: MechAction, times: Record<string, number> = MECH_TIMES): { parts: MechPart[]; ms: number } {
  const parts = mechBlockingCalls(mech).map(call => ({ call, ms: times[call] ?? 0 }));
  return { parts, ms: parts.reduce((s, p) => s + p.ms, 0) };
}

/** Seconds, two decimals: 1150 -> "1.15 s". */
export const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
