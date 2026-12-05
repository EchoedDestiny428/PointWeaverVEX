import { describe, expect, it } from "vitest";
import type { AutonDefinition, PathDefinition } from "../src/editor/types";
import { DEFAULT_ROBOT } from "../src/robot/config";
import { TelemetryLogError, parseTelemetryCsv, parseRoute } from "../src/log/telemetryCsv";
import { robotRun } from "../src/log/robotRun";
import {
  alignMarks, compareRun, fitGhost, hashOf, markPlan, markedCode, robotMarkOrder, timeoutOf, autonSteps, type CompareInput,
} from "../src/log/compareGhost";
import { ghostProgram } from "../src/editor/ghost";
import { FAKE_REANCHOR, fakeTelemetryLog } from "../src/log/fakeTelemetryLog";

const robot = DEFAULT_ROBOT;
const path = (points: PathDefinition["points"]): PathDefinition => ({ points, params: null });

const paths: Record<string, PathDefinition> = {
  goal: path([
    { x: 60, y: 48, theta: 180 },
    { x: 24, y: 48, target: "goal-blue-2", theta: 90, action: "donut", params: { reverse: true } },
    { x: 40, y: 30 },
    { x: 60, y: 30, theta: 0, action: "turn" },
  ]),
  out: path([
    { x: 60, y: 30, theta: 0 },
    { x: 84, y: 30 },
    { x: 60, y: 30, params: { reverse: true } },
  ]),
};
const auton: AutonDefinition = { steps: [{ path: "goal" }, { path: "out" }, { path: "out" }] };
const input: CompareInput = { name: "test-auton", auton, paths, robot };

describe("the robot's telemetry CSV", () => {
  it("reads the metadata, the route (even late), the columns and nan, and skips a row cut short", () => {
    const log = parseTelemetryCsv([
      "# session_id,3", "# run,Skills", "time_ms,auton_ms,pose_x_in", "100,0,1.5", "# route,my auton #0123abcd",
      "110,10,nan", "120,20", "",
    ].join("\r\n"));
    expect(log.meta.run).toBe("Skills");
    expect(log.routes).toEqual(["my auton #0123abcd"]);
    expect(log.rows).toBe(2);
    expect([...log.data.pose_x_in]).toEqual([1.5, NaN]);
    expect(parseRoute(log.routes[0])).toEqual({ auton: "my auton", hash: "0123abcd" });
    expect(parseRoute("no hash")).toEqual({ auton: "no hash", hash: null });
    expect(() => parseTelemetryCsv("# just,notes\n")).toThrow(TelemetryLogError);
  });
});

describe("lining a log's marks up with the code and the ghost", () => {
  it("walks run() into each path function, so a path used twice logs its ids twice", () => {
    const code = markedCode(input);
    const order = robotMarkOrder(code);
    const outIds = order.filter(m => m.id >= 2000 && m.id < 3000).map(m => m.id);
    expect(outIds.length).toBeGreaterThan(0);
    expect(outIds.slice(0, outIds.length / 2)).toEqual(outIds.slice(outIds.length / 2));
    const { code: ghostCode, sources } = ghostProgram(autonSteps(auton, paths), robot);
    const { plan, problem } = markPlan(code, ghostCode, sources);
    expect(problem).toBeNull();
    expect(plan.length).toBe(order.length);
    expect(plan.every(p => p.source)).toBe(true);
    expect(timeoutOf("chassis.moveToPoint(1, 2, 750, {.forwards = false});")).toBe(750);
    expect(timeoutOf("chassis.donut(90, 500, {.forwards = false});")).toBe(500);
  });

  it("gives a mark the log never saw (overwritten within a row) the next one's time", () => {
    const plan = [1, 2, 3, 4].map(id => ({ id, code: "pros::delay(1);", call: "delay", ghostLine: id, source: undefined }));
    const { at, seen, matched } = alignMarks(plan, [{ id: 1, t: 0.5 }, { id: 3, t: 1.2 }]);
    expect(matched).toBe(2);
    expect([...seen]).toEqual([1, 0, 1, 0]);
    expect(at[1]).toBeCloseTo(1.2);
    expect(Number.isNaN(at[3])).toBe(true);
  });
});

