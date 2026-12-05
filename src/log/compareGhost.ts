import { autonCode, exitsOf, isMarked, type CallKind, type LineSource, type Pose, type SimStep } from '../editor/codegen';
import { fromSimFrame, ghostProgram, mechCodeOn, poseAt, routeEstimates, simulateCode } from '../editor/ghost';
import type { AutonDefinition, PathDefinition } from '../editor/types';
import { ROBOT_FIELDS, type RobotConfig } from '../robot/config';
import type { SimResult, TimelineEntry } from '../sim/runtime';
import type { LoggedMark, RobotReset, RobotRun } from './robotRun';

const EMPTY: PathDefinition = { points: [], params: null };

const ASYNC_S = 0.01;
const TIMEOUT_TOL_MS = 5;

const MOTIONS = new Set(['moveToPoint', 'moveToPose', 'turnToHeading', 'turnToPoint', 'swingToHeading', 'swingToPoint', 'donut']);
const TIMEOUT_ARG: Record<string, number> = {
  moveToPoint: 2, moveToPose: 3, turnToHeading: 1, turnToPoint: 2, swingToHeading: 2, swingToPoint: 3, donut: 1,
};

/** What a marked line runs: a chassis method's name, or "delay". */
export function callOf(line: string): string {
  const t = line.trim();
  const m = /^chassis\.(\w+)\(/.exec(t);
  if (m) return m[1];
  return /^pros::delay\(/.test(t) ? 'delay' : '';
}

const isMotion = (call: string) => MOTIONS.has(call);

/** A call's arguments, split at the top-level commas. */
function argsOf(line: string): string[] {
  const open = line.indexOf('(');
  if (open < 0) return [];
  const out: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < line.length; i++) {
    const c = line[i];
    if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') {
      if (depth === 0) {
        out.push(line.slice(start, i).trim());
        return out;
      }
      depth--;
    } else if (c === ',' && depth === 0) {
      out.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  return out;
}

/** A motion line's timeout (ms), or NaN. */
export function timeoutOf(line: string): number {
  const k = TIMEOUT_ARG[callOf(line)];
  return k == null ? NaN : Number(argsOf(line)[k]);
}

/**
 * The marked lines of PointWeaver's robot code in the order they run, each with the id of the telemetry::mark after
 * it: run() from the top, going into each path function it calls.
 */
export function robotMarkOrder(code: string): { id: number; code: string }[] {
  const fns = new Map<string, string[]>();
  let name: string | null = null;
  let body: string[] = [];
  for (const raw of code.split(/\r?\n/)) {
    const head = /^void (\w+)\(\) \{(\})?\s*$/.exec(raw);
    if (head) {
      if (head[2]) fns.set(head[1], []);
      else {
        name = head[1];
        body = [];
      }
      continue;
    }
    if (name && raw.trim() === '}' && !/^\s/.test(raw)) {
      fns.set(name, body);
      name = null;
      continue;
    }
    if (name) body.push(raw.trim());
  }
  const out: { id: number; code: string }[] = [];
  const walk = (fn: string, depth: number) => {
    let last: string | null = null;
    for (const line of fns.get(fn) ?? []) {
      const mark = /^telemetry::mark\((\d+)\);/.exec(line);
      if (mark) {
        if (last) out.push({ id: Number(mark[1]), code: last });
        last = null;
        continue;
      }
      const call = /^(\w+)\(\);/.exec(line);
      if (call && fns.has(call[1]) && call[1] !== fn && depth < 8) {
        walk(call[1], depth + 1);
        last = null;
        continue;
      }
      if (line && !line.startsWith('//')) last = line;
    }
  };
  walk('run', 0);
  return out;
}

/** One marked line: the robot's mark id, the line, and the same line in the ghost's run(). */
export interface MarkStep {
  id: number;
  code: string;
  call: string;
  ghostLine: number;
  source: LineSource | undefined;
}

/** The robot code's marked lines paired with the ghost's, in the order both run them. */
export function markPlan(robotCode: string, ghostCode: string, sources: Map<number, LineSource>): { plan: MarkStep[]; problem: string | null } {
  const robot = robotMarkOrder(robotCode);
  const ghost: { line: number; code: string }[] = [];
  ghostCode.split('\n').forEach((l, i) => {
    if (isMarked(l)) ghost.push({ line: i + 1, code: l.trim() });
  });
  const plan: MarkStep[] = [];
  const n = Math.min(robot.length, ghost.length);
  for (let k = 0; k < n; k++) {
    const call = callOf(robot[k].code);
    const other = callOf(ghost[k].code);
    if (call !== other) {
      return { plan, problem: `mark ${k + 1}: the robot's code runs ${call || robot[k].code} where the ghost runs ${other || ghost[k].code}` };
    }
    plan.push({ id: robot[k].id, code: robot[k].code, call, ghostLine: ghost[k].line, source: sources.get(ghost[k].line) });
  }
  const problem = robot.length !== ghost.length ? `the robot's code has ${robot.length} marked lines, the ghost's ${ghost.length}` : null;
  return { plan, problem };
}

/**
 * A pose reset in the ghost's timeline: a setPose / setPoseFromGoal after the start (the run's own setPose is at 0).
 * The reset itself: a goal reset's push toward the goal before it is a wait entry of its own.
 */
const isReset = (e: TimelineEntry) =>
  /^chassis\.setPose(FromGoal)?\(/.test(e.text.trim()) && e.kind !== 'wait' && !(e.start === 0 && /setPose\(/.test(e.text));

interface ResetSource {
  kind: 'goal' | 'donut';
  line: number;
  label: string;
  start: number;
  ghost: ResetRow['ghost'];
}

const isDonut = (e: TimelineEntry) => e.kind === 'motion' && callOf(e.text) === 'donut';

const MISS_GOAL = 1;
const MISS_ROBOT = 1;
const FIRST_WEIGHT = 0.5;

/** Pairs the robot's pose resets with the ghost's reset sources by time; returns each reset's source index, or -1. */
export function pairResetsByTime(robot: number[], sources: { t: number; optional: boolean }[]): number[] {
  const n = robot.length;
  const m = sources.length;
  const out = new Array<number>(n).fill(-1);
  if (!n || !m) return out;
  const missed = [0];
  for (const s of sources) missed.push(missed[missed.length - 1] + (s.optional ? 0 : MISS_GOAL));
  const cost = Array.from({ length: n }, () => new Float64Array(m).fill(Infinity));
  const prev = Array.from({ length: n }, () => new Int32Array(m).fill(-1));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const behind = robot[i] - sources[j].t;
      let best = FIRST_WEIGHT * Math.abs(behind) + MISS_ROBOT * i + missed[j];
      let arg = -1;
      for (let i2 = 0; i2 < i; i2++) {
        for (let j2 = 0; j2 < j; j2++) {
          const c = cost[i2][j2];
          if (!Number.isFinite(c)) continue;
          const v = c + Math.abs(behind - (robot[i2] - sources[j2].t)) + MISS_ROBOT * (i - i2 - 1) + missed[j] - missed[j2 + 1];
          if (v < best) {
            best = v;
            arg = i2 * m + j2;
          }
        }
      }
      cost[i][j] = best;
      prev[i][j] = arg;
    }
  }
  let best = MISS_ROBOT * n;
  let end = -1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const v = cost[i][j] + MISS_ROBOT * (n - 1 - i);
      if (v < best) {
        best = v;
        end = i * m + j;
      }
    }
  }
  while (end >= 0) {
    const i = Math.floor(end / m);
    const j = end % m;
    out[i] = j;
    end = prev[i][j];
  }
  return out;
}

