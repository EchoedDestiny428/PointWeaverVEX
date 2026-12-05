import { MECH_TIMES } from './mech';
import { DEFAULT_FIELD } from '../field';
import type { RobotConfig } from '../robot/config';
import { parseCpp, pickRoutine } from '../program/cppParser';
import { simulate } from '../sim/runtime';
import { estimateKey, exitsOf, flatProgram, type Estimates, type FrameMap, type LineSource, type Pose, type SimStep } from './codegen';
import { TARGETS } from './targets';
import type { PathDefinition } from './types';
import { FIELD_SIZE } from './types';

const HALF = FIELD_SIZE / 2;
export const toSimFrame: FrameMap = p => ({ x: HALF - p.x, y: HALF - p.y, theta: p.theta - 90 });
export const fromSimFrame: FrameMap = p => ({ x: HALF - p.x, y: HALF - p.y, theta: p.theta + 90 });

export interface GhostPose extends Pose {
  t: number;
  speed: number;
}

export interface Ghost {
  poses: GhostPose[];
  jumps: number[];
  duration: number;
  timeouts: LineSource[];
}

export const EMPTY_GHOST: Ghost = { poses: [], jumps: [], duration: 0, timeouts: [] };

const KEEP_EVERY_S = 0.02;

/**
 * The goals, in the simulator's frame, as places the robot's centre can't get closer to than goalOffset: a move
 * aimed at a goal's centre stops against it there, like the real robot, and waits for its exit or its timeout.
 */
export const goalStops = (robot: RobotConfig) =>
  TARGETS.filter(t => t.kind === 'goal').map(t => ({ ...toSimFrame({ x: t.x, y: t.y, theta: 0 }), radius: robot.goalOffset }));

/**
 * The loaders, the same way: the robot's centre can't get closer to a loader's spot than the claw offset, where the
 * claw is on it. A drive to a loader ends there anyway; the loader push (chassis.pushUntilStopped) stops against it.
 */
export const loaderStops = (robot: RobotConfig) =>
  TARGETS.filter(t => t.kind === 'loader').map(t => ({ ...toSimFrame({ x: t.x, y: t.y, theta: 0 }), radius: robot.clawOffset }));

/** How close the robot's centre can get to each wall pin before its front meets the wall. */
export const wallPinStops = (robot: RobotConfig) =>
  TARGETS.filter(t => t.id.startsWith('wall-pin')).map(t => {
    const gap = Math.min(t.x, FIELD_SIZE - t.x, t.y, FIELD_SIZE - t.y);
    return { ...toSimFrame({ x: t.x, y: t.y, theta: 0 }), radius: Math.max(0.5, robot.length / 2 - gap) };
  });

const run = (code: string, robot: RobotConfig, periodSeconds: number) => {
  const routine = pickRoutine(parseCpp(code));
  if (!routine) return null;
  return simulate(routine.body, {
    field: DEFAULT_FIELD,
    robot,
    mechanismTimes: MECH_TIMES,
    periodSeconds,
    obstacles: { walls: false, goals: false, loaders: false, elements: false },
    goalStops: [...goalStops(robot), ...loaderStops(robot), ...wallPinStops(robot)],
  });
};

/** Whether the generated code includes the points' mechanism actions (the Mech code setting). */
export const mechCodeOn = (robot: Pick<RobotConfig, 'mechCode'>) => (robot.mechCode ?? 0) >= 1;

/**
 * A suggested timeout from a call's ghost time: a quarter more (margin, in %), plus the leeway (ms), rounded up to
 * 50 ms.
 */
export const estimateFromSeconds = (seconds: number, leeway = 100, margin = 25) =>
  Math.ceil((seconds * 1000 * (1 + Math.max(0, margin) / 100) + Math.max(0, leeway)) / 50) * 50;

/** A motion's suggested timeout: donuts get the robot's own (smaller) margin, everything else a quarter more. */
const estimateFor = (e: { start: number; end: number; text: string }, robot: RobotConfig) =>
  estimateFromSeconds(e.end - e.start, robot.timeoutLeeway, /donut/.test(e.text) ? robot.donutTimeoutMargin ?? 25 : 25);

const estimateCache = new WeakMap<PathDefinition, { robot: RobotConfig; estimates: Estimates }>();

/**
 * How long each call of a path takes in the ghost (as a suggested timeout, ms), run on its own from point 0 with
 * long timeouts. Calls that never finish get no estimate. Cached per path object and robot.
 */
export function estimatesFor(def: PathDefinition, robot: RobotConfig): Estimates {
  const hit = estimateCache.get(def);
  if (hit && hit.robot === robot) return hit.estimates;
  const estimates = new Map<string, number>();
  if (def.points.length > 1) {
    const { code, sources } = flatProgram([{ def }], toSimFrame, {
      clawOffset: robot.clawOffset, goalOffset: robot.goalOffset, exits: exitsOf(robot), mech: mechCodeOn(robot), measure: true,
    });
    const sim = run(code, robot, 300);
    for (const e of sim?.timeline ?? []) {
      const src = sources.get(e.line);
      if (e.kind !== 'motion' || !src || (e.status !== 'done' && e.status !== 'cancelled')) continue;
      if (src.call !== 'move' && src.call !== 'slow' && src.call !== 'turn') continue;
      estimates.set(estimateKey(src.point, src.call), estimateFor(e, robot));
    }
  }
  estimateCache.set(def, { robot, estimates });
  return estimates;
}

