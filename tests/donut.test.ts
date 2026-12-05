import { describe, expect, it } from "vitest";
import { pathCode, type CodeOptions, type EarlyExits } from "../src/editor/codegen";
import { resolveParams, rotate180 } from "../src/editor/pathOps";
import { ghostProgram, simulateCode, simulateSteps } from "../src/editor/ghost";
import type { PathDefinition } from "../src/editor/types";
import { autonSteps, compareRun, markPlan, markedCode, type CompareInput } from "../src/log/compareGhost";
import { robotRun } from "../src/log/robotRun";
import { parseTelemetryCsv } from "../src/log/telemetryCsv";
import { fakeTelemetryLog } from "../src/log/fakeTelemetryLog";
import { DEFAULT_ROBOT } from "../src/robot/config";
import { Donut, TurnToHeading, type DonutParams } from "../src/sim/motions/turn";

const robot = DEFAULT_ROBOT;
const exits: EarlyExits = { move: 1, goal: 8, turn: 1, donut: 6, settle: 150 };
const opts: CodeOptions = { clawOffset: 6.3, goalOffset: 7.5, exits };
const path = (points: PathDefinition["points"]): PathDefinition => ({ points, params: null });

/** From (60, 48) backwards into blue goal 2, then a donut to face (48, 48). */
const donutAt = (params: NonNullable<PathDefinition["points"][number]["params"]> = {}, action: "donut" | "turn" = "donut") =>
  path([
    { x: 60, y: 48, theta: 180 },
    { x: 24, y: 48, target: "goal-blue-2", theta: 0, action, params: { reverse: true, ...params } },
    { x: 40, y: 48 },
  ]);

const RESET = "chassis.setPoseFromGoal(24, 48, {.distance = 7.5});";
const RESEAT = "chassis.setPoseFromGoal(24, 48, {.distance = 7.5, .maxCorrection = 3, .pushPower = 0}); // again, before the donut";

describe("donut minInner", () => {
  it("writes .minInner after .earlyExitRange only when a point sets it", () => {
    expect(pathCode("p", donutAt({ donutMinInner: 20 }), opts)).toContain("chassis.donut(0, 1000, {.forwards = false, .earlyExitRange = 6, .minInner = 20});");
    for (const params of [{}, { donutMinInner: 0 }]) {
      const code = pathCode("p", donutAt(params), opts);
      expect(code).toContain("chassis.donut(0, 1000, {.forwards = false, .earlyExitRange = 6});");
      expect(code).not.toContain("minInner");
    }
  });

  it("keeps it in range and leaves turns alone", () => {
    expect(pathCode("p", donutAt({ donutMinInner: 300 }), opts)).toContain(".minInner = 127}");
    expect(pathCode("p", donutAt({ donutMinInner: 20.4 }), opts)).toContain(".minInner = 20}");
    expect(pathCode("p", donutAt({ donutMinInner: 20 }, "turn"), opts)).not.toContain("minInner");
  });
});