/** The first timeline entry of every line. */
const entriesByLine = (sim: SimResult) => {
  const out = new Map<number, TimelineEntry>();
  for (const e of sim.timeline) if (!out.has(e.line)) out.set(e.line, e);
  return out;
};

/** When the ghost passes a marked line: just after a motion starts (like the robot's async call), after anything else ends. */
const markTime = (e: TimelineEntry | undefined, dt: number) => {
  if (!e) return NaN;
  if (e.kind === 'motion') return e.start + dt;
  return e.status === 'unfinished' ? NaN : e.end;
};

/** Each plan step's robot time, from the logged marks matched in order. */
export function alignMarks(plan: MarkStep[], marks: LoggedMark[]) {
  const at = new Float64Array(plan.length).fill(NaN);
  const seen = new Uint8Array(plan.length);
  const WINDOW = 24;
  let ptr = 0;
  let unknown = 0;
  let matched = 0;
  for (const m of marks) {
    let j = -1;
    for (let k = ptr; k < Math.min(plan.length, ptr + WINDOW); k++) if (plan[k].id === m.id) { j = k; break; }
    if (j < 0) for (let k = ptr + WINDOW; k < plan.length; k++) if (plan[k].id === m.id) { j = k; break; }
    if (j < 0) {
      unknown++;
      continue;
    }
    at[j] = m.t;
    seen[j] = 1;
    matched++;
    ptr = j + 1;
  }
  let next = NaN;
  for (let k = ptr - 1; k >= 0; k--) {
    if (seen[k]) next = at[k];
    else at[k] = next;
  }
  return { at, seen, matched, unknown, reached: ptr };
}

