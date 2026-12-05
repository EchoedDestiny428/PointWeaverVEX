import { describe, expect, it } from 'vitest';
import { MECH_KINDS } from '../src/editor/mech';
import type { PathDefinition } from '../src/editor/types';
import {
  editMech, mechChoices, mechTime, mechTimeoutDefault, pickMech, seconds, setPointMech, tidyMech,
} from '../src/features/inspector/mechUi';

const path = (points: PathDefinition['points']): PathDefinition => ({ points, params: null });

const timed: Record<string, number> = {
  'macros::swing_arm': 800, 'macros::wait_settled': 700, 'macros::drop': 300, 'macros::pickup': 200, 'macros::home': 1100,
};

describe('editing a point\'s elevator action', () => {
  it('keeps only what differs from the defaults', () => {
    expect(tidyMech({ kind: 'score', level: 1, tier: null, raise: 'drive', homeAfter: true, timeout: null, waitHome: false }))
      .toEqual({ kind: 'score' });
    expect(tidyMech({ kind: 'score', level: 5.4, tier: 0, raise: 'swingFirst', homeAfter: false, timeout: 1234.6 }))
      .toEqual({ kind: 'score', level: 5, tier: 0, raise: 'swingFirst', homeAfter: false, timeout: 1235 });
    expect(tidyMech({ kind: 'score', level: 12 })).toEqual({ kind: 'score', level: 7 });
    expect(tidyMech({ kind: 'pickup', waitHome: true, timeout: 0 })).toEqual({ kind: 'pickup', waitHome: true });
  });

  it('sets a value back to its default with null, and keeps a tier picked by hand', () => {
    const m = editMech({ kind: 'score', level: 3 }, { tier: 1, raise: 'atGoal' });
    expect(m).toEqual({ kind: 'score', level: 3, tier: 1, raise: 'atGoal' });
    expect(editMech(m, { tier: null, raise: 'drive', level: 1 })).toEqual({ kind: 'score' });
    expect(editMech({ kind: 'score' }, { homeAfter: false })).toEqual({ kind: 'score', homeAfter: false });
    expect(editMech({ kind: 'score', homeAfter: false }, { homeAfter: null })).toEqual({ kind: 'score' });
  });

  it('keeps an action\'s settings when its kind is picked again, and starts afresh for another kind', () => {
    const score = { kind: 'score' as const, level: 4 };
    expect(pickMech(score, 'score')).toBe(score);
    expect(pickMech(score, 'pickup')).toEqual({ kind: 'pickup' });
    expect(pickMech(score, null)).toBeNull();
    expect(pickMech(null, 'home')).toEqual({ kind: 'home' });
  });

  it('takes the field off the point for none, so the file is as if it never had one', () => {
    const def = path([{ x: 0, y: 0 }, { x: 10, y: 10, target: 'goal-red-2' }]);
    const on = setPointMech(def, 1, { kind: 'score', level: 1, raise: 'drive' });
    expect(on.points[1].mech).toEqual({ kind: 'score' });
    expect(on.points[0]).toBe(def.points[0]);
    const off = setPointMech(on, 1, null);
    expect('mech' in off.points[1]).toBe(false);
    expect(JSON.stringify(off)).toBe(JSON.stringify(def));
  });
});

describe('which actions a point is offered', () => {
  const first = { pointIndex: 1, firstPath: false };
  it('offers a score at a goal and a pickup at a loader or pin, home anywhere', () => {
    expect(mechChoices(MECH_KINDS, { target: 'goal-red-2' }, first)).toEqual(['score', 'home']);
    expect(mechChoices(MECH_KINDS, { target: 'loader-red-bottom' }, first)).toEqual(['pickup', 'home']);
    expect(mechChoices(MECH_KINDS, { target: null }, first)).toEqual(['home']);
  });

  it('still shows an action the point already has when it doesn\'t fit', () => {
    expect(mechChoices(MECH_KINDS, { target: null, mech: { kind: 'score', level: 3 } }, first)).toEqual(['score', 'home']);
    expect(mechChoices(MECH_KINDS, { target: null, mech: { kind: 'start' } }, first)).toEqual(['home', 'start']);
  });

  it('offers the preload grab only at point 0 of the first path', () => {
    expect(mechChoices(['start', 'home'], { target: null }, { pointIndex: 0, firstPath: true })).toEqual(['start', 'home']);
    expect(mechChoices(['start', 'home'], { target: null }, { pointIndex: 0, firstPath: false })).toEqual(['home']);
  });
});

describe('the ghost\'s time for an action', () => {
  it('uses the phase 1 numbers for calls the profile doesn\'t list', () => {
    expect(mechTime({ kind: 'score' })).toEqual({
      parts: [{ call: 'macros::swing_arm', ms: 900 }, { call: 'macros::drop', ms: 250 }], ms: 1150,
    });
    expect(mechTime({ kind: 'score', raise: 'swingFirst' }).ms).toBe(1150);
    expect(mechTime({ kind: 'score', raise: 'atGoal' }).parts.map(p => p.call)).toEqual(['macros::wait_settled', 'macros::drop']);
    expect(mechTime({ kind: 'pickup' }).ms).toBe(250);
    expect(mechTime({ kind: 'pickup', waitHome: true }).ms).toBe(1150);
    expect(mechTime({ kind: 'home' })).toEqual({ parts: [], ms: 0 });
    expect(mechTime({ kind: 'home', waitHome: true }).ms).toBe(1000);
    expect(mechTime({ kind: 'start' }).ms).toBe(0);
  });

  it('reads the profile\'s mechanismTimes when it has them', () => {
    expect(mechTime({ kind: 'score' }, timed).ms).toBe(1100);
    expect(mechTime({ kind: 'score', raise: 'atGoal' }, timed).ms).toBe(1000);
    expect(mechTime({ kind: 'pickup', waitHome: true }, timed).ms).toBe(900);
    expect(mechTime({ kind: 'home', waitHome: true }, timed).ms).toBe(1100);
  });

  it('gives the macro\'s own timeout for an empty Timeout box', () => {
    expect(mechTimeoutDefault({ kind: 'score' })).toBe(1500);
    expect(mechTimeoutDefault({ kind: 'score', raise: 'swingFirst' })).toBe(2000);
    expect(mechTimeoutDefault({ kind: 'score', raise: 'atGoal' })).toBe(2000);
    expect(seconds(1150)).toBe('1.15 s');
  });
});
