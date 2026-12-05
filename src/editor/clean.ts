import { cleanMech } from './mech';
import { targetById } from './targets';
import type { AutonDefinition, PathDefinition, PathPoint } from './types';

/**
 * A point's elevator action as read from its file (cleanMech): a bad one is dropped (the point stays), a good one
 * comes back with only the fields it should have.
 */
function withCleanMech(p: PathPoint): PathPoint {
  if (!('mech' in p)) return p;
  const { mech: raw, ...rest } = p;
  const mech = cleanMech(raw);
  return mech ? { ...rest, mech } : rest;
}

/**
 * A path as read from its file: points without numbers dropped, and a snapped point put on its spot, wherever the
 * field model now has it (an unknown spot is dropped). Set the loader offsets (setLoaderOffsets) first.
 */
export function cleanPath(raw: unknown): PathDefinition {
  const d = (raw ?? {}) as Partial<PathDefinition>;
  return {
    ...d,
    points: Array.isArray(d.points)
      ? d.points
        .filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.y))
        .map(withCleanMech)
        .map(p => {
          if (!p.target) return p;
          const t = targetById(p.target);
          return t ? { ...p, x: t.x, y: t.y } : { ...p, target: null };
        })
      : [],
    params: d.params ?? null,
  };
}

/** An auton as read from its file: steps without a path name dropped. */
export function cleanAuton(raw: unknown): AutonDefinition {
  const d = (raw ?? {}) as Partial<AutonDefinition>;
  return { ...d, steps: Array.isArray(d.steps) ? d.steps.filter(s => typeof s?.path === 'string') : [] };
}