/** Pairs each robot reset with the line that caused it, using the logged marks' times. */
function pairResetsByMarks(
  resets: RobotReset[], plan: MarkStep[], at: Float64Array, sources: ResetSource[], period: number,
): { r: RobotReset; s: ResetSource | null }[] {
  const tol = Math.max(0.03, 3 * (period || 0.01));
  const byLine = new Map(sources.map(s => [s.line, s]));
  const windows: { s: ResetSource; from: number; to: number; expect: number }[] = [];
  plan.forEach((p, j) => {
    const s = byLine.get(p.ghostLine);
    if (!s || !Number.isFinite(at[j])) return;
    if (s.kind === 'goal') {
      let from = 0;
      for (let k = j - 1; k >= 0; k--) {
        if (Number.isFinite(at[k]) && at[k] < at[j]) {
          from = at[k];
          break;
        }
      }
      windows.push({ s, from, to: at[j], expect: at[j] });
      return;
    }
    let end = Infinity;
    for (let k = j + 1; k < plan.length; k++) {
      const c = plan[k].call;
      if (c !== 'waitUntilDone' && c !== 'cancelMotion' && !isMotion(c)) continue;
      if (Number.isFinite(at[k])) end = c === 'waitUntilDone' || c === 'cancelMotion' ? at[k] : at[k] - ASYNC_S;
      break;
    }
    const ghostLength = s.ghost ? Math.max(0, s.ghost.t - s.start) : 0;
    windows.push({ s, from: at[j], to: end, expect: Number.isFinite(end) ? end : at[j] + ghostLength });
  });
  const taken = new Set<number>();
  return resets.map(r => {
    let best = -1;
    let bestD = Infinity;
    windows.forEach((w, k) => {
      if (taken.has(k) || r.t < w.from - tol || r.t > w.to + tol) return;
      const d = Math.abs(r.t - w.expect);
      if (d < bestD) {
        best = k;
        bestD = d;
      }
    });
    if (best >= 0) taken.add(best);
    return { r, s: best >= 0 ? windows[best].s : null };
  });
}

export interface MoveRow {
  index: number;
  id: number;
  call: string;
  kind: CallKind | null;
  step: number | null;
  point: number | null;
  path: string;
  code: string;
  timeoutMs: number;
  ghost: { start: number; end: number; status: string } | null;
  robot: { start: number; end: number; status: 'done' | 'timeout' | 'cancelled' | 'unfinished'; guessed: boolean } | null;
  diff: number;
  startGap: number;
  endGap: number;
}

export interface StepRow {
  step: number;
  path: string;
  robot: number;
  ghost: number;
}

export interface ResetRow {
  label: string;
  kind: 'goal' | 'donut' | null;
  ghost: { t: number; dx: number; dy: number } | null;
  robot: RobotReset | null;
  behind: number;
}

/** A point in the run both can be timed at: a robot time and the ghost line it lines up with. */
export interface FitEvent {
  t: number;
  line: number;
}

