import type { AutonDefinition, MechAction, MechRaise, PathDefinition, PathPoint } from './types';
import { DEFAULTS } from './types';
import {
  actionOf, arrivals, headingOf, resolveParams, restOf, startOf, stepView, wrapDeg, type Offsets, type ResolvedParams,
} from './pathOps';
import { targetById } from './targets';
import { goalTier, MECH_LEVEL_MAX, MECH_LEVEL_MIN, mechFits } from './mech';
import { toMikLib } from './miklib';
import type { CodeFrame, CodeLibrary } from '../robot/config';

/** A robot pose: x and y in inches, theta in degrees. */

export interface Pose {
  x: number;
  y: number;
  theta: number;
}

/** Maps a field-frame pose to the frame the code is written in (identity for the output; the simulator's own). */
export type FrameMap = (p: Pose) => Pose;

const identity: FrameMap = p => p;

/** The standard frame: origin at the field's centre, +X toward red, compass headings (0 is +Y, clockwise). */
export const STANDARD_FRAME: FrameMap = p => ({ x: p.x - 72, y: p.y - 72, theta: p.theta + 90 });

/** The frame code is written in; mikLib's odometry is compass-based, so its code is always in the standard frame. */
export const outputFrame = (opts: Pick<CodeOptions, 'frame' | 'library'>): CodeFrame =>
  opts.library === 'miklib' ? 'standard' : opts.frame ?? '4253z';

const frameMap = (frame: CodeFrame): FrameMap => (frame === 'standard' ? STANDARD_FRAME : identity);

/** A spot's coordinates as written in the code's frame, for comments: (x, y) to one decimal. */
const whereIn = (map: FrameMap, t: { x: number; y: number }) => {
  const p = map({ x: t.x, y: t.y, theta: 0 });
  return `(${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10})`;
};

/**
 * What a generated line does, so the ghost's timings can be matched back to it. mech: an elevator action's lines (the
 * macros:: / claw:: calls and the waitUntilDone that lets the robot arrive before them); they never get an estimate.
 */
export type CallKind = 'pose' | 'move' | 'slow' | 'turn' | 'reset' | 'wait' | 'mech';

/** Estimated timeouts (ms) for one path's calls, by estimateKey. */
export type Estimates = ReadonlyMap<string, number>;
export const estimateKey = (point: number, call: 'move' | 'slow' | 'turn') => `${point}:${call}`;

/** The robot's early-exit settings (exitMove, exitGoal, exitTurn, exitDonut); 0 turns one off. */
export interface EarlyExits {
  move: number;
  goal: number;
  turn: number;
  donut: number;
  settle: number;
  topSpeed?: number;
  leeway?: number;
  loaderPush?: number;
  loaderPushMs?: number;
}

/** A point's note as one line of a C++ comment: line breaks and runs of spaces folded, "note: " in front; '' if none. */
export const noteText = (note: string | null | undefined): string => {
  const text = (note ?? '').replace(/\s+/g, ' ').trim();
  return text ? `note: ${text}` : '';
};

export const exitsOf = (robot: {
  exitMove: number; exitGoal: number; exitTurn: number; exitDonut: number; turnSettle?: number; maxSpeed?: number; timeoutLeeway?: number;
  loaderPush?: number; loaderPushTime?: number;
}): EarlyExits => ({
  move: Math.max(0, robot.exitMove ?? 0),
  goal: Math.max(0, robot.exitGoal ?? 0),
  turn: Math.max(0, robot.exitTurn ?? 0),
  donut: Math.max(0, robot.exitDonut ?? 0),
  settle: Math.max(0, robot.turnSettle ?? 0),
  ...(robot.maxSpeed ? { topSpeed: robot.maxSpeed, leeway: Math.max(0, robot.timeoutLeeway ?? 0) } : {}),
  ...((robot.loaderPush ?? 0) > 0 && (robot.loaderPushTime ?? 0) > 0
    ? { loaderPush: Math.min(127, robot.loaderPush!), loaderPushMs: robot.loaderPushTime! }
    : {}),
});

/** The shortest timeout (ms) for a slowed last part: its distance at its speed from a standstill, plus margin. */
export function slowPartFloor(inches: number, speed: number, exits: EarlyExits | null | undefined): number {
  if (!exits?.topSpeed || !(inches > 0) || !(speed > 0)) return 0;
  const seconds = inches / ((Math.min(127, speed) / 127) * exits.topSpeed);
  return Math.ceil((seconds * 1.25 * 1000 + (exits.leeway ?? 0)) / 50) * 50;
}

export const EXIT_MIN_SPEED = 1;

export const SLOW_LEAD = 2;

export const GOAL_SETTLE_MS = 100;

export const GOAL_PUSH_MS = 250;

export const STRAIGHT_DEG = 5;