describe("re-seat before the turn or donut", () => {
  it("resets from the goal again, with no push, right before the donut", () => {
    const code = pathCode("p", donutAt({ reseat: true }), opts);
    expect(code).toContain(`${RESET}\n    ${RESEAT}\n    chassis.donut(0,`);
    expect(pathCode("p", donutAt({ reseat: true }, "turn"), opts)).toContain(
      "chassis.setPoseFromGoal(24, 48, {.distance = 7.5, .maxCorrection = 3, .pushPower = 0}); // again, before the turn\n    chassis.turnToHeading(",
    );
  });

  it("is only written at a goal with a reset, and a turn or donut to come", () => {
    expect(pathCode("p", donutAt({}), opts)).not.toContain(".pushPower = 0");
    expect(pathCode("p", donutAt({ reseat: true, goalReset: false }), opts)).not.toContain(".pushPower = 0");
    const noTurn = path([{ x: 60, y: 48, theta: 180 }, { x: 24, y: 48, target: "goal-blue-2", params: { reverse: true, reseat: true } }]);
    expect(pathCode("p", noTurn, opts)).not.toContain(".pushPower = 0");
    const notGoal = path([{ x: 60, y: 48, theta: 180 }, { x: 40, y: 48, theta: 90, action: "turn", params: { reseat: true } }]);
    expect(pathCode("p", notGoal, opts)).not.toContain("setPoseFromGoal");
  });

  it("comes after the elevator's work on the goal, with Mechanism code on", () => {
    const def = donutAt({ reseat: true });
    def.points[1].mech = { kind: "score", level: 3 };
    const code = pathCode("p", def, { ...opts, mech: true });
    expect(code).toContain(`${RESET}\n    macros::swing_arm();\n    macros::drop();\n    macros::home_async();\n    ${RESEAT}\n    chassis.donut(`);
  });

  it("is instant in the ghost, marked, and paired with its own log line", () => {
    const paths = { a: donutAt({ reseat: true, donutMinInner: 20 }) };
    const input: CompareInput = { name: "reseat", auton: { steps: [{ path: "a" }] }, paths, robot };
    const steps = autonSteps(input.auton, paths);
    expect(simulateSteps(steps, robot, 15).duration).toBeGreaterThan(0);
    const sim = simulateCode(ghostProgram(steps, robot).code, robot)!;
    const goalResets = sim.timeline.filter(e => e.text.includes("setPoseFromGoal"));
    expect(goalResets.length).toBeGreaterThanOrEqual(2);
    const reseat = sim.timeline.find(e => e.text.includes(".pushPower = 0") && e.kind !== "wait");
    expect(reseat).toBeDefined();
    expect(sim.timeline.some(e => e.kind === "wait" && e.text.includes(".pushPower = 0"))).toBe(false);
    expect(sim.diagnostics).toEqual([]);
    const program = ghostProgram(steps, robot);
    expect(markPlan(markedCode(input), program.code, program.sources).problem).toBeNull();
    const cmp = compareRun(robotRun(parseTelemetryCsv(fakeTelemetryLog(input, robot, { reanchor: "reset" }))), input);
    expect(cmp.marks!.problem).toBeNull();
    const paired = cmp.resets.filter(r => r.robot && r.ghost);
    expect(paired.map(r => r.kind)).toEqual(["goal", "goal", "donut"]);
    expect(paired[1].label).toContain("re-seat");
    expect(paired[0].label).not.toContain("re-seat");
    for (const r of paired) expect(Math.abs(r.behind ?? 0)).toBeLessThan(0.05);
  });
});

describe("a point's own donut exit", () => {
  it("replaces the robot's Donut exit for that donut only", () => {
    expect(pathCode("p", donutAt({ donutExit: 3, donutMinInner: 35 }), opts)).toContain("chassis.donut(0, 1000, {.forwards = false, .earlyExitRange = 3, .minInner = 35});");
    expect(pathCode("p", donutAt({ donutMinInner: 35 }), opts)).toContain("{.forwards = false, .earlyExitRange = 6, .minInner = 35});");
    expect(pathCode("p", donutAt({ donutExit: 0 }), opts)).toContain("chassis.donut(0, 1000, {.forwards = false});");
  });

  it("doesn't touch turns", () => {
    expect(pathCode("p", donutAt({ donutExit: 3 }, "turn"), opts)).toContain(".earlyExitRange = 1});");
  });
});