export interface Comparison {
  auton: string;
  hash: { logged: string | null; now: string | null };
  marks: { matched: number; total: number; unknown: number; guessed: number; problem: string | null } | null;
  moves: MoveRow[];
  steps: StepRow[];
  resets: ResetRow[];
  sync: ((t: number) => number) | null;
  program: { code: string; sources: Map<number, LineSource> };
  sim: SimResult | null;
  events: FitEvent[];
  trouble: number | null;
  robotTime: number;
  ghostTime: number;
}

export interface CompareInput {
  name: string;
  auton: AutonDefinition;
  paths: Record<string, PathDefinition>;
  robot: RobotConfig;
  drive?: RobotConfig;
}

export const autonSteps = (auton: AutonDefinition, paths: Record<string, PathDefinition>): SimStep[] =>
  auton.steps.map(s => ({ def: paths[s.path] ?? EMPTY, rotate: s.rotate }));

/** The robot code PointWeaver writes for an auton with Log marks on, as the app writes it (the same timeouts). */
export function markedCode({ name, auton, paths, robot }: CompareInput): string {
  return autonCode(name, auton, paths, {
    clawOffset: robot.clawOffset,
    goalOffset: robot.goalOffset,
    exits: exitsOf(robot),
    telemetry: true,
    mech: mechCodeOn(robot),
    estimates: routeEstimates(autonSteps(auton, paths), robot),
  });
}

export const hashOf = (code: string) => /telemetry::route\(".*#([0-9a-f]{8})"\)/.exec(code)?.[1] ?? null;

const ghostPose = (sim: SimResult, t: number): Pose | null => {
  if (!Number.isFinite(t) || !sim.frameCount) return null;
  const k = Math.max(0, Math.min(sim.frameCount - 1, Math.round(t / sim.dt)));
  return fromSimFrame({ x: sim.x[k], y: sim.y[k], theta: sim.theta[k] });
};

const gap = (a: Pose | null, b: Pose | null) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : NaN);

/** Piecewise-linear through (robot, ghost) time pairs; past either end, the same offset as the end. */
function syncThrough(pairs: [number, number][]): (t: number) => number {
  return t => {
    if (!pairs.length) return t;
    if (t <= pairs[0][0]) return Math.max(0, t - pairs[0][0] + pairs[0][1]);
    let lo = 0;
    let hi = pairs.length - 1;
    if (t >= pairs[hi][0]) return t - pairs[hi][0] + pairs[hi][1];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pairs[mid][0] <= t) lo = mid;
      else hi = mid;
    }
    const [r0, g0] = pairs[lo];
    const [r1, g1] = pairs[hi];
    return g0 + ((t - r0) / (r1 - r0 || 1)) * (g1 - g0);
  };
}