/**
 * Whether a moveToPose drives about straight to its target (so the distance it drives is the distance there): it
 * starts facing along the line (backwards when it reverses) and ends facing along it too.
 */
export function straightPose(from: { x: number; y: number }, fromHeading: number, to: { x: number; y: number }, toHeading: number, reverse: boolean): boolean {
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-6) return true;
  const line = headingOf(to.x - from.x, to.y - from.y);
  const flip = reverse ? 180 : 0;
  return Math.abs(wrapDeg(fromHeading + flip - line)) <= STRAIGHT_DEG && Math.abs(wrapDeg(toHeading + flip - line)) <= STRAIGHT_DEG;
}

/** How far (in) before its target a point's last move ends early, or 0 to wait for LemLib's exit conditions. */
export function exitFor(
  r: Pick<ResolvedParams, 'minSpeed' | 'earlyExitRange'>, goal: boolean, exits: EarlyExits | null | undefined, goalOffset: number,
  pose = false,
): number {
  if (!exits || r.minSpeed !== 0) return 0;
  if (goal) {
    if (!(exits.goal > goalOffset)) return 0;
    return r.earlyExitRange > goalOffset ? r.earlyExitRange : exits.goal;
  }
  if (!(exits.move > 0)) return !pose && r.earlyExitRange > 0 ? r.earlyExitRange : 0;
  return r.earlyExitRange > 0 ? r.earlyExitRange : exits.move;
}

export interface CodeOptions extends Offsets {
  estimates?: (def: PathDefinition) => Estimates | undefined;
  exits?: EarlyExits | null;
  telemetry?: boolean;
  mech?: boolean;
  frame?: CodeFrame;
  library?: CodeLibrary;
}

export const RESEAT_MAX_CORRECTION = 3;