describe("a robot run next to the ghost", () => {
  it("lines a run of the same robot up with the ghost move for move", () => {
    const run = robotRun(parseTelemetryCsv(fakeTelemetryLog(input, robot)));
    expect(run.route?.auton).toBe("test-auton");
    const cmp = compareRun(run, input);
    expect(cmp.hash.logged).toBe(cmp.hash.now);
    expect(cmp.hash.now).toBe(hashOf(markedCode(input)));
    expect(cmp.marks!.problem).toBeNull();
    expect(cmp.marks!.matched).toBeGreaterThan(cmp.marks!.total * 0.8);
    expect(cmp.moves.length).toBeGreaterThan(5);
    for (const m of cmp.moves) {
      expect(m.robot).not.toBeNull();
      expect(Math.abs(m.diff)).toBeLessThan(0.03);
      expect(m.endGap).toBeLessThan(0.5);
    }
    expect(cmp.steps.map(s => s.path)).toEqual(["goal", "out", "out"]);
    for (const s of cmp.steps) expect(Math.abs(s.robot - s.ghost)).toBeLessThan(0.03);
    expect(cmp.resets.length).toBe(1);
    expect(Math.abs(cmp.resets[0].behind)).toBeLessThan(0.03);
    for (const m of cmp.moves) expect(cmp.sync!(m.robot!.start + 0.01)).toBeCloseTo(m.ghost!.start + 0.01, 1);
  });

  it("shows a slower robot falling behind, and fits the ghost to it", async () => {
    const real = { ...robot, maxSpeed: 48, acceleration: 160 };
    const run = robotRun(parseTelemetryCsv(fakeTelemetryLog(input, real)));
    const cmp = compareRun(run, input);
    expect(cmp.robotTime).toBeGreaterThan(cmp.ghostTime + 0.2);
    const linear = cmp.moves.filter(m => m.call === "moveToPoint" && m.ghost!.end - m.ghost!.start > 0.3);
    expect(linear.length).toBeGreaterThan(2);
    for (const m of linear) expect(m.diff).toBeGreaterThan(0);
    expect(run.measured.topSpeed).toBeGreaterThan(40);
    expect(run.measured.topSpeed).toBeLessThanOrEqual(48.5);
    const fit = await fitGhost(cmp, robot, { measured: run.measured });
    expect(fit).not.toBeNull();
    expect(fit!.after).toBeLessThan(fit!.before / 2);
    expect(fit!.robot.maxSpeed).toBeGreaterThanOrEqual(Math.floor(run.measured.topSpeed * 0.98));
    expect(fit!.changes.some(c => c.key === "maxSpeed" || c.key === "acceleration")).toBe(true);
  });

  it("offers no change when the ghost already is the robot", async () => {
    const run = robotRun(parseTelemetryCsv(fakeTelemetryLog(input, robot)));
    const fit = await fitGhost(compareRun(run, input), robot, { measured: run.measured });
    expect(fit!.changes).toEqual([]);
    expect(fit!.after).toBe(fit!.before);
  });

  it("calls a cut move that ran out its timeout a timeout", () => {
    const slowGoal: Record<string, PathDefinition> = {
      g: path([{ x: 60, y: 48, theta: 180 }, { x: 24, y: 48, target: "goal-blue-2", params: { reverse: true, slowdown: 0.3, timeout: 900 } }]),
    };
    const one: CompareInput = { name: "slow", auton: { steps: [{ path: "g" }] }, paths: slowGoal, robot };
    const run = robotRun(parseTelemetryCsv(fakeTelemetryLog(one, { ...robot, maxSpeed: 20, acceleration: 60 })));
    const cmp = compareRun(run, one);
    const cut = cmp.moves.find(m => m.kind === "move")!;
    expect(cut.ghost!.status).toBe("cancelled");
    expect(cut.robot!.status).toBe("timeout");
    expect(cut.robot!.end - cut.robot!.start).toBeGreaterThan(0.89);
  });

  it("counts two resets in one row as two, and times a run without marks or resets to its last motion", () => {
    const rows = ["time_ms,auton_ms,in_motion,disabled,pose_resets,pose_reset_skips,pose_reset_dx_in,pose_reset_dy_in,pose_x_in,pose_y_in,pose_theta_deg"];
    for (let k = 0; k <= 50; k++) {
      rows.push([1000 + k * 10, k * 10, k < 30 ? 1 : 0, 0, k < 20 ? 2 : 4, 0, k < 20 ? 0 : 0.5, 0, 10 + Math.min(k, 30) * 0.2, 20, 0].join(","));
    }
    const run = robotRun(parseTelemetryCsv(rows.join("\n")));
    expect(run.resets.length).toBe(2);
    expect(run.resets[1].dx).toBeCloseTo(0.5);
    expect(run.lastMotion).toBeCloseTo(0.29);
  });

  it("lines a log without marks up by its goal resets", () => {
    const run = robotRun(parseTelemetryCsv(fakeTelemetryLog(input, { ...robot, maxSpeed: 50 }, { marks: false })));
    expect(run.marks).toEqual([]);
    expect(run.route).toBeNull();
    const cmp = compareRun(run, input);
    expect(cmp.marks).toBeNull();
    expect(cmp.moves).toEqual([]);
    expect(cmp.sync).toBeNull();
    expect(cmp.resets.length).toBe(1);
    expect(cmp.resets[0].behind).toBeGreaterThan(0);
    expect(cmp.events.length).toBe(1);
  });

  describe("goal resets and donut re-anchors", () => {
    const twice: CompareInput = {
      name: "twice",
      auton: { steps: [{ path: "goal" }, { path: "again" }] },
      paths: {
        ...paths,
        again: path([
          { x: 60, y: 30, theta: 0 },
          { x: 24, y: 48, target: "goal-blue-2", theta: 90, action: "donut", params: { reverse: true } },
          { x: 40, y: 30 },
        ]),
      },
      robot,
    };
    const kinds = (cmp: ReturnType<typeof compareRun>) => cmp.resets.map(r => r.kind);
    const labels = (cmp: ReturnType<typeof compareRun>) => cmp.resets.map(r => r.label);

    it("pairs each reset with the line that caused it, by the marks", () => {
      const run = robotRun(parseTelemetryCsv(fakeTelemetryLog(twice, robot, { reanchor: "reset" })));
      expect(run.resets.length).toBe(4);
      const cmp = compareRun(run, twice);
      expect(kinds(cmp)).toEqual(["goal", "donut", "goal", "donut"]);
      expect(labels(cmp)).toEqual(["goal p1", "goal p1 donut re-anchor", "again p1", "again p1 donut re-anchor"]);
      for (const r of cmp.resets) expect(Math.abs(r.behind)).toBeLessThan(0.03);
      expect(cmp.resets[1].robot!.dx).toBeCloseTo(FAKE_REANCHOR.dx);
      expect(cmp.resets[1].robot!.dy).toBeCloseTo(FAKE_REANCHOR.dy);
    });

    it("shows a skipped re-anchor as skipped, and pairs a log from before re-anchoring", () => {
      const skipped = compareRun(robotRun(parseTelemetryCsv(fakeTelemetryLog(twice, robot, { reanchor: "skip" }))), twice);
      expect(kinds(skipped)).toEqual(["goal", "donut", "goal", "donut"]);
      expect(skipped.resets.map(r => r.robot!.skipped)).toEqual([false, true, false, true]);
      const before = compareRun(robotRun(parseTelemetryCsv(fakeTelemetryLog(twice, robot))), twice);
      expect(kinds(before)).toEqual(["goal", "goal"]);
      expect(labels(before)).toEqual(["goal p1", "again p1"]);
      for (const r of before.resets) expect(Math.abs(r.behind)).toBeLessThan(0.03);
    });

    it("pairs them by time without marks, re-anchors or not", () => {
      const slower = { ...robot, maxSpeed: 50 };
      const run = robotRun(parseTelemetryCsv(fakeTelemetryLog(twice, slower, { marks: false, reanchor: "reset" })));
      const cmp = compareRun(run, twice);
      expect(cmp.marks).toBeNull();
      expect(labels(cmp)).toEqual(["goal p1", "goal p1 donut re-anchor", "again p1", "again p1 donut re-anchor"]);
      const byMarks = compareRun(robotRun(parseTelemetryCsv(fakeTelemetryLog(twice, slower, { reanchor: "reset" }))), twice);
      expect(labels(byMarks)).toEqual(labels(cmp));
      cmp.resets.forEach((r, k) => expect(r.behind).toBeCloseTo(byMarks.resets[k].behind!, 2));
      expect(cmp.events.length).toBe(2);
      const before = compareRun(robotRun(parseTelemetryCsv(fakeTelemetryLog(twice, slower, { marks: false }))), twice);
      expect(labels(before)).toEqual(["goal p1", "again p1"]);
      expect(before.events.length).toBe(2);
    });
  });

  it("finds where the robot stalled: in a move, pushing, getting nowhere", () => {
    const rows = ["time_ms,auton_ms,in_motion,disabled,pose_resets,pose_reset_skips,pose_x_in,pose_y_in,pose_theta_deg,port_19_current_mA,port_20_current_mA,imu_gyro_z_dps,imu_accel_x_g,imu_accel_y_g"];
    for (let k = 0; k <= 100; k++) {
      const t = k * 10;
      const x = 10 + Math.min(k, 40) * 0.3 + (k > 40 && k <= 70 ? 0.05 * Math.sin(k) : 0);
      const pushing = k > 40 && k <= 70;
      rows.push([5000 + t, t, k <= 70 ? 1 : 0, 0, 2, 0, x.toFixed(3), 20, 0, pushing ? 1500 : 300, pushing ? 1400 : 300, 5, k === 41 ? 0.2 : 0, k === 41 ? 1.1 : 0].join(","));
    }
    const run = robotRun(parseTelemetryCsv(rows.join("\n")));
    expect(run.events.length).toBe(1);
    const e = run.events[0];
    expect(e.t).toBeGreaterThan(0.39);
    expect(e.until).toBeGreaterThan(0.65);
    expect(e.at.x).toBeCloseTo(22, 0);
    expect(e.jolt).toBeGreaterThan(1);
    expect(e.current).toBeGreaterThan(1300);
  });
});
