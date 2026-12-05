import { targetById } from './targets';
import type { MechAction, MechKind, MechRaise, PathDefinition, PathPoint } from './types';

export const MECH_KINDS: readonly MechKind[] = ['score', 'pickup', 'home', 'start'];
export const MECH_RAISES: readonly MechRaise[] = ['drive', 'swingFirst', 'atGoal'];
export const MECH_LEVEL_MIN = 1;
export const MECH_LEVEL_MAX = 7;

/** A point's action as read from its file: an unknown kind is dropped, the numbers clamped, unknown values unset. */
export function cleanMech(raw: unknown): MechAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (!MECH_KINDS.includes(m.kind as MechKind)) return null;
  const out: MechAction = { kind: m.kind as MechKind };
  if (typeof m.level === 'number' && Number.isFinite(m.level)) {
    out.level = Math.min(MECH_LEVEL_MAX, Math.max(MECH_LEVEL_MIN, Math.round(m.level)));
  }
  if (m.tier === 0 || m.tier === 1 || m.tier === 2) out.tier = m.tier;
  if (MECH_RAISES.includes(m.raise as MechRaise)) out.raise = m.raise as MechRaise;
  if (typeof m.homeAfter === 'boolean') out.homeAfter = m.homeAfter;
  if (typeof m.timeout === 'number' && Number.isFinite(m.timeout) && m.timeout > 0) out.timeout = Math.round(m.timeout);
  if (typeof m.waitHome === 'boolean') out.waitHome = m.waitHome;
  return out;
}

/** macros::stage's tier for a goal: 2 for the centre goal, 0 for an alliance (red or blue) goal, 1 for a neutral one. */
export function goalTier(targetId: string | null | undefined): 0 | 1 | 2 {
  if (targetId === 'goal-0') return 2;
  if (targetId && /^goal-(red|blue)-/.test(targetId)) return 0;
  return 1;
}

/** Whether an action fits a point: a score needs a goal, a pickup a loader or a pin, a start is point 0 of a first path. */
export function mechFits(kind: MechKind, point: Pick<PathPoint, 'target'>, opts: { pointIndex: number; firstPath: boolean }): boolean {
  const t = targetById(point.target);
  switch (kind) {
    case 'score':
      return t?.kind === 'goal';
    case 'pickup':
      return t?.kind === 'loader' || t?.kind === 'pin';
    case 'start':
      return opts.pointIndex === 0 && opts.firstPath;
    case 'home':
      return true;
  }
}

/** Scores on the same goal before point i of a path (for the next level). */
export function scoresBefore(def: PathDefinition, i: number, targetId: string | null | undefined): number {
  if (!targetId) return 0;
  return def.points.slice(0, i).filter(p => p.target === targetId && p.mech?.kind === 'score').length;
}

/**
 * The usual action for a point (offered, never applied on its own): a score at a goal, one level above the scores
 * already on it; a pickup at a loader or pin; nothing elsewhere.
 */
export function suggestMech(def: PathDefinition, i: number): MechAction | null {
  const p = def.points[i];
  const t = targetById(p?.target);
  if (!t) return null;
  if (t.kind === 'goal') return { kind: 'score', level: Math.min(MECH_LEVEL_MAX, 1 + scoresBefore(def, i, p.target)) };
  if (t.kind === 'loader' || t.kind === 'pin') return { kind: 'pickup' };
  return null;
}

/** A short label for the point list and the field: L5 for a score, ↓ pickup, ⌂ home, ▶ start. */
export function mechBadge(mech: MechAction | null | undefined): string {
  if (!mech) return '';
  switch (mech.kind) {
    case 'score':
      return `L${mech.level ?? MECH_LEVEL_MIN}`;
    case 'pickup':
      return '↓';
    case 'home':
      return '⌂';
    case 'start':
      return '▶';
  }
}

/** Words for an action, for titles and tooltips. */
export function mechTitle(mech: MechAction | null | undefined): string {
  if (!mech) return '';
  switch (mech.kind) {
    case 'score': {
      const raise = mech.raise === 'swingFirst' ? 'swing first' : mech.raise === 'atGoal' ? 'raise at the goal' : 'lift while driving';
      return `Score at L${mech.level ?? MECH_LEVEL_MIN} (${raise})${mech.homeAfter === false ? ', no home after' : ''}`;
    }
    case 'pickup':
      return mech.waitHome ? 'Pick up (after the arm is home)' : 'Pick up';
    case 'home':
      return mech.waitHome ? 'Home (wait until home)' : 'Home';
    case 'start':
      return 'Grab the preload and home';
  }
}

export const MECH_TIMES: Record<string, number> = {
  'macros::swing_arm': 900,
  'macros::wait_settled': 900,
  'macros::drop': 250,
  'macros::pickup': 250,
  'macros::home': 1000,
};