export function compareRun(run: RobotRun, input: CompareInput): Comparison {
  const { auton, paths, robot } = input;
  const steps = autonSteps(auton, paths);
  const program = ghostProgram(steps, robot);
  const sim = simulateCode(program.code, input.drive ?? robot, 120);
  const pathName = (step: number | null) => {
    if (step == null) return '';
    const s = auton.steps[step];
    return s ? `${s.path}${s.rotate ? ' (180°)' : ''}` : '';
  };
  const code = markedCode(input);
  const hash = { logged: run.route?.hash ?? null, now: hashOf(code) };
  const trouble = run.events[0]?.t ?? null;
  const skipped = run.resets.find(r => r.skipped)?.t ?? null;
  const firstTrouble = [trouble, skipped].filter((v): v is number => v != null).sort((a, b) => a - b)[0] ?? null;

  const sources: ResetSource[] = [];
  const seenLines = new Set<number>();
  for (const e of sim?.timeline ?? []) {
    const kind = isReset(e) ? 'goal' : isDonut(e) ? 'donut' : null;
    if (!kind || seenLines.has(e.line)) continue;
    seenLines.add(e.line);
    const src = program.sources.get(e.line);
    const reseat = kind === 'goal' && /\.pushPower\s*=\s*0\s*[,}]/.test(e.text);
    const where = src ? `${pathName(src.step)} p${src.point}${reseat ? ' re-seat' : ''}` : `line ${e.line}`;
    if (kind === 'goal') {
      const r = sim!.poseResets.find(p => p.line === e.line);
      const from = r ? fromSimFrame(r.from) : null;
      const to = r ? fromSimFrame(r.to) : null;
      sources.push({
        kind, line: e.line, label: where, start: e.start, ghost: { t: e.end, dx: from && to ? to.x - from.x : 0, dy: from && to ? to.y - from.y : 0 },
      });
    } else {
      sources.push({
        kind, line: e.line, label: `${where} donut re-anchor`, start: e.start, ghost: e.status === 'unfinished' ? null : { t: e.end, dx: 0, dy: 0 },
      });
    }
  }
  const robotResets = run.resets.filter(r => r.t > 0.05);
  const rowOf = (r: RobotReset, s: ResetSource | null): ResetRow => ({
    label: s?.label ?? '', kind: s?.kind ?? null, ghost: s?.ghost ?? null, robot: r, behind: s?.ghost ? r.t - s.ghost.t : NaN,
  });

  const base = {
    auton: input.name, hash, program, sim, trouble: firstTrouble,
    robotTime: run.lastMotion || run.track.duration, ghostTime: sim?.duration ?? 0,
  };
  if (!run.marks.length || !sim) {
    const timed = sources.filter(s => s.ghost);
    const pick = pairResetsByTime(robotResets.map(r => r.t), timed.map(s => ({ t: s.ghost!.t, optional: s.kind === 'donut' })));
    const resets = robotResets.map((r, k) => rowOf(r, pick[k] >= 0 ? timed[pick[k]] : null));
    const events: FitEvent[] = [];
    resets.forEach((row, k) => {
      const s = pick[k] >= 0 ? timed[pick[k]] : null;
      if (s?.kind !== 'goal' || (firstTrouble != null && row.robot!.t >= firstTrouble)) return;
      if (events.length && row.robot!.t <= events[events.length - 1].t) return;
      events.push({ t: row.robot!.t, line: s.line });
    });
    const last = [...resets].reverse().find(r => r.robot && r.ghost);
    return {
      ...base, resets, marks: null, moves: [], steps: [], sync: null, events,
      ...(last ? { robotTime: last.robot!.t, ghostTime: last.ghost!.t } : {}),
    };
  }

  const { plan, problem } = markPlan(code, program.code, program.sources);
  const { at, seen, matched, unknown, reached } = alignMarks(plan, run.marks);
  const byLine = entriesByLine(sim);
  const g = plan.map(p => markTime(byLine.get(p.ghostLine), sim.dt));
  const resets = pairResetsByMarks(robotResets, plan, at, sources, run.period).map(({ r, s }) => rowOf(r, s));

  const moves: MoveRow[] = [];
  plan.forEach((p, j) => {
    if (!isMotion(p.call)) return;
    const entry = byLine.get(p.ghostLine);
    const ghost = entry ? { start: entry.start, end: entry.end, status: entry.status } : null;
    let robotRow: MoveRow['robot'] = null;
    if (Number.isFinite(at[j])) {
      const start = at[j] - ASYNC_S;
      let end = NaN;
      let status: NonNullable<MoveRow['robot']>['status'] = 'unfinished';
      let guessed = !seen[j];
      let ender = '';
      let delayed = false;
      for (let k = j + 1; k < plan.length; k++) {
        const c = plan[k].call;
        if (c === 'delay') delayed = true;
        if (c !== 'waitUntilDone' && c !== 'cancelMotion' && !isMotion(c)) continue;
        ender = c;
        if (!Number.isFinite(at[k])) break;
        end = c === 'waitUntilDone' || c === 'cancelMotion' ? at[k] : at[k] - ASYNC_S;
        status = c === 'cancelMotion' ? 'cancelled' : 'done';
        guessed ||= !seen[k];
        break;
      }
      const motionOver = () => {
        const { poses } = run.track;
        let k = poses.findIndex(q => q.t >= start + ASYNC_S);
        if (k < 0) return NaN;
        while (k < poses.length && run.moving[k]) k++;
        return k < poses.length ? poses[k].t : NaN;
      };
      if (!ender) {
        const over = motionOver();
        if (Number.isFinite(over)) {
          end = over;
          status = 'done';
          guessed = true;
        }
      } else if (delayed && Number.isFinite(end) && isMotion(ender)) {
        const over = motionOver();
        if (Number.isFinite(over) && over < end) {
          end = over;
          guessed = true;
        }
      }
      const timeout = timeoutOf(p.code);
      if ((status === 'done' || status === 'cancelled') && Number.isFinite(timeout) && (end - start) * 1000 >= timeout - TIMEOUT_TOL_MS) status = 'timeout';
      robotRow = { start, end, status, guessed };
    }
    const diff = robotRow && ghost && Number.isFinite(robotRow.end) ? robotRow.end - robotRow.start - (ghost.end - ghost.start) : NaN;
    moves.push({
      index: j,
      id: p.id,
      call: p.call,
      kind: p.source?.call ?? null,
      step: p.source?.step ?? null,
      point: p.source?.point ?? null,
      path: pathName(p.source?.step ?? null),
      code: p.code,
      timeoutMs: timeoutOf(p.code),
      ghost,
      robot: robotRow,
      diff,
      startGap: robotRow && ghost ? gap(poseAt(run.track, robotRow.start), ghostPose(sim, ghost.start)) : NaN,
      endGap: robotRow && ghost ? gap(poseAt(run.track, robotRow.end), ghostPose(sim, ghost.end)) : NaN,
    });
  });

  const stepRows: StepRow[] = [];
  let prevR = 0;
  let prevG = 0;
  auton.steps.forEach((_, k) => {
    let last = -1;
    plan.forEach((p, j) => {
      if (p.source?.step === k) last = j;
    });
    if (last < 0) return;
    const r = at[last];
    const gt = g[last];
    stepRows.push({ step: k, path: pathName(k), robot: r - prevR, ghost: gt - prevG });
    if (Number.isFinite(r)) prevR = r;
    if (Number.isFinite(gt)) prevG = gt;
  });

  const pairs: [number, number][] = [];
  const events: FitEvent[] = [];
  plan.forEach((p, j) => {
    if (!seen[j] || !Number.isFinite(g[j])) return;
    if (pairs.length && at[j] <= pairs[pairs.length - 1][0]) return;
    pairs.push([at[j], g[j]]);
    if (firstTrouble == null || at[j] < firstTrouble) events.push({ t: at[j], line: p.ghostLine });
  });

  const lastSeen = reached > 0 ? at[reached - 1] : NaN;
  return {
    ...base,
    resets,
    marks: { matched, total: plan.length, unknown, guessed: reached - matched, problem },
    moves,
    steps: stepRows,
    sync: syncThrough(pairs),
    events,
    robotTime: Number.isFinite(lastSeen) ? lastSeen : run.track.duration,
    ghostTime: reached > 0 && Number.isFinite(g[reached - 1]) ? g[reached - 1] : sim.duration,
  };
}