describe("holding into the goal until the donut", () => {
  it("writes .holdPower on the reset (and the re-seat) only when a point sets it", () => {
    const code = pathCode("p", donutAt({ goalHold: 40, reseat: true }), opts);
    expect(code).toContain("chassis.setPoseFromGoal(24, 48, {.distance = 7.5, .holdPower = 40});\n");
    expect(code).toContain("chassis.setPoseFromGoal(24, 48, {.distance = 7.5, .maxCorrection = 3, .pushPower = 0, .holdPower = 40}); // again, before the donut");
    for (const params of [{}, { goalHold: 0 }]) expect(pathCode("p", donutAt(params), opts)).not.toContain("holdPower");
  });

  it("keeps it in range, as an int, and adds no lines (the marks don't move)", () => {
    expect(pathCode("p", donutAt({ goalHold: 300 }), opts)).toContain(".holdPower = 127}");
    expect(pathCode("p", donutAt({ goalHold: 39.6 }), opts)).toContain(".holdPower = 40}");
    const lines = (params: object) => pathCode("p", donutAt(params), opts).split("\n").length;
    expect(lines({ goalHold: 40 })).toBe(lines({}));
  });

  it("is still a plain reset in the ghost (the robot is against the goal)", () => {
    const paths = { a: donutAt({ goalHold: 40 }) };
    const steps = autonSteps({ steps: [{ path: "a" }] }, paths);
    const sim = simulateCode(ghostProgram(steps, robot).code, robot)!;
    expect(sim.diagnostics).toEqual([]);
    const plain = simulateCode(ghostProgram(autonSteps({ steps: [{ path: "a" }] }, { a: donutAt({}) }), robot).code, robot)!;
    expect(sim.duration).toBeCloseTo(plain.duration, 5);
  });
});

describe("the donut stall rescue", () => {
  it("writes .stallInner right after .minInner, only when a point sets it", () => {
    expect(pathCode("p", donutAt({ donutMinInner: 25, donutStallInner: 100 }), opts)).toContain("{.forwards = false, .earlyExitRange = 6, .minInner = 25, .stallInner = 100});");
    expect(pathCode("p", donutAt({ donutStallInner: 100 }), opts)).toContain("{.forwards = false, .earlyExitRange = 6, .stallInner = 100});");
    for (const params of [{}, { donutStallInner: 0 }]) expect(pathCode("p", donutAt(params), opts)).not.toContain("stallInner");
    expect(pathCode("p", donutAt({ donutStallInner: 99.6 }), opts)).toContain(".stallInner = 100}");
  });
});

