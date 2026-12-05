import type { Ghost, GhostPose } from '../editor/ghost';
import type { Pose } from '../editor/codegen';
import { column, hasColumn, parseRoute, type TelemetryLog } from './telemetryCsv';

/** A pose reset the robot logged during a run. */

export interface RobotReset {
  t: number;
  at: Pose;
  dx: number;
  dy: number;
  skipped: boolean;
}

/** A stall: in a motion, pushing (drive current up), but not moving or turning: it ran into something. */
export interface RobotEvent {
  kind: 'stall';
  t: number;
  until: number;
  at: Pose;
  current: number;
  jolt: number;
}

export interface LoggedMark {
  id: number;
  t: number;
}

export interface RobotRun {
  name: string | null;
  route: { auton: string; hash: string | null } | null;
  track: Ghost;
  moving: Uint8Array;
  resets: RobotReset[];
  events: RobotEvent[];
  marks: LoggedMark[];
  period: number;
  droppedRows: number;
  measured: {
    topSpeed: number;
    turnRate: number;
    batteryStart: number;
    batteryEnd: number;
  };
  lastMotion: number;
}

export class RobotRunError extends Error {}

const DRIVE_SIDES = [[17, 18], [19, 20]];
const STALL_MOVE = 0.4;
const STALL_TURN = 60;
const STALL_TIME = 0.15;
const STALL_CURRENT = 1000;
const JOLT_BEFORE = 0.3;
const JUMP_IN = 0.25;

/**
 * How high a value really got in motions: the peak of each stretch of rows in a motion, and the third highest of
 * those peaks (the highest when there are fewer), so one glitch doesn't count.
 */
function motionPeak(values: ArrayLike<number>, moving: ArrayLike<number>): number {
  const peaks: number[] = [];
  let peak = -Infinity;
  for (let k = 0; k <= values.length; k++) {
    if (k < values.length && moving[k]) {
      if (Number.isFinite(values[k])) peak = Math.max(peak, values[k]);
      continue;
    }
    if (peak > -Infinity) peaks.push(peak);
    peak = -Infinity;
  }
  peaks.sort((a, b) => b - a);
  return peaks.length ? peaks[Math.min(2, peaks.length - 1)] : NaN;
}

/**
 * The autonomous run in a log. Rows before autonomous started are left out, and so is anything after the robot was
 * disabled (the end of the period).
 */