export const FIT_KEYS = ['maxSpeed', 'acceleration', 'deceleration', 'maxTurnRate', 'turnAcceleration', 'donutRate'] as const;
export type FitKey = (typeof FIT_KEYS)[number];

export interface FitResult {
  robot: RobotConfig;
  changes: { key: FitKey; label: string; unit: string; from: number; to: number }[];
  before: number;
  after: number;
  points: number;
  runs: number;
}

/** How far the ghost's times between the lined-up points are from the robot's (rms, s). */
export function fitError(code: string, events: FitEvent[], robot: RobotConfig): number {
  const sim = simulateCode(code, robot, 120);
  if (!sim || !events.length) return Infinity;
  const byLine = entriesByLine(sim);
  let sum = 0;
  let prevR = 0;
  let prevG = 0;
  for (const e of events) {
    const gt = markTime(byLine.get(e.line), sim.dt);
    if (!Number.isFinite(gt)) {
      sum += 1;
      continue;
    }
    const d = e.t - prevR - (gt - prevG);
    sum += d * d;
    prevR = e.t;
    prevG = gt;
  }
  return Math.sqrt(sum / events.length);
}

const fieldOf = (key: FitKey) => ROBOT_FIELDS.find(f => f.key === key)!;

const FIT_HOLD = 0.03;
const SPEED_HOLD_NO_MARKS = 0.3;
const FIT_RANGE = 2.5;
const FIT_GAIN = 0.005;