describe("the donut's own PID", () => {
  it("writes .kP and .kD right after .stallInner, and leaves .minInner out", () => {
    const own = { donutKP: 40, donutKD: 200, donutStallInner: 100, donutMinInner: 25 };
    expect(pathCode("p", donutAt(own), opts)).toContain("chassis.donut(0, 1000, {.forwards = false, .earlyExitRange = 6, .stallInner = 100, .kP = 40, .kD = 200});");
    expect(pathCode("p", donutAt({ ...own, donutExit: 2 }), opts)).toContain("{.forwards = false, .earlyExitRange = 2, .stallInner = 100, .kP = 40, .kD = 200});");
    expect(pathCode("p", donutAt({ donutKP: 5.5, donutKD: 40 }), opts)).toContain("{.forwards = false, .earlyExitRange = 6, .kP = 5.5, .kD = 40});");
    expect(pathCode("p", donutAt({ donutKP: 40 }), opts)).toContain("{.forwards = false, .earlyExitRange = 6, .kP = 40});");
  });

  it("unset or 0: the donut is as before (minInner and all)", () => {
    const before = pathCode("p", donutAt({ donutMinInner: 25, donutStallInner: 100 }), opts);
    expect(before).toContain("{.forwards = false, .earlyExitRange = 6, .minInner = 25, .stallInner = 100});");
    for (const params of [{ donutKP: null }, { donutKP: 0 }, { donutKP: 0, donutKD: 200 }, { donutKD: 200 }, { donutKP: 0.004, donutKD: 200 }]) {
      expect(pathCode("p", donutAt({ donutMinInner: 25, donutStallInner: 100, ...params }), opts)).toBe(before);
    }
    expect(pathCode("p", donutAt({ donutKD: 200 }), opts)).not.toMatch(/\.k[PD] =/);
    expect(pathCode("p", donutAt({ donutKP: 40, donutKD: 0.001 }), opts)).toContain("{.forwards = false, .earlyExitRange = 6, .kP = 40});");
  });

  it("is the kP the code writes in the Inspector too (it greys out Min inner and turns on kD on that)", () => {
    expect(resolveParams(null, { donutKP: 0.004, donutKD: 0.001 })).toMatchObject({ donutKP: 0, donutKD: 0 });
    expect(resolveParams(null, { donutKP: 5.5, donutKD: 40 })).toMatchObject({ donutKP: 5.5, donutKD: 40 });
    expect(resolveParams({ donutKP: 40 }, null).donutKP).toBe(40);
  });

  it("never goes on a turn", () => {
    expect(pathCode("p", donutAt({ donutKP: 40, donutKD: 200, donutMinInner: 25 }, "turn"), opts)).not.toMatch(/\.k[PD] =/);
    expect(pathCode("p", donutAt({ donutKP: 40, donutKD: 240, donutExitHold: 80 }, "turn"), opts)).not.toContain(".exitHold");
  });

  it("writes .exitHold right after .kD, as whole ms, only with a kP", () => {
    const e = { donutKP: 40, donutKD: 240, donutExit: 2, donutStallInner: 100 };
    expect(pathCode("p", donutAt({ ...e, donutExitHold: 80 }), opts)).toContain("{.forwards = false, .earlyExitRange = 2, .stallInner = 100, .kP = 40, .kD = 240, .exitHold = 80});");
    expect(pathCode("p", donutAt({ ...e, donutExitHold: 79.6 }), opts)).toContain(".kD = 240, .exitHold = 80});");
    const without = pathCode("p", donutAt(e), opts);
    expect(pathCode("p", donutAt({ ...e, donutExitHold: 0 }), opts)).toBe(without);
    expect(pathCode("p", donutAt({ donutExitHold: 80 }), opts)).toBe(pathCode("p", donutAt({}), opts));
  });

  it("applies to every donut of a path that sets it", () => {
    const def = { ...donutAt({ donutStallInner: 100 }), params: { donutKP: 40, donutKD: 200 } };
    expect(pathCode("p", def, opts)).toContain("{.forwards = false, .earlyExitRange = 6, .stallInner = 100, .kP = 40, .kD = 200});");
    def.points[1].params = { ...def.points[1].params, donutKP: 0 };
    expect(pathCode("p", def, opts)).not.toMatch(/\.k[PD] =/);
  });
});