export function robotRun(log: TelemetryLog): RobotRun {
  if (!hasColumn(log, 'pose_x_in') || !hasColumn(log, 'pose_y_in')) {
    throw new RobotRunError('no pose columns (pose_x_in, pose_y_in): is this an older log?');
  }
  const timeMs = column(log, 'time_ms');
  const autonMs = column(log, 'auton_ms');
  const disabled = column(log, 'disabled');
  const X = column(log, 'pose_x_in');
  const Y = column(log, 'pose_y_in');
  const H = column(log, 'pose_theta_deg');
  const resets = column(log, 'pose_resets');
  const skips = column(log, 'pose_reset_skips');
  const DX = column(log, 'pose_reset_dx_in');
  const DY = column(log, 'pose_reset_dy_in');
  const inMotion = column(log, 'in_motion');
  const markId = column(log, 'pw_mark');
  const markMs = column(log, 'pw_mark_ms');
  const gz = column(log, 'imu_gyro_z_dps');
  const ax = column(log, 'imu_accel_x_g');
  const ay = column(log, 'imu_accel_y_g');
  const battery = column(log, 'battery_pct');
  const dropped = column(log, 'dropped_rows');
  const sides = DRIVE_SIDES
    .map(side => side.filter(p => hasColumn(log, `port_${p}_current_mA`)).map(p => column(log, `port_${p}_current_mA`)))
    .filter(side => side.length);

  const hasAuton = hasColumn(log, 'auton_ms');
  let first = -1;
  for (let i = 0; i < log.rows; i++) {
    if (Number.isFinite(X[i]) && Number.isFinite(Y[i]) && (!hasAuton || autonMs[i] >= 0)) {
      first = i;
      break;
    }
  }
  if (first < 0) throw new RobotRunError('no rows from an autonomous run');
  const startMs = hasAuton ? timeMs[first] - autonMs[first] : timeMs[first];
  let last = first;
  for (let i = first; i < log.rows; i++) {
    if (disabled[i] === 1) break;
    if (Number.isFinite(X[i]) && Number.isFinite(Y[i])) last = i;
  }
  const rows: number[] = [];
  for (let i = first; i <= last; i++) if (Number.isFinite(X[i]) && Number.isFinite(Y[i]) && Number.isFinite(timeMs[i])) rows.push(i);
  const t = (i: number) => (timeMs[i] - startMs) / 1000;
  const pose = (i: number): Pose => ({ x: X[i], y: Y[i], theta: Number.isFinite(H[i]) ? H[i] : 0 });

  const n = rows.length;
  const speed = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const a = rows[Math.max(0, k - 3)];
    const b = rows[Math.min(n - 1, k + 3)];
    const dt = (timeMs[b] - timeMs[a]) / 1000;
    const sameReset = resets[a] === resets[b] || (Number.isNaN(resets[a]) && Number.isNaN(resets[b]));
    speed[k] = dt > 0 && sameReset ? Math.hypot(X[b] - X[a], Y[b] - Y[a]) / dt : NaN;
  }

  const poses: GhostPose[] = [];
  const jumps: number[] = [];
  const outResets: RobotReset[] = [];
  const marks: LoggedMark[] = [];
  let lastMark = '';
  for (let k = 0; k < n; k++) {
    const i = rows[k];
    const prev = k > 0 ? rows[k - 1] : -1;
    if (prev >= 0 && Number.isFinite(resets[i]) && Number.isFinite(resets[prev]) && resets[i] > resets[prev]) {
      const dx = Number.isFinite(DX[i]) ? DX[i] : X[i] - X[prev];
      const dy = Number.isFinite(DY[i]) ? DY[i] : Y[i] - Y[prev];
      for (let c = resets[prev] + 1; c < resets[i]; c++) outResets.push({ t: t(i), at: pose(i), dx: NaN, dy: NaN, skipped: false });
      outResets.push({ t: t(i), at: pose(i), dx, dy, skipped: false });
      if (Math.hypot(X[i] - X[prev], Y[i] - Y[prev]) > JUMP_IN) jumps.push(poses.length);
    }
    if (prev >= 0 && skips[i] > skips[prev]) {
      for (let c = skips[prev]; c < skips[i]; c++) outResets.push({ t: t(i), at: pose(i), dx: 0, dy: 0, skipped: true });
    }
    poses.push({ ...pose(i), t: t(i), speed: Number.isFinite(speed[k]) ? speed[k] : 0 });
    if (markId[i] >= 0 && markMs[i] >= 0) {
      const key = `${markId[i]}@${markMs[i]}`;
      if (key !== lastMark) marks.push({ id: markId[i], t: (markMs[i] - startMs) / 1000 });
      lastMark = key;
    }
  }

  const events: RobotEvent[] = [];
  const pushing = (i: number) => {
    let most = 0;
    for (const side of sides) {
      let s = 0;
      for (const c of side) s += Math.abs(c[i]) || 0;
      most = Math.max(most, s / side.length);
    }
    return most;
  };
  const add = (from: number, to: number) => {
    const a = rows[from];
    const b = rows[to];
    let sum = 0;
    let jolt = NaN;
    for (let j = from; j <= to; j++) sum += pushing(rows[j]);
    for (let j = 0; j < n; j++) {
      const tj = t(rows[j]);
      if (tj < t(a) - JOLT_BEFORE || tj > t(b)) continue;
      const g = Math.hypot(ax[rows[j]], ay[rows[j]]);
      if (Number.isFinite(g)) jolt = Number.isFinite(jolt) ? Math.max(jolt, g) : g;
    }
    events.push({ kind: 'stall', t: t(a), until: t(b), at: pose(a), current: sum / (to - from + 1), jolt });
  };
  const pushingRow = rows.map(i => inMotion[i] === 1 && pushing(i) >= STALL_CURRENT && !(Math.abs(gz[i]) > STALL_TURN));
  for (let k = 0; k < n && sides.length;) {
    if (!pushingRow[k]) {
      k++;
      continue;
    }
    let e = k;
    while (e + 1 < n && pushingRow[e + 1]) e++;
    let from = -1;
    let to = -1;
    for (let a = k; a <= e; a++) {
      let b = a;
      while (b < e && t(rows[b]) - t(rows[a]) < STALL_TIME - 1e-9) b++;
      if (t(rows[b]) - t(rows[a]) < STALL_TIME - 1e-9) break;
      const moved = Math.hypot(X[rows[b]] - X[rows[a]], Y[rows[b]] - Y[rows[a]]);
      if (moved <= STALL_MOVE) {
        if (from < 0) from = a;
        to = Math.max(to, b);
      } else if (from >= 0 && a > to) {
        add(from, to);
        from = -1;
      }
    }
    if (from >= 0) add(from, to);
    k = e + 1;
  }

  const route = parseRoute(log.routes.at(-1) ?? log.meta.route);
  const moving = Uint8Array.from(rows, i => (inMotion[i] === 1 ? 1 : 0));
  let lastMotion = 0;
  for (let k = n - 1; k >= 0; k--) {
    if (moving[k]) {
      lastMotion = t(rows[k]);
      break;
    }
  }
  const droppedAt = (i: number) => (Number.isFinite(dropped[i]) ? dropped[i] : 0);
  return {
    name: log.meta.run ?? null,
    route,
    track: { poses, jumps, duration: poses.at(-1)?.t ?? 0, timeouts: [] },
    moving,
    resets: outResets,
    events,
    marks,
    period: Number(log.meta.period_ms) / 1000 || (n > 1 ? (timeMs[rows[n - 1]] - timeMs[rows[0]]) / 1000 / (n - 1) : 0.01),
    droppedRows: Math.max(0, droppedAt(rows[n - 1]) - droppedAt(rows[0])),
    measured: {
      topSpeed: motionPeak(speed, moving),
      turnRate: motionPeak(Float64Array.from(rows, i => Math.abs(gz[i])), moving),
      batteryStart: battery[rows[0]],
      batteryEnd: battery[rows[n - 1]],
    },
    lastMotion,
  };
}