const BLOCKING = /^chassis\.(setPoseFromGoal|pushUntilStopped)\(/;

const STOPS = /^chassis\.(waitUntilDone|cancelMotion|setPoseFromGoal|pushUntilStopped)\(/;

/** Whether no chassis motion is still running after these lines, or null when they have no chassis call. */
function stoppedAfter(texts: readonly string[]): boolean | null {
  for (let k = texts.length - 1; k >= 0; k--) {
    const t = texts[k].trim();
    if (!t.startsWith('chassis.') || t.startsWith('chassis.setPose(')) continue;
    return STOPS.test(t);
  }
  return null;
}

const MARKED = /^(chassis\.(moveToPoint|moveToPose|turnToHeading|turnToPoint|swingToHeading|swingToPoint|donut|waitUntilDone|waitUntil|cancelMotion|setPoseFromGoal|pushUntilStopped)\(|pros::delay\()/;

/** Whether a line of code (with or without its indent) gets a telemetry::mark after it. */
export const isMarked = (line: string) => MARKED.test(line.trim());

/**
 * A function's body with telemetry::mark(id) after every marked line: ids base + 1, base + 2, ... in the order they're
 * written, so every line of the code has its own id (a path used twice logs the same ids twice, in order).
 */
export function withMarks(body: string[], base: number): string[] {
  const out: string[] = [];
  let k = 0;
  for (const line of body) {
    out.push(line);
    if (MARKED.test(line)) out.push(`telemetry::mark(${base + ++k});`);
  }
  return out;
}

/** A short hash of the code (FNV-1a, 8 hex digits): which code a log came from. */
export function codeHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** A number the way it reads best in C++: at most two decimals, no trailing zeros, no -0. */
export function num(v: number): string {
  const r = Math.round(v * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}

const KEYWORDS = new Set(
  ('alignas alignof and asm auto bitand bitor bool break case catch char class compl concept const consteval constexpr '
    + 'constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum '
    + 'explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not nullptr '
    + 'operator or private protected public register reinterpret_cast requires return short signed sizeof static '
    + 'static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union '
    + 'unsigned using virtual void volatile wchar_t while xor main run setup chassis').split(' '),
);

/** A path's name as a C++ function name: "Left side 2" -> left_side_2. */
export function cppName(name: string): string {
  let id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!id) id = 'path';
  if (/^[0-9]/.test(id)) id = `path_${id}`;
  if (KEYWORDS.has(id)) id = `${id}_path`;
  return id;
}

/** Where a generated line came from, so a timed-out motion can be pinned on its point. */
export interface LineSource {
  step: number;
  point: number;
  call: CallKind;
}

interface Line {
  text: string;
  source?: LineSource;
}

const params = (entries: [string, string | null][]) => {
  const set = entries.filter((e): e is [string, string] => e[1] != null);
  return set.length ? `, {${set.map(([k, v]) => `.${k} = ${v}`).join(', ')}}` : '';
};

const direction = (d: ResolvedParams['turnDirection']) =>
  d === 'cw' ? 'lemlib::AngularDirection::CW_CLOCKWISE' : d === 'ccw' ? 'lemlib::AngularDirection::CCW_COUNTERCLOCKWISE' : null;

const MECH_BLOCKING = /^macros::(swing_arm|wait_settled|drop|pickup|home)\(/;

const TIERS = ['alliance', 'neutral', 'centre'] as const;

/** The action a point's code carries out: none with the gate off, or when it doesn't fit the point (a score off a goal). */
function mechOf(p: PathPoint | undefined, on: boolean | undefined, pointIndex: number): MechAction | null {
  if (!on || !p?.mech) return null;
  const m = p.mech;
  if (m.kind === 'start') return pointIndex === 0 ? m : null;
  return mechFits(m.kind, p, { pointIndex, firstPath: false }) ? m : null;
}

/**
 * A call that aims the elevator at a score's macros::stage(level, tier), with a comment saying the level and the tier
 * (the goal's own unless the action sets one).
 */
function aimCall(name: 'aim' | 'aim_lift' | 'aim_swing_first', m: MechAction, target: string | null | undefined): string {
  const level = Math.min(MECH_LEVEL_MAX, Math.max(MECH_LEVEL_MIN, Math.round(m.level ?? MECH_LEVEL_MIN)));
  const own = goalTier(target);
  const tier = m.tier ?? own;
  return `macros::${name}(macros::stage(${level}, ${tier})); // L${level}, ${TIERS[tier]} ${tier === own ? 'goal' : 'tier'}`;
}

/** The ms argument of swing_arm / wait_settled: empty for the macro's own default. */
const mechTimeout = (m: MechAction) => (m.timeout != null && m.timeout > 0 ? String(Math.round(m.timeout)) : '');

/** What goes right after a point's first move (slot A): the calls that start the elevator while the robot drives. */
function mechWhileDriving(m: MechAction | null, target: string | null | undefined): string[] {
  if (m?.kind === 'score') {
    const raise = m.raise ?? 'drive';
    if (raise === 'drive') return [aimCall('aim_lift', m, target)];
    if (raise === 'swingFirst') return [aimCall('aim_swing_first', m, target)];
    return [];
  }
  if (m?.kind === 'home' && !m.waitHome) return ['macros::home_async();'];
  return [];
}

/**
 * What a point does once the robot is there (slot D), before its turn, donut or wait. A score raises the way its raise
 * says (at point 0, reached without a drive of its own to raise during, always at the goal).
 */
function mechOnArrival(m: MechAction | null, target: string | null | undefined, raise?: MechRaise): string[] {
  if (m?.kind === 'score') {
    const how = raise ?? m.raise ?? 'drive';
    const out: string[] = [];
    if (how === 'drive') out.push(`macros::swing_arm(${mechTimeout(m)});`);
    else {
      if (how === 'atGoal') out.push(aimCall('aim', m, target));
      out.push(`macros::wait_settled(${mechTimeout(m)});`);
    }
    out.push('macros::drop();');
    if (m.homeAfter !== false) out.push('macros::home_async();');
    return out;
  }
  if (m?.kind === 'pickup') return [...(m.waitHome ? [`macros::wait_settled(${mechTimeout(m)});`] : []), 'macros::pickup();'];
  if (m?.kind === 'home' && m.waitHome) return ['macros::home();'];
  return [];
}

/** Point 0's mechanism action when the path starts with its pose set. */
function mechAtStart(m: MechAction | null, target: string | null | undefined): string[] {
  if (m?.kind === 'start') return ['claw::grab();', 'macros::home_async();'];
  if (m?.kind === 'home') return [m.waitHome ? 'macros::home();' : 'macros::home_async();'];
  return mechOnArrival(m, target, 'atGoal');
}

/**
 * Point 0's action where the robot drove there (the lead-in) or was already there from the path before: a start is
 * only for an auton's start, a home that doesn't wait starts at once, and the rest happen at the goal or pin.
 */
function mechAtLeadIn(m: MechAction | null, target: string | null | undefined): string[] {
  if (m?.kind === 'start') return [];
  if (m?.kind === 'home' && !m.waitHome) return ['macros::home_async();'];
  return mechOnArrival(m, target, 'atGoal');
}

/**
 * An arrival block: the calls, after a waitUntilDone when one of them blocks and a motion may still be running (a
 * blocking call would otherwise run while the robot still drives, and the Log tab would end the move after it).
 */
function arrivalBlock(calls: string[], stopped: boolean): string[] {
  return calls.some(c => MECH_BLOCKING.test(c)) && !stopped ? ['chassis.waitUntilDone();', ...calls] : calls;
}

type Mode = 'code' | 'ghost' | 'measure';

const MEASURE_TIMEOUT = 8000;

interface PathOpts {
  setPose: boolean;
  map: FrameMap;
  offsets: Offsets;
  estimates?: Estimates;
  mode: Mode;
  leadInEstimate?: (alone: PathDefinition) => number | undefined;
  exits?: EarlyExits | null;
  mech?: boolean;
}

/** The params of a move: speeds, and either the point's own motion chaining or the early exit line. */
function moveParams(r: ResolvedParams, maxSpeed: number, lineExit: number): string {
  return params([
    ['forwards', r.reverse ? 'false' : null],
    ['maxSpeed', maxSpeed !== 127 ? num(maxSpeed) : null],
    ['minSpeed', lineExit > 0 ? num(EXIT_MIN_SPEED) : r.minSpeed !== 0 ? num(r.minSpeed) : null],
    ['earlyExitRange', lineExit > 0 ? num(lineExit) : r.earlyExitRange !== 0 ? num(r.earlyExitRange) : null],
  ]);
}

interface ExitPlan {
  line: number;
  asPoint: boolean;
  push: boolean;
}

/** A move's early exit as code; a straight moveToPose is written as a moveToPoint so it can end early. */
function exitPlan(pose: boolean, dist: number, exit: number, straight: boolean, goal: boolean): ExitPlan {
  const none: ExitPlan = { line: 0, asPoint: false, push: false };
  if (!(exit > 0)) return none;
  if (dist <= exit + 0.25) return goal ? { ...none, push: true } : none;
  if (!pose) return { ...none, line: exit };
  return straight ? { ...none, line: exit, asPoint: true } : none;
}

/** The body of one path: setPose (when asked) and the calls for every point after point 0. */
function pathLines(def: PathDefinition, step: number, opts: PathOpts): Line[] {
  const lines: Line[] = [];
  const pts = def.points;
  const arr = arrivals(def, opts.offsets);
  const { map, mode } = opts;
  const push = (text: string, point: number, call: CallKind) => lines.push({ text, source: { step, point, call } });

  if (pts.length && opts.setPose) {
    const at = map(startOf(arr[0]));
    push(`chassis.setPose(${num(at.x)}, ${num(at.y)}, ${num(wrapDeg(at.theta))});`, 0, 'pose');
    const startCalls = mechAtStart(mechOf(pts[0], opts.mech, 0), pts[0].target);
    for (const text of arrivalBlock(startCalls, !def.resetPose)) push(text, 0, 'mech');
  }
  const wait0 = pts.length ? resolveParams(def.params, pts[0].params).wait : 0;
  if (wait0 > 0) push(`pros::delay(${num(wait0)});`, 0, 'wait');

  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    const a = arr[i];
    const r = resolveParams(def.params, p.params);
    const t = targetById(p.target);
    const action = actionOf(p);
    const timeout = (call: 'move' | 'slow' | 'turn') => {
      if (mode === 'measure') return MEASURE_TIMEOUT;
      const set = call === 'turn' ? r.turnTimeout : r.timeout;
      return set ?? opts.estimates?.get(`${i}:${call}`) ?? (call === 'turn' ? DEFAULTS.turnTimeout : DEFAULTS.timeout);
    };
    const facing = a.faced ? `facing point ${i + 1}` : '';
    const comment = [
      !t ? '' : t.kind === 'goal' ? t.label : `claw on ${t.label} ${whereIn(map, t)}`,
      action === 'pose' ? facing : '',
      noteText(p.note),
    ].filter(Boolean).join(', ');
    const from = restOf(arr[i - 1]);
    let aim: { x: number; y: number } = a;
    if (t?.kind === 'goal' && (r.aimDx || r.aimDy)) aim = { x: aim.x + r.aimDx, y: aim.y + r.aimDy };
    if (t?.kind === 'pin' && (r.aimRight || r.aimAhead)) {
      const len = Math.hypot(a.x - from.x, a.y - from.y);
      if (len > 1e-9) {
        const s = r.reverse ? -1 : 1;
        const fx = (s * (a.x - from.x)) / len, fy = (s * (a.y - from.y)) / len;
        aim = { x: aim.x + r.aimRight * fy + r.aimAhead * fx, y: aim.y - r.aimRight * fx + r.aimAhead * fy };
      }
    }
    const to = map({ x: aim.x, y: aim.y, theta: a.theta });
    const theta = num(wrapDeg(to.theta));
    const after = num(wrapDeg(map({ x: a.x, y: a.y, theta: a.final }).theta));
    const move = (maxSpeed: number, ms: number, lineExit: number) => {
      const rest = moveParams(r, maxSpeed, lineExit);
      return action === 'pose'
        ? `chassis.moveToPose(${num(to.x)}, ${num(to.y)}, ${theta}, ${num(ms)}${rest});`
        : `chassis.moveToPoint(${num(to.x)}, ${num(to.y)}, ${num(ms)}${rest});`;
    };
    const dist = Math.hypot(aim.x - from.x, aim.y - from.y);
    const isGoal = t?.kind === 'goal';
    const exitAt = exitFor(r, isGoal, opts.exits, opts.offsets.goalOffset, action === 'pose');
    const straight = action !== 'pose' || straightPose(from, arr[i - 1].final, a, a.theta, r.reverse);
    const flags = { exited: false };
    const mech = mechOf(p, opts.mech, i);
    let driving = mechWhileDriving(mech, p.target);
    const startElevator = () => {
      for (const text of driving) push(text, i, 'mech');
      driving = [];
    };
    const last = (maxSpeed: number, call: 'move' | 'slow', part: number, note: string) => {
      const plan = exitPlan(action === 'pose', part, exitAt, straight, isGoal);
      flags.exited = plan.line > 0;
      let ms = timeout(call);
      if (call === 'slow' && mode !== 'measure' && r.timeout == null) ms = Math.max(ms, slowPartFloor(part - plan.line, maxSpeed, opts.exits));
      const text = plan.asPoint
        ? `chassis.moveToPoint(${num(to.x)}, ${num(to.y)}, ${num(ms)}${moveParams(r, maxSpeed, plan.line)});`
        : move(maxSpeed, ms, plan.line);
      push(`${text}${note ? ` // ${note}` : ''}`, i, call);
      startElevator();
      if (plan.push) {
        push(`pros::delay(${GOAL_PUSH_MS});`, i, call);
        push('chassis.cancelMotion();', i, call);
      }
    };

    if (r.slowdown > 0) {
      let cut = (1 - r.slowdown) * dist;
      if (exitAt > 0 && straight) cut = Math.min(cut, dist - exitAt - SLOW_LEAD);
      const slow = Math.min(r.maxSpeed, r.slowSpeed);
      if (cut > 0.25) {
        push(`${move(r.maxSpeed, timeout('move'), 0)}${comment ? ` // ${comment}` : ''}`, i, 'move');
        startElevator();
        push(`chassis.waitUntil(${num(cut)});`, i, 'move');
        push('chassis.cancelMotion();', i, 'move');
        last(slow, 'slow', dist - cut, `last ${Math.round(((dist - cut) / dist) * 100)}%`);
      } else {
        last(slow, 'slow', dist, [comment, 'slowed'].filter(Boolean).join(', '));
      }
    } else {
      last(r.maxSpeed, 'move', dist, comment);
    }

    if (t?.kind === 'goal' && r.goalReset) {
      const g = map({ x: t.x, y: t.y, theta: 0 });
      push('chassis.waitUntilDone();', i, 'reset');
      if (flags.exited && r.goalSettle > 0) push(`pros::delay(${num(r.goalSettle)});`, i, 'reset');
      push(`chassis.setPoseFromGoal(${num(g.x)}, ${num(g.y)}${params([
        ['forwards', r.reverse ? null : 'true'],
        ['distance', num(opts.offsets.goalOffset)],
        ['holdPower', r.goalHold > 0 ? num(r.goalHold) : null],
      ])});`, i, 'reset');
    } else if (isGoal && flags.exited) {
      push('chassis.waitUntilDone();', i, 'wait');
      push(`pros::delay(${GOAL_SETTLE_MS});`, i, 'wait');
    }

    const loaderPush = opts.exits?.loaderPush ?? 0;
    const pushed = t?.kind === 'loader' && loaderPush > 0;
    if (pushed) {
      push('chassis.waitUntilDone();', i, 'wait');
      push(`chassis.pushUntilStopped(${r.reverse ? 'false' : 'true'}, ${num(loaderPush)}, ${num(opts.exits?.loaderPushMs ?? 0)});`, i, 'wait');
    }
    const pinPushed = t?.kind === 'pin' && r.pinPush > 0 && r.pinPushMs > 0;
    if (pinPushed) {
      push('chassis.waitUntilDone();', i, 'wait');
      push(`chassis.pushUntilStopped(${r.reverse ? 'false' : 'true'}, ${num(r.pinPush)}, ${num(r.pinPushMs)});`, i, 'wait');
    }

    const arrival = mechOnArrival(mech, p.target);
    const elevated = arrival.length > 0;
    for (const text of arrivalBlock(arrival, stoppedAfter(lines.map(l => l.text)) ?? true)) push(text, i, 'mech');

    const turnExit = opts.exits?.turn ?? 0;
    const donutExit = r.donutExit ?? opts.exits?.donut ?? 0;
    const turnExitParams: [string, string | null][] = [
      ['minSpeed', turnExit > 0 ? num(EXIT_MIN_SPEED) : null],
      ['earlyExitRange', turnExit > 0 ? num(turnExit) : null],
    ];
    const settle = opts.exits?.settle ?? 0;
    if (action === 'turn' && flags.exited && !isGoal && !pushed && !pinPushed && !elevated && settle > 0) {
      push('chassis.waitUntilDone();', i, 'wait');
      push(`pros::delay(${num(settle)});`, i, 'wait');
    }
    if (r.reseat && t?.kind === 'goal' && r.goalReset && (action === 'turn' || action === 'donut')) {
      const g = map({ x: t.x, y: t.y, theta: 0 });
      push(`chassis.setPoseFromGoal(${num(g.x)}, ${num(g.y)}${params([
        ['forwards', r.reverse ? null : 'true'],
        ['distance', num(opts.offsets.goalOffset)],
        ['maxCorrection', num(RESEAT_MAX_CORRECTION)],
        ['pushPower', '0'],
        ['holdPower', r.goalHold > 0 ? num(r.goalHold) : null],
      ])}); // again, before the ${action === 'donut' ? 'donut' : 'turn'}`, i, 'reset');
    }
    if (action === 'turn' && a.faced) {
      const n = map({ x: pts[i + 1].x, y: pts[i + 1].y, theta: 0 });
      const nextReverse = resolveParams(def.params, pts[i + 1].params).reverse;
      push(`chassis.turnToPoint(${num(n.x)}, ${num(n.y)}, ${num(timeout('turn'))}${params([
        ['forwards', nextReverse ? 'false' : null],
        ['direction', direction(r.turnDirection)],
        ...turnExitParams,
      ])}); // ${facing}`, i, 'turn');
    } else if (action === 'turn') {
      push(`chassis.turnToHeading(${after}, ${num(timeout('turn'))}${params([
        ['direction', direction(r.turnDirection)],
        ...turnExitParams,
      ])});`, i, 'turn');
    } else if (action === 'donut') {
      const kP = r.donutKP;
      push(`chassis.donut(${after}, ${num(timeout('turn'))}${params([
        ['direction', direction(r.turnDirection)],
        ['forwards', r.donutBehind ? 'false' : null],
        ['fastSpeed', r.donutFast !== DEFAULTS.donutFast ? num(r.donutFast) : null],
        ['slowSpeed', r.donutSlow !== DEFAULTS.donutSlow ? num(r.donutSlow) : null],
        ['earlyExitRange', donutExit > 0 ? num(donutExit) : null],
        ['minInner', !(kP > 0) && r.donutMinInner !== DEFAULTS.donutMinInner ? num(r.donutMinInner) : null],
        ['stallInner', r.donutStallInner > 0 ? num(r.donutStallInner) : null],
        ['kP', kP > 0 ? num(kP) : null],
        ['kD', kP > 0 && r.donutKD > 0 ? num(r.donutKD) : null],
        ['exitHold', kP > 0 && r.donutExitHold > 0 ? num(r.donutExitHold) : null],
      ])});${a.faced ? ` // ${facing}` : ''}`, i, 'turn');
    }

    if (r.wait > 0) {
      const idle = elevated && stoppedAfter(lines.map(l => l.text)) === true;
      if (!BLOCKING.test(lines[lines.length - 1]?.text ?? '') && !idle) push('chassis.waitUntilDone();', i, 'wait');
      push(`pros::delay(${num(r.wait)});`, i, 'wait');
    }
  }
  return lines;
}

const fn = (name: string, body: string[], comment?: string) => [
  ...(comment ? [`// ${comment}`] : []),
  body.length ? `void ${name}() {` : `void ${name}() {}`,
  ...(body.length ? [...body.map(l => `    ${l}`), '}'] : []),
];

/** The comment at the top of the code that says which frame (and library) it's written for. */
const frameNote = (opts: CodeOptions): string[] => [
  outputFrame(opts) === 'standard'
    ? '// Standard frame: (0, 0) is the field\'s centre, +X toward red, +Y to blue\'s left, heading 0 is +Y, clockwise. Inches.'
    : '// 4253Z\'s frame: (0, 0) is the corner on blue\'s right, +X toward red, heading 0 faces red, clockwise. Inches.',
  ...(opts.library === 'miklib' ? ['// Written for mikLib (VEXcode).'] : []),
];

/** The code as LemLib calls, or rewritten for mikLib. */
const inLibrary = (code: string, opts: CodeOptions) => (opts.library === 'miklib' ? toMikLib(code) : code);

/** One path on its own, as a function. */
export function pathCode(name: string, def: PathDefinition, opts: CodeOptions): string {
  const lines = pathLines(def, 0, {
    setPose: !!def.resetPose, map: frameMap(outputFrame(opts)), offsets: opts, estimates: opts.estimates?.(def), mode: 'code', exits: opts.exits, mech: opts.mech,
  }).map(l => l.text);
  const body = opts.telemetry ? withMarks(lines, 1000) : lines;
  return inLibrary([`// ${name}, made in PointWeaver.`, ...frameNote(opts), '', ...fn(cppName(name), body)].join('\n') + '\n', opts);
}

/** Where a path leaves the robot (after any reset or donut), and which way it faces. */
function endOf(view: PathDefinition, offsets: Offsets): Pose | null {
  const arr = arrivals(view, offsets);
  const last = arr.at(-1);
  if (!last) return null;
  const at = restOf(last);
  return { x: at.x, y: at.y, theta: last.final };
}

export const LEAD_IN_GAP = 1;

/** The move to point 0 of a path that follows another in an auton, or nothing when the robot is already there. */
function leadIn(from: Pose | null, view: PathDefinition, step: number, opts: PathOpts & { label?: string }): Line[] {
  const p0 = view.points[0];
  if (!from || !p0 || view.resetPose) return [];
  const a0 = arrivals(view, opts.offsets)[0];
  const start = startOf(a0);
  if (Math.hypot(start.x - from.x, start.y - from.y) <= LEAD_IN_GAP) return [];
  const r = resolveParams(view.params, p0.params);
  const pose = p0.theta != null;
  let ms = MEASURE_TIMEOUT;
  if (opts.mode !== 'measure') {
    const goalTarget = targetById(p0.target)?.kind === 'goal' ? p0.target : null;
    const alone: PathDefinition = {
      params: view.params,
      points: [{ x: from.x, y: from.y, theta: from.theta }, { x: a0.x, y: a0.y, theta: pose ? a0.theta : null, target: goalTarget, params: p0.params }],
    };
    ms = r.timeout ?? opts.leadInEstimate?.(alone) ?? DEFAULTS.timeout;
  }
  const to = opts.map({ x: a0.x, y: a0.y, theta: a0.theta });
  const t = targetById(p0.target);
  const isGoal = t?.kind === 'goal';
  const exitAt = exitFor(r, isGoal, opts.exits, opts.offsets.goalOffset, pose);
  const straight = !pose || straightPose(from, from.theta, a0, a0.theta, r.reverse);
  const plan = exitPlan(pose, Math.hypot(a0.x - from.x, a0.y - from.y), exitAt, straight, isGoal);
  const rest = moveParams(r, r.maxSpeed, plan.line);
  const text = pose && !plan.asPoint
    ? `chassis.moveToPose(${num(to.x)}, ${num(to.y)}, ${num(wrapDeg(to.theta))}, ${num(ms)}${rest});`
    : `chassis.moveToPoint(${num(to.x)}, ${num(to.y)}, ${num(ms)}${rest});`;
  const lines: Line[] = [{ text: opts.label ? `${text} // to the start of ${opts.label}` : text, source: { step, point: 0, call: 'move' } }];
  if (plan.push) {
    lines.push({ text: `pros::delay(${GOAL_PUSH_MS});`, source: { step, point: 0, call: 'move' } });
    lines.push({ text: 'chassis.cancelMotion();', source: { step, point: 0, call: 'move' } });
  }
  if (t?.kind === 'goal' && r.goalReset) {
    const g = opts.map({ x: t.x, y: t.y, theta: 0 });
    lines.push({ text: 'chassis.waitUntilDone();', source: { step, point: 0, call: 'reset' } });
    if (plan.line > 0 && r.goalSettle > 0) lines.push({ text: `pros::delay(${num(r.goalSettle)});`, source: { step, point: 0, call: 'reset' } });
    lines.push({
      text: `chassis.setPoseFromGoal(${num(g.x)}, ${num(g.y)}${params([
        ['forwards', r.reverse ? null : 'true'],
        ['distance', num(opts.offsets.goalOffset)],
      ])});`,
      source: { step, point: 0, call: 'reset' },
    });
  } else if (r.wait > 0 || (isGoal && plan.line > 0)) {
    lines.push({ text: 'chassis.waitUntilDone();', source: { step, point: 0, call: 'wait' } });
    if (isGoal && plan.line > 0) lines.push({ text: `pros::delay(${GOAL_SETTLE_MS});`, source: { step, point: 0, call: 'wait' } });
  }
  return lines;
}

/** Point 0's mechanism action for a path that follows another in an auton. */
function leadInMech(view: PathDefinition, step: number, opts: Pick<PathOpts, 'mech'>, stopped: boolean): Line[] {
  const p0 = view.points[0];
  if (!p0 || view.resetPose) return [];
  return arrivalBlock(mechAtLeadIn(mechOf(p0, opts.mech, 0), p0.target), stopped).map(text => ({ text, source: { step, point: 0, call: 'mech' } }));
}

/**
 * A whole auton: a function for every path it uses (one more, ending in _rot180, for a path it also uses turned
 * around), then run(), which sets the start pose and calls them in order.
 */
export function autonCode(name: string, auton: AutonDefinition, paths: Record<string, PathDefinition>, opts: CodeOptions): string {
  const names = new Map<string, string>();
  const used = new Set<string>();
  const nameOf = (path: string) => {
    let id = names.get(path);
    if (id) return id;
    const base = cppName(path);
    id = base;
    for (let n = 2; used.has(id) || used.has(`${id}_rot180`); n++) id = `${base}_${n}`;
    names.set(path, id);
    used.add(id).add(`${id}_rot180`);
    return id;
  };

  const map = frameMap(outputFrame(opts));
  const out: string[] = [`// ${name}, made in PointWeaver.`, ...frameNote(opts)];
  const written = new Set<string>();
  const calls: string[] = [];
  let at: Pose | null = null;
  let stopped = true;
  const leavesStopped = new Map<string, boolean | null>();
  auton.steps.forEach((step, k) => {
    const def = paths[step.path];
    if (!def) {
      calls.push(`// missing path "${step.path}"`);
      return;
    }
    const id = `${nameOf(step.path)}${step.rotate ? '_rot180' : ''}`;
    const view = stepView(def, step);
    const lead = leadIn(at, view, k, {
      setPose: false, map, offsets: opts, mode: 'code', label: `${id}()`, exits: opts.exits,
      leadInEstimate: alone => opts.estimates?.(alone)?.get('1:move'),
    }).map(l => l.text);
    calls.push(...lead);
    stopped = stoppedAfter(lead) ?? stopped;
    if (k > 0) {
      const mech = leadInMech(view, k, opts, stopped).map(l => l.text);
      calls.push(...mech);
      stopped = stoppedAfter(mech) ?? stopped;
    }
    calls.push(`${id}();`);
    at = endOf(view, opts) ?? at;
    if (!written.has(id)) {
      written.add(id);
      const lines = pathLines(view, k, {
        setPose: !!def.resetPose, map, offsets: opts, estimates: opts.estimates?.(def), mode: 'code', exits: opts.exits, mech: opts.mech,
      }).map(l => l.text);
      leavesStopped.set(id, stoppedAfter(lines));
      const body = opts.telemetry ? withMarks(lines, written.size * 1000) : lines;
      out.push('', ...fn(id, body, step.rotate ? `${step.path}, turned 180 degrees` : step.path));
    }
    stopped = leavesStopped.get(id) ?? stopped;
  });

  const first = auton.steps[0];
  const firstDef = first && paths[first.path];
  const run: string[] = [];
  if (firstDef?.points.length && !firstDef.resetPose) {
    const view = stepView(firstDef, first);
    const a = map(startOf(arrivals(view, opts)[0]));
    run.push(`chassis.setPose(${num(a.x)}, ${num(a.y)}, ${num(wrapDeg(a.theta))});`);
    run.push(...mechAtStart(mechOf(view.points[0], opts.mech, 0), view.points[0].target));
  }
  run.push(...calls);
  if (!opts.telemetry) {
    out.push('', ...fn('run', run));
    return inLibrary(out.join('\n') + '\n', opts);
  }
  const marked = withMarks(run, 0);
  const hash = codeHash([...out, ...marked].join('\n'));
  out.push('', ...fn('run', [`telemetry::route(${JSON.stringify(`${name} #${hash}`)});`, ...marked]));
  return inLibrary(out.join('\n') + '\n', opts);
}

/** Steps to simulate: a path and whether it's turned around. */
export interface SimStep {
  def: PathDefinition;
  rotate?: boolean | null;
}

/**
 * The steps as one flat run() for the simulator, in its frame, with the source of every line (1-based numbers).
 * The first step always sets the pose.
 */
export function flatProgram(
  steps: SimStep[],
  map: FrameMap,
  opts: CodeOptions & { measure?: boolean },
): { code: string; sources: Map<number, LineSource> } {
  const lines: Line[] = [];
  let at: Pose | null = null;
  steps.forEach((s, k) => {
    const view = stepView(s.def, s);
    const pathOpts: PathOpts = {
      setPose: k === 0 || !!s.def.resetPose,
      map,
      offsets: opts,
      estimates: opts.estimates?.(s.def),
      mode: opts.measure ? 'measure' : 'ghost',
      exits: opts.exits,
      leadInEstimate: alone => opts.estimates?.(alone)?.get('1:move'),
      mech: opts.mech,
    };
    if (k > 0) {
      lines.push(...leadIn(at, view, k, pathOpts));
      lines.push(...leadInMech(view, k, pathOpts, stoppedAfter(lines.map(l => l.text)) ?? true));
    }
    lines.push(...pathLines(view, k, pathOpts));
    at = endOf(view, opts) ?? at;
  });
  const sources = new Map<number, LineSource>();
  const code = ['void run() {'];
  for (const l of lines) {
    code.push(`    ${l.text}`);
    if (l.source) sources.set(code.length, l.source);
  }
  code.push('}');
  return { code: code.join('\n') + '\n', sources };
}