describe("the ghost's donut PID", () => {
  const tuned = { ...robot, turnAcceleration: 800, donutRate: 100 };
  const DT = 0.01;

  /** A 90 deg donut from a standstill, stepped as the simulator does: when it ends, how, how fast and where. */
  const donut = (p: Partial<DonutParams>, heading = 90) => {
    const motion = new Donut(heading, 2000, { direction: "auto", forwards: false, fastSpeed: 127, slowSpeed: 25, earlyExitRange: 0, ...p });
    const state = { pose: { x: 0, y: 0, theta: 0 }, v: 0, w: 0 };
    for (let k = 1; ; k++) {
      const status = motion.step(state, DT, tuned);
      if (status === "done" || k * DT * 1000 >= motion.timeoutMs - 1e-6) {
        return { t: k * DT, status: status === "done" ? "done" : "timeout", w: state.w, theta: state.pose.theta, x: state.pose.x, y: state.pose.y };
      }
    }
  };
  const plain = donut({ earlyExitRange: 6 });

  it("keeps the plain donut as it was", () => {
    expect(plain.status).toBe("done");
    expect(plain.t).toBeCloseTo(1.03, 9);
    expect(plain.theta).toBeCloseTo(84.3, 1);
    expect(plain.w).toBeGreaterThan(70);
    const settled = donut({});
    expect(settled.status).toBe("done");
    expect(settled.t).toBeCloseTo(1.15, 9);
    expect(settled.theta).toBeCloseTo(89.97, 1);
    expect(settled.w).toBeCloseTo(13.33, 1);
    expect(donut({ earlyExitRange: 6, kP: 0, kD: 200 })).toEqual(plain);
    expect(donut({ kP: 0, kD: 200 })).toEqual(settled);
  });

  it("keeps the plain turn as it was (the rate update the donut PID overrides)", () => {
    const motion = new TurnToHeading(90, 2000, { direction: "auto", maxSpeed: 127, minSpeed: 0, earlyExitRange: 0 });
    const state = { pose: { x: 0, y: 0, theta: 0 }, v: 0, w: 0 };
    let k = 1;
    while (motion.step(state, DT, tuned) !== "done" && k < 200) k++;
    expect(k * DT).toBeCloseTo(0.72, 9);
    expect(state.pose.theta).toBeCloseTo(90.007, 2);
    expect(state.w).toBeCloseTo(10.4, 1);
  });

  it("reaches exit 2 on 40 / 240 still turning, a few hundredths after exit 6, as on the bench (run 115)", () => {
    for (const { slowSpeed, t, w } of [{ slowSpeed: 25, t: 1.08, w: 68.4 }, { slowSpeed: 35, t: 1.02, w: 72.36 }]) {
      const base = donut({ earlyExitRange: 6, slowSpeed });
      const pd = donut({ earlyExitRange: 2, kP: 40, kD: 240, slowSpeed });
      expect(pd.status).toBe("done");
      expect(pd.t - base.t).toBeGreaterThanOrEqual(0.02 - 1e-9);
      expect(pd.t - base.t).toBeLessThanOrEqual(0.08 + 1e-9);
      expect(Math.abs(pd.w)).toBeGreaterThan(50);
      expect(90 - pd.theta).toBeLessThanOrEqual(2);
      expect(pd.t).toBeCloseTo(t, 9);
      expect(pd.w).toBeCloseTo(w, 1);
      const w200 = donut({ earlyExitRange: 2, kP: 40, kD: 200, slowSpeed }).w;
      const w0 = donut({ earlyExitRange: 2, kP: 40, kD: 0, slowSpeed }).w;
      expect(pd.w).toBeLessThan(w200);
      expect(w200).toBeLessThan(w0);
    }
  });

  it("holds past the exit until it turns under 20 deg/s, at most exitHold ms", () => {
    const e = { earlyExitRange: 2, kP: 40, kD: 240 };
    for (const slowSpeed of [25, 35]) {
      const at = donut({ ...e, slowSpeed });
      const held = donut({ ...e, slowSpeed, exitHold: 80 });
      expect(held.status).toBe("done");
      expect(held.t - at.t).toBeGreaterThanOrEqual(0.01 - 1e-9);
      expect(held.t - at.t).toBeLessThanOrEqual(0.08 + 1e-9);
      expect(Math.abs(held.w)).toBeLessThan(20);
      expect(Math.abs(at.w)).toBeGreaterThan(50);
      expect(Math.abs(90 - held.theta)).toBeLessThanOrEqual(2);
      const short = donut({ ...e, slowSpeed, exitHold: 10 });
      expect(short.t - at.t).toBeCloseTo(0.01, 9);
      expect(Math.abs(short.w)).toBeGreaterThanOrEqual(20);
    }
    expect(donut({ earlyExitRange: 6, exitHold: 80 })).toEqual(plain);
  });

  it("parks short on the chassis's 5.5 / 40 with no exit, as the robot did (runs 37, 39)", () => {
    const parked = donut({ kP: 5.5, kD: 40 });
    expect(parked.status).toBe("timeout");
    expect(parked.t).toBeCloseTo(2, 9);
    expect(parked.w).toBe(0);
    expect(90 - parked.theta).toBeGreaterThan(7);
    expect(90 - parked.theta).toBeLessThan(10);
  });

  it("turns a ccw donut the same as a cw one", () => {
    for (const p of [{ earlyExitRange: 2, kP: 40, kD: 200 }, { kP: 5.5, kD: 40 }, { earlyExitRange: 6 }]) {
      const cw = donut(p, 90);
      const ccw = donut(p, -90);
      expect(ccw.t).toBeCloseTo(cw.t, 9);
      expect(ccw.status).toBe(cw.status);
      expect(ccw.theta).toBeCloseTo(-cw.theta, 6);
      expect(ccw.w).toBeCloseTo(-cw.w, 6);
    }
  });

  it("reads .kP / .kD from the code, and kP 0 runs exactly as no kP", () => {
    const driven = { ...robot, exitDonut: 6 };
    const ghost = (params: Parameters<typeof donutAt>[0]) => {
      const def = donutAt(params);
      def.points[1].theta = 90;
      return ghostProgram(autonSteps({ steps: [{ path: "a" }] }, { a: def }), driven).code;
    };
    const donutLine = (sim: NonNullable<ReturnType<typeof simulateCode>>) =>
      sim.timeline.find(e => e.kind === "motion" && e.text.startsWith("chassis.donut("))!;
    const seconds = (sim: NonNullable<ReturnType<typeof simulateCode>>) => {
      const e = donutLine(sim);
      expect(e.status).toBe("done");
      return e.end - e.start;
    };
    const withParams = (code: string, extra: string) => code.replace(/(chassis\.donut\([^;]*)\}\);/, `$1${extra}});`);
    const run = (sim: NonNullable<ReturnType<typeof simulateCode>>) =>
      JSON.stringify([sim.duration, [...sim.x], [...sim.y], [...sim.theta], sim.timeline.map(e => [e.start, e.end, e.status])]);
    const same = (a: NonNullable<ReturnType<typeof simulateCode>>, b: NonNullable<ReturnType<typeof simulateCode>>) => run(a) === run(b);
    const plain2 = ghost({ donutExit: 2 });
    expect(plain2).toContain("{.forwards = false, .earlyExitRange = 2});");
    const plain2Sim = simulateCode(plain2, driven)!;
    const zero = withParams(plain2, ", .kP = 0, .kD = 200");
    expect(zero).toContain(".kP = 0, .kD = 200});");
    expect(same(simulateCode(zero, driven)!, plain2Sim)).toBe(true);
    const kPOnly = simulateCode(withParams(plain2, ", .kP = 40"), driven)!;
    expect(same(kPOnly, plain2Sim)).toBe(false);
    const pdCode = ghost({ donutKP: 40, donutKD: 240, donutExit: 2 });
    expect(pdCode).toContain(".earlyExitRange = 2, .kP = 40, .kD = 240});");
    const pdSim = simulateCode(pdCode, driven)!;
    expect(pdSim.diagnostics).toEqual([]);
    const pd = seconds(pdSim);
    const plain6 = seconds(simulateCode(ghost({}), driven)!);
    expect(pd - plain6).toBeGreaterThanOrEqual(0.01 - 1e-9);
    expect(pd - plain6).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(same(pdSim, plain2Sim)).toBe(false);
    expect(same(pdSim, kPOnly)).toBe(false);
  });
});