/** Finds ghost settings that best match the robot's logged run; returns null if aborted. */
export async function fitGhost(
  cmp: Comparison,
  robot: RobotConfig,
  opts: { measured?: { topSpeed: number; turnRate: number }; onProgress?: (f: number) => void; signal?: { aborted: boolean } } = {},
): Promise<FitResult | null> {
  const { events, program } = cmp;
  const { onProgress, measured, signal } = opts;
  if (events.length < 3) return null;
  const snap = (key: FitKey, v: number) => {
    const f = fieldOf(key);
    const stepped = Math.round(v / f.step) * f.step;
    return Math.max(f.min, Math.min(f.max, Number(stepped.toFixed(4))));
  };
  const floors = new Map<FitKey, number>();
  if (measured && measured.topSpeed > 10) floors.set('maxSpeed', snap('maxSpeed', Math.floor(measured.topSpeed * 0.98)));
  if (measured && measured.turnRate > 60) floors.set('maxTurnRate', snap('maxTurnRate', Math.floor((measured.turnRate * 0.95) / 10) * 10));
  const start: RobotConfig = { ...robot, deceleration: robot.deceleration > 0 ? robot.deceleration : robot.acceleration };
  for (const [k, v] of floors) start[k] = Math.max(start[k], v);
  const keys = FIT_KEYS.filter(k => {
    if (k === 'donutRate') return /chassis\.donut\(/.test(program.code);
    if (k === 'maxTurnRate' || k === 'turnAcceleration') return /chassis\.(turnTo|swingTo|donut)/.test(program.code);
    return true;
  });
  const limits = new Map(keys.map(k => {
    const lo = Math.max(snap(k, start[k] / FIT_RANGE), floors.get(k) ?? -Infinity);
    return [k, [Math.min(lo, start[k]), Math.max(snap(k, start[k] * FIT_RANGE), start[k])]] as const;
  }));
  const holdOf = (k: FitKey) => (k === 'maxSpeed' && !cmp.marks ? SPEED_HOLD_NO_MARKS : FIT_HOLD);
  const score = (cand: RobotConfig) => {
    let hold = 0;
    for (const k of keys) hold += holdOf(k) * Math.log(cand[k] / start[k]) ** 2;
    return fitError(program.code, events, cand) + hold;
  };
  let best = start;
  const before = fitError(program.code, events, robot);
  let bestScore = score(start);
  let runs = 2;
  const rounds = [[0.6, 0.75, 0.9, 1.1, 1.3, 1.6], [0.85, 0.93, 1.07, 1.15], [0.96, 0.98, 1.02, 1.04]];
  const total = rounds.reduce((a, r) => a + r.length * keys.length * 3, 0);
  let tried = 0;
  for (const factors of rounds) {
    for (let pass = 0; pass < 3; pass++) {
      let improved = false;
      for (const key of keys) {
        for (const f of factors) {
          tried++;
          const [lo, hi] = limits.get(key)!;
          const v = Math.max(lo, Math.min(hi, snap(key, best[key] * f)));
          if (v === best[key]) continue;
          const cand = { ...best, [key]: v };
          const s = score(cand);
          runs++;
          if (s < bestScore - 1e-6) {
            best = cand;
            bestScore = s;
            improved = true;
          }
          if (runs % 4 === 0) {
            onProgress?.(Math.min(0.99, tried / total));
            await new Promise(r => setTimeout(r, 0));
            if (signal?.aborted) return null;
          }
        }
      }
      if (!improved) {
        tried += (2 - pass) * keys.length * factors.length;
        break;
      }
    }
  }
  onProgress?.(1);
  const after = fitError(program.code, events, best);
  runs++;
  if (!(after < before - FIT_GAIN)) return { robot, changes: [], before, after: before, points: events.length, runs };
  const changes = FIT_KEYS
    .map(key => ({ key, label: fieldOf(key).label, unit: fieldOf(key).unit, from: robot[key], to: best[key] }))
    .filter(c => c.from !== c.to && !(c.key === 'deceleration' && robot.deceleration === 0 && best.deceleration === best.acceleration));
  return { robot: best, changes, before, after, points: events.length, runs };
}