/** Timeout estimates for each path of an auton, from the ghost's run of the whole auton. */
export function routeEstimates(steps: SimStep[], robot: RobotConfig): (def: PathDefinition) => Estimates {
  const longest = new Map<PathDefinition, Map<string, number>>();
  if (steps.length > 1 && steps.some(s => s.def.points.length > 1)) {
    const { code, sources } = flatProgram(steps, toSimFrame, {
      clawOffset: robot.clawOffset, goalOffset: robot.goalOffset, exits: exitsOf(robot), mech: mechCodeOn(robot), measure: true,
    });
    const sim = run(code, robot, 600);
    for (const e of sim?.timeline ?? []) {
      const src = sources.get(e.line);
      if (e.kind !== 'motion' || !src || src.point === 0 || (e.status !== 'done' && e.status !== 'cancelled')) continue;
      if (src.call !== 'move' && src.call !== 'slow' && src.call !== 'turn') continue;
      const def = steps[src.step].def;
      const calls = longest.get(def) ?? new Map<string, number>();
      longest.set(def, calls);
      const key = estimateKey(src.point, src.call);
      calls.set(key, Math.max(calls.get(key) ?? 0, estimateFor(e, robot)));
    }
  }
  return def => {
    const alone = estimatesFor(def, robot);
    const inRun = longest.get(def);
    if (!inRun) return alone;
    const out = new Map(alone);
    for (const [key, ms] of inRun) out.set(key, Math.max(out.get(key) ?? 0, ms));
    return out;
  };
}

/**
 * The ghost's code for some steps (simulator frame) and where each line came from: the code the app writes for this
 * robot (its exits, and its timeouts from routeEstimates), as one flat run().
 */
export const ghostProgram = (steps: SimStep[], robot: RobotConfig) =>
  flatProgram(steps, toSimFrame, {
    clawOffset: robot.clawOffset,
    goalOffset: robot.goalOffset,
    exits: exitsOf(robot),
    mech: mechCodeOn(robot),
    estimates: routeEstimates(steps, robot),
  });

/**
 * The ghost's code (from ghostProgram) driven by a robot, which can differ from the one it was written for: what the
 * same code would do on it. Null when the code has no run().
 */
export const simulateCode = (code: string, robot: RobotConfig, periodSeconds = 600) => run(code, robot, periodSeconds);

export function simulateSteps(steps: SimStep[], robot: RobotConfig, periodSeconds: number): Ghost {
  if (!steps.some(s => s.def.points.length > 1)) return EMPTY_GHOST;
  const { code, sources } = ghostProgram(steps, robot);
  const sim = run(code, robot, Math.max(periodSeconds * 4, 120));
  if (!sim) return EMPTY_GHOST;

  const resetTimes = sim.poseResets.filter(r => sources.get(r.line)?.call === 'reset').map(r => r.time);
  const every = Math.max(1, Math.round(KEEP_EVERY_S / sim.dt));
  const poses: GhostPose[] = [];
  const jumps: number[] = [];
  const last = sim.frameCount - 1;
  for (let i = 0; i <= last; i += every) {
    const p = fromSimFrame({ x: sim.x[i], y: sim.y[i], theta: sim.theta[i] });
    const prev = poses.at(-1);
    const t = i * sim.dt;
    const jumped = !!prev && resetTimes.some(rt => rt > prev.t - 1e-9 && rt <= t + 1e-9);
    if (jumped) jumps.push(poses.length);
    const speed = prev && !jumped ? Math.hypot(p.x - prev.x, p.y - prev.y) / (t - prev.t) : 0;
    poses.push({ ...p, t, speed });
    if (i < last && i + every > last) i = last - every;
  }

  const timeouts = sim.timeline
    .filter(e => e.status === 'timeout' && sources.has(e.line))
    .map(e => sources.get(e.line)!);
  return { poses, jumps, duration: poses.at(-1)?.t ?? 0, timeouts };
}

/** The ghost's pose at time t (s), between frames. */
export function poseAt(ghost: Ghost, t: number): Pose | null {
  const ps = ghost.poses;
  if (!ps.length) return null;
  if (t <= 0) return ps[0];
  if (t >= ghost.duration) return ps[ps.length - 1];
  let lo = 0;
  let hi = ps.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ps[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = ps[lo];
  const b = ps[hi];
  if (ghost.jumps.includes(hi)) return t < b.t ? a : b;
  const f = (t - a.t) / (b.t - a.t || 1);
  let dTheta = b.theta - a.theta;
  dTheta -= Math.round(dTheta / 360) * 360;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, theta: a.theta + dTheta * f };
}