describe("aiming off a goal", () => {
  it("drives at the goal plus the offset, and resets and donuts on the goal", () => {
    const code = pathCode("p", donutAt({ aimDx: 2.5, reseat: true }), opts);
    expect(code).toContain("chassis.moveToPoint(26.5, 48, 2000, {.forwards = false, .minSpeed = 1, .earlyExitRange = 8}); // blue goal 2");
    expect(code).toContain(RESET);
    expect(code).toContain("chassis.setPoseFromGoal(24, 48, {.distance = 7.5, .maxCorrection = 3, .pushPower = 0}); // again, before the donut");
    expect(pathCode("p", donutAt({}), opts)).toContain("chassis.moveToPoint(24, 48, 2000, {.forwards = false, .minSpeed = 1, .earlyExitRange = 8}); // blue goal 2");
  });

  it("aims the slowed part too, and only at goals", () => {
    const code = pathCode("p", donutAt({ aimDx: 2.5, slowdown: 0.4, slowSpeed: 40 }), opts);
    expect(code.match(/chassis\.moveToPoint\(26\.5, 48,/g)?.length).toBe(2);
    const notGoal = path([{ x: 60, y: 48, theta: 180 }, { x: 40, y: 48, params: { aimDx: 2.5 } }]);
    expect(pathCode("p", notGoal, opts)).toContain("chassis.moveToPoint(40, 48,");
  });

  it("moves a pin's drive across and along the way in, relative to the robot", () => {
    const pin = (params: object) => path([
      { x: 112.83, y: 96, theta: 180 },
      { x: 96, y: 96, target: "cup-yellow-3", params },
    ]);
    expect(pathCode("p", pin({}), opts)).toContain("chassis.moveToPoint(102.3, 96,");
    expect(pathCode("p", pin({ aimRight: 1 }), opts)).toContain("chassis.moveToPoint(102.3, 97,");
    expect(pathCode("p", pin({ aimRight: -0.5 }), opts)).toContain("chassis.moveToPoint(102.3, 95.5,");
    expect(pathCode("p", pin({ aimAhead: 0.5 }), opts)).toContain("chassis.moveToPoint(101.8, 96,");
    expect(pathCode("p", pin({ aimDy: 1 }), opts)).toBe(pathCode("p", pin({}), opts));
    const rotated = rotate180(pin({ aimRight: 1 }));
    expect(rotated.points[1].params).toMatchObject({ aimRight: 1 });
    expect(pathCode("p", rotated, opts)).toContain("chassis.moveToPoint(41.7, 47,");
  });

  it("pushes on into the wall at a pin that asks, after its drive", () => {
    const wall = (params: object) => path([
      { x: 127.17, y: 96, theta: 0 },
      { x: 141.8, y: 96, target: "wall-pin-5", params },
    ]);
    const code = pathCode("p", wall({ earlyExitRange: 0.5, pinPush: 100 }), opts);
    expect(code).toMatch(/chassis\.moveToPoint\(135\.5, 96, [^\n]*\n[^\n]*chassis\.waitUntilDone\(\);\n[^\n]*chassis\.pushUntilStopped\(true, 100, 400\);/);
    expect(pathCode("p", wall({ pinPush: 100, pinPushMs: 250 }), opts)).toContain("chassis.pushUntilStopped(true, 100, 250);");
    const turning = (params: object) => path([
      { x: 127.17, y: 96, theta: 0 },
      { x: 141.8, y: 96, target: "wall-pin-5", theta: 90, action: "turn", params },
    ]);
    const settleExits = { ...opts, exits: { ...opts.exits!, settle: 150 } };
    expect(pathCode("p", turning({ earlyExitRange: 0.5 }), settleExits)).toContain("pros::delay(150);");
    expect(pathCode("p", turning({ earlyExitRange: 0.5, pinPush: 100 }), settleExits)).not.toContain("pros::delay(150);");
    expect(pathCode("p", wall({}), opts)).not.toContain("pushUntilStopped");
    expect(pathCode("p", wall({ pinPush: 0 }), opts)).not.toContain("pushUntilStopped");
    expect(pathCode("p", donutAt({ pinPush: 100 }), opts)).not.toContain("pushUntilStopped");
    const sim = simulateCode(ghostProgram(autonSteps({ steps: [{ path: "a" }] }, { a: wall({ pinPush: 100 }) }), robot).code, robot)!;
    expect(sim.diagnostics).toEqual([]);
    expect(sim.timeline.some(e => e.text.startsWith("chassis.pushUntilStopped("))).toBe(true);
  });

  it("leaves goals to the field offsets", () => {
    expect(pathCode("p", donutAt({ aimRight: 1, aimAhead: 1 }), opts)).toBe(pathCode("p", donutAt({}), opts));
  });

  it("turns with the field on a rotated use", () => {
    const def = donutAt({ aimDx: 2.5, aimDy: -1 });
    const rotated = rotate180(def);
    expect(rotated.points[1].params).toMatchObject({ aimDx: -2.5, aimDy: 1 });
    expect(pathCode("p", rotated, opts)).toContain("chassis.moveToPoint(117.5, 97,");
  });
});
