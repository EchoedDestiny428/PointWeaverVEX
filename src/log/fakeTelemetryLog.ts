import { fromSimFrame, ghostProgram, simulateCode } from '../editor/ghost';
import type { RobotConfig } from '../robot/config';
import { autonSteps, callOf, markPlan, markedCode, type CompareInput } from './compareGhost';

export const FAKE_REANCHOR = { dx: 0.2, dy: -0.1 };

/** A made-up telemetry CSV for tests: the generated code driven by the ghost, logged like the robot does. */
export function fakeTelemetryLog(
  input: CompareInput, real: RobotConfig, opts: { marks?: boolean; startMs?: number; reanchor?: 'reset' | 'skip' } = {},
): string {
  const marks = opts.marks ?? true;
  const startMs = opts.startMs ?? 2000;
  const program = ghostProgram(autonSteps(input.auton, input.paths), input.robot);
  const sim = simulateCode(program.code, real, 120);
  if (!sim) throw new Error('no run() to simulate');
  const code = markedCode(input);
  const { plan } = markPlan(code, program.code, program.sources);

  const byLine = new Map<number, (typeof sim.timeline)[number]>();
  for (const e of sim.timeline) if (!byLine.has(e.line)) byLine.set(e.line, e);
  const markTimes = plan
    .map(p => {
      const e = byLine.get(p.ghostLine);
      if (!e) return null;
      const t = e.kind === 'motion' ? e.start + sim.dt : e.end;
      return { id: p.id, ms: Math.round(startMs + t * 1000) };
    })
    .filter((m): m is { id: number; ms: number } => m != null)
    .sort((a, b) => a.ms - b.ms);

  const resetTimes: { t: number; skipped: boolean; line: number; donut?: boolean }[] = sim.timeline
    .filter(e => /^chassis\.setPose(FromGoal)?\(/.test(e.text.trim()) && e.kind !== 'wait' && e.start > 0)
    .map(e => ({ t: e.end, skipped: e.kind !== 'pose', line: e.line }));
  if (opts.reanchor) {
    for (const e of sim.timeline) {
      if (e.kind === 'motion' && callOf(e.text) === 'donut' && e.status !== 'unfinished') {
        resetTimes.push({ t: e.end, skipped: opts.reanchor === 'skip', line: e.line, donut: true });
      }
    }
    resetTimes.sort((a, b) => a.t - b.t);
  }
  const motions = sim.timeline.filter(e => e.kind === 'motion');

  const columns = ['time_ms', 'auton_ms', 'pw_mark', 'pw_mark_ms', 'in_motion', 'disabled', 'battery_pct', 'pose_resets',
    'pose_reset_dx_in', 'pose_reset_dy_in', 'pose_reset_skips', 'dropped_rows', 'pose_x_in', 'pose_y_in', 'pose_theta_deg',
    'imu_gyro_z_dps'];
  const lines = ['# session_id,1', '# run,Skills', '# mode,autonomous', `# run_start_ms,${startMs}`, '# period_ms,10'];
  if (marks) lines.push(`# route,${/telemetry::route\("(.*)"\)/.exec(code)?.[1] ?? input.name}`);
  lines.push(columns.join(','));

  let m = -1;
  let resets = 2;
  let skips = 0;
  let r = 0;
  let dx = 0;
  let dy = 0;
  let prevTheta = NaN;
  for (let k = 0; k < sim.frameCount; k++) {
    const t = k * sim.dt;
    const ms = Math.round(startMs + t * 1000);
    while (m + 1 < markTimes.length && markTimes[m + 1].ms <= ms) m++;
    while (r < resetTimes.length && resetTimes[r].t <= t + 1e-9) {
      const rt = resetTimes[r++];
      if (rt.skipped) {
        skips++;
        continue;
      }
      resets++;
      if (rt.donut) {
        ({ dx, dy } = FAKE_REANCHOR);
        continue;
      }
      const pr = sim.poseResets.find(p => p.line === rt.line);
      const a = pr ? fromSimFrame(pr.from) : null;
      const b = pr ? fromSimFrame(pr.to) : null;
      dx = a && b ? b.x - a.x : 0;
      dy = a && b ? b.y - a.y : 0;
    }
    const p = fromSimFrame({ x: sim.x[k], y: sim.y[k], theta: sim.theta[k] });
    const moving = motions.some(e => e.start <= t + 1e-9 && t < e.end - 1e-9) ? 1 : 0;
    const gz = Number.isFinite(prevTheta) ? (p.theta - prevTheta) / sim.dt : 0;
    prevTheta = p.theta;
    const mark = marks && m >= 0 ? markTimes[m] : null;
    lines.push([
      ms, Math.round(t * 1000), mark ? mark.id : -1, mark ? mark.ms : -1, moving, 0, 95, resets,
      dx.toFixed(3), dy.toFixed(3), skips, 0, p.x.toFixed(4), p.y.toFixed(4), p.theta.toFixed(4), gz.toFixed(2),
    ].join(','));
  }
  return lines.join('\n') + '\n';
}
