import { describe, expect, it } from "vitest";
import { cleanPath } from "../src/editor/clean";
import { autonCode, pathCode, type CodeOptions, type EarlyExits } from "../src/editor/codegen";
import { estimatesFor, ghostProgram, simulateCode, simulateSteps } from "../src/editor/ghost";
import type { AutonDefinition, MechAction, PathDefinition } from "../src/editor/types";
import { autonSteps, compareRun, markPlan, markedCode, type CompareInput } from "../src/log/compareGhost";
import { robotRun } from "../src/log/robotRun";
import { parseTelemetryCsv } from "../src/log/telemetryCsv";
import { fakeTelemetryLog } from "../src/log/fakeTelemetryLog";
import { DEFAULT_ROBOT } from "../src/robot/config";

const robot = DEFAULT_ROBOT;
const robotOn = { ...robot, mechCode: 1 };
const robotOff = { ...robot, mechCode: 0 };
const exits: EarlyExits = { move: 1, goal: 8, turn: 1, donut: 1.5, settle: 150, loaderPush: 45, loaderPushMs: 600 };
const on: CodeOptions = { clawOffset: 6.3, goalOffset: 7.5, exits, mech: true };
const off: CodeOptions = { ...on, mech: false };
const path = (points: PathDefinition["points"], extra: Partial<PathDefinition> = {}): PathDefinition => ({ points, params: null, ...extra });

/** A function's body, one line per entry, without its indent. */
function body(code: string, name = "p"): string[] {
  const lines = code.split("\n");
  const start = lines.indexOf(`void ${name}() {`);
  if (start < 0) return [];
  const out: string[] = [];
  for (let k = start + 1; k < lines.length && lines[k] !== "}"; k++) out.push(lines[k].trim());
  return out;
}

/** The same path with every point's action taken off. */
const bare = (def: PathDefinition): PathDefinition => ({ ...def, points: def.points.map(({ mech: _, ...p }) => p) });

/** From (60, 48) backwards into blue goal 2 (alliance), with this action and these settings. */
const score = (mech: MechAction, params: PathDefinition["points"][number]["params"] = {}, extra: Partial<PathDefinition["points"][number]> = {}) =>
  path([{ x: 60, y: 48, theta: 180 }, { x: 24, y: 48, target: "goal-blue-2", params: { reverse: true, ...params }, mech, ...extra }]);

const INTO_GOAL = "chassis.moveToPoint(24, 48, 2000, {.forwards = false, .minSpeed = 1, .earlyExitRange = 8}); // blue goal 2";
const RESET = "chassis.setPoseFromGoal(24, 48, {.distance = 7.5});";

describe("a score at a goal", () => {
  it("lifts while driving: aim_lift after the move, swing_arm and drop after the reset, home, then the donut", () => {
    const p = score({ kind: "score", level: 5 }, {}, { theta: 90, action: "donut" });
    expect(body(pathCode("p", p, on))).toEqual([
      INTO_GOAL,
      "macros::aim_lift(macros::stage(5, 0)); // L5, alliance goal",
      "chassis.waitUntilDone();",
      RESET,
      "macros::swing_arm();",
      "macros::drop();",
      "macros::home_async();",
      "chassis.donut(90, 1000, {.forwards = false, .earlyExitRange = 1.5});",
    ]);
  });

  it("swings first: aim_swing_first after the move, wait_settled at the goal", () => {
    expect(body(pathCode("p", score({ kind: "score", level: 5, raise: "swingFirst" }), on))).toEqual([
      INTO_GOAL,
      "macros::aim_swing_first(macros::stage(5, 0)); // L5, alliance goal",
      "chassis.waitUntilDone();",
      RESET,
      "macros::wait_settled();",
      "macros::drop();",
      "macros::home_async();",
    ]);
  });

  it("raises at the goal: nothing while driving, aim then wait_settled after the reset", () => {
    expect(body(pathCode("p", score({ kind: "score", level: 5, raise: "atGoal" }), on))).toEqual([
      INTO_GOAL,
      "chassis.waitUntilDone();",
      RESET,
      "macros::aim(macros::stage(5, 0)); // L5, alliance goal",
      "macros::wait_settled();",
      "macros::drop();",
      "macros::home_async();",
    ]);
  });

  it("takes the tier from the goal (neutral 1, centre 2) unless the action sets one, and level 1 when unset", () => {
    const at = (target: string, mech: MechAction) => body(pathCode("p", path([{ x: 72, y: 24, theta: 0 }, { x: 72, y: 72, target, mech }]), on))[1];
    expect(at("goal-1a", { kind: "score", level: 3 })).toBe("macros::aim_lift(macros::stage(3, 1)); // L3, neutral goal");
    expect(at("goal-0", { kind: "score", level: 7 })).toBe("macros::aim_lift(macros::stage(7, 2)); // L7, centre goal");
    expect(at("goal-red-2", { kind: "score" })).toBe("macros::aim_lift(macros::stage(1, 0)); // L1, alliance goal");
    expect(at("goal-red-2", { kind: "score", level: 2, tier: 1 })).toBe("macros::aim_lift(macros::stage(2, 1)); // L2, neutral tier");
  });

  it("passes its timeout to swing_arm / wait_settled, and leaves the home out when asked", () => {
    expect(body(pathCode("p", score({ kind: "score", level: 4, timeout: 1200, homeAfter: false }), on)).slice(-2)).toEqual([
      "macros::swing_arm(1200);",
      "macros::drop();",
    ]);
    expect(body(pathCode("p", score({ kind: "score", level: 4, raise: "atGoal", timeout: 800 }), on)).slice(-4)).toEqual([
      "macros::aim(macros::stage(4, 0)); // L4, alliance goal",
      "macros::wait_settled(800);",
      "macros::drop();",
      "macros::home_async();",
    ]);
  });

  it("without a goal reset: after the coast in (no second wait), or after a wait for the move", () => {
    const p = score({ kind: "score", level: 5 }, { goalReset: false });
    expect(body(pathCode("p", p, on))).toEqual([
      INTO_GOAL,
      "macros::aim_lift(macros::stage(5, 0)); // L5, alliance goal",
      "chassis.waitUntilDone();",
      "pros::delay(100);",
      "macros::swing_arm();",
      "macros::drop();",
      "macros::home_async();",
    ]);
    expect(body(pathCode("p", p, { ...on, exits: null }))).toEqual([
      "chassis.moveToPoint(24, 48, 2000, {.forwards = false}); // blue goal 2",
      "macros::aim_lift(macros::stage(5, 0)); // L5, alliance goal",
      "chassis.waitUntilDone();",
      "macros::swing_arm();",
      "macros::drop();",
      "macros::home_async();",
    ]);
  });

  it("starts lifting with the full-speed part of a slowdown, before its waitUntil", () => {
    expect(body(pathCode("p", score({ kind: "score", level: 2 }, { slowdown: 0.5 }), on))).toEqual([
      "chassis.moveToPoint(24, 48, 2000, {.forwards = false}); // blue goal 2",
      "macros::aim_lift(macros::stage(2, 0)); // L2, alliance goal",
      "chassis.waitUntil(18);",
      "chassis.cancelMotion();",
      "chassis.moveToPoint(24, 48, 2000, {.forwards = false, .maxSpeed = 50, .minSpeed = 1, .earlyExitRange = 8}); // last 50%",
      "chassis.waitUntilDone();",
      RESET,
      "macros::swing_arm();",
      "macros::drop();",
      "macros::home_async();",
    ]);
  });

  it("starts lifting before a short goal push (a move that starts inside its exit)", () => {
    const p = path([{ x: 30, y: 48, theta: 180 }, { x: 24, y: 48, target: "goal-blue-2", params: { reverse: true }, mech: { kind: "score", level: 1 } }]);
    expect(body(pathCode("p", p, on))).toEqual([
      "chassis.moveToPoint(24, 48, 2000, {.forwards = false}); // blue goal 2",
      "macros::aim_lift(macros::stage(1, 0)); // L1, alliance goal",
      "pros::delay(250);",
      "chassis.cancelMotion();",
      "chassis.waitUntilDone();",
      RESET,
      "macros::swing_arm();",
      "macros::drop();",
      "macros::home_async();",
    ]);
    const noReset = path([{ x: 30, y: 48, theta: 180 }, { x: 24, y: 48, target: "goal-blue-2", params: { reverse: true, goalReset: false }, mech: { kind: "score", level: 1 } }]);
    expect(body(pathCode("p", noReset, on)).slice(2)).toEqual(["pros::delay(250);", "chassis.cancelMotion();", "macros::swing_arm();", "macros::drop();", "macros::home_async();"]);
  });

  it("isn't written where the point isn't at a goal", () => {
    const p = path([{ x: 72, y: 24, theta: 0 }, { x: 72, y: 60, mech: { kind: "score", level: 5 } }]);
    expect(pathCode("p", p, on)).toBe(pathCode("p", bare(p), on));
  });
});

describe("a pickup", () => {
  it("at a loader comes straight after the push (it ends stopped)", () => {
    const p = path([{ x: 100, y: 12, theta: 0 }, { x: 141.6, y: 12, theta: 90, action: "turn", target: "loader-red-top", mech: { kind: "pickup" } }]);
    expect(body(pathCode("p", p, on))).toEqual([
      "chassis.moveToPoint(135.3, 12, 2000, {.minSpeed = 1, .earlyExitRange = 1}); // claw on red left loader (141.6, 12)",
      "chassis.waitUntilDone();",
      "chassis.pushUntilStopped(true, 45, 600);",
      "macros::pickup();",
      "chassis.turnToHeading(90, 1000, {.minSpeed = 1, .earlyExitRange = 1});",
    ]);
  });

  it("at a pin waits for the move first", () => {
    const p = path([{ x: 72, y: 24, theta: 0 }, { x: 48, y: 48, target: "cup-yellow-2", mech: { kind: "pickup" } }]);
    expect(body(pathCode("p", p, on))).toEqual([
      "chassis.moveToPoint(52.45, 43.55, 2000, {.minSpeed = 1, .earlyExitRange = 1}); // claw on yellow pin (48, 48)",
      "chassis.waitUntilDone();",
      "macros::pickup();",
    ]);
  });

  it("waits for the arm to be home first when asked, and the turn after it needs no settle", () => {
    const p = path([{ x: 72, y: 24, theta: 0 }, { x: 48, y: 48, theta: 90, action: "turn", target: "cup-yellow-2", mech: { kind: "pickup", waitHome: true, timeout: 1500 } }]);
    expect(body(pathCode("p", p, on))).toEqual([
      "chassis.moveToPoint(52.45, 43.55, 2000, {.minSpeed = 1, .earlyExitRange = 1}); // claw on yellow pin (48, 48)",
      "chassis.waitUntilDone();",
      "macros::wait_settled(1500);",
      "macros::pickup();",
      "chassis.turnToHeading(90, 1000, {.minSpeed = 1, .earlyExitRange = 1});",
    ]);
    expect(body(pathCode("p", p, off)).slice(1, 3)).toEqual(["chassis.waitUntilDone();", "pros::delay(150);"]);
  });
});

describe("a home", () => {
  it("starts with the move, or blocks once the robot is there", () => {
    const p = path([
      { x: 72, y: 24, theta: 0 },
      { x: 72, y: 60, mech: { kind: "home" } },
      { x: 100, y: 60, mech: { kind: "home", waitHome: true } },
    ]);
    expect(body(pathCode("p", p, on))).toEqual([
      "chassis.moveToPoint(72, 60, 2000, {.minSpeed = 1, .earlyExitRange = 1});",
      "macros::home_async();",
      "chassis.moveToPoint(100, 60, 2000, {.minSpeed = 1, .earlyExitRange = 1});",
      "chassis.waitUntilDone();",
      "macros::home();",
    ]);
  });
});

describe("the point's wait after the elevator", () => {
  it("is a plain delay when nothing moved since, and waits for a turn or donut written after it", () => {
    const still = score({ kind: "score", level: 5 }, { wait: 250 });
    expect(body(pathCode("p", still, on)).slice(-4)).toEqual(["macros::swing_arm();", "macros::drop();", "macros::home_async();", "pros::delay(250);"]);
    const home = path([{ x: 72, y: 24, theta: 0 }, { x: 72, y: 60, params: { wait: 300 }, mech: { kind: "home", waitHome: true } }]);
    expect(body(pathCode("p", home, on)).slice(-3)).toEqual(["chassis.waitUntilDone();", "macros::home();", "pros::delay(300);"]);
    const turned = score({ kind: "score", level: 5 }, { wait: 250 }, { theta: 90, action: "donut" });
    expect(body(pathCode("p", turned, on)).slice(-3)).toEqual([
      "chassis.donut(90, 1000, {.forwards = false, .earlyExitRange = 1.5});",
      "chassis.waitUntilDone();",
      "pros::delay(250);",
    ]);
  });
});

describe("point 0", () => {
  const first = path([
    { x: 18, y: 72, theta: 0, params: { wait: 1000 }, mech: { kind: "start" } },
    { x: 60, y: 72, mech: { kind: "start" } },
  ]);

  it("grabs the preload and homes right after the auton's setPose, before the wait at the start", () => {
    const code = autonCode("au", { steps: [{ path: "first" }] }, { first }, on);
    expect(body(code, "run")).toEqual(["chassis.setPose(18, 72, 0);", "claw::grab();", "macros::home_async();", "first();"]);
    expect(body(code, "first")).toEqual(["pros::delay(1000);", "chassis.moveToPoint(60, 72, 2000, {.minSpeed = 1, .earlyExitRange = 1});"]);
    expect(ghostProgram([{ def: first }], robotOn).code).toMatch(/chassis\.setPose\([^\n]*\n {4}claw::grab\(\);\n {4}macros::home_async\(\);\n {4}pros::delay\(1000\);/);
  });

  it("homes there (or waits for the home) for a home", () => {
    const home = (waitHome: boolean) => path([{ x: 18, y: 72, theta: 0, mech: { kind: "home", waitHome } }, { x: 60, y: 72 }]);
    expect(body(autonCode("au", { steps: [{ path: "h" }] }, { h: home(false) }, on), "run").slice(1, 2)).toEqual(["macros::home_async();"]);
    expect(body(autonCode("au", { steps: [{ path: "h" }] }, { h: home(true) }, on), "run").slice(1, 2)).toEqual(["macros::home();"]);
  });

  it("writes a start after a path's own setPose, and nowhere else", () => {
    const own = { ...first, resetPose: true };
    expect(body(pathCode("p", own, on)).slice(0, 4)).toEqual(["chassis.setPose(18, 72, 0);", "claw::grab();", "macros::home_async();", "pros::delay(1000);"]);
    expect(pathCode("p", first, on)).toBe(pathCode("p", bare(first), on));
    const later = path([{ x: 60, y: 72, theta: 0, mech: { kind: "start" } }, { x: 90, y: 72 }]);
    const code = autonCode("au", { steps: [{ path: "first" }, { path: "later" }] }, { first, later }, on);
    expect(body(code, "run")).toEqual(["chassis.setPose(18, 72, 0);", "claw::grab();", "macros::home_async();", "first();", "later();"]);
  });

  it("scores at a later step's point 0 after its lead-in (raised at the goal)", () => {
    const paths = {
      a: path([{ x: 60, y: 30, theta: 0 }, { x: 84, y: 30 }]),
      b: path([{ x: 24, y: 48, target: "goal-blue-2", theta: 180, params: { reverse: true }, mech: { kind: "score", level: 4 } }, { x: 40, y: 30 }]),
    };
    const code = autonCode("au", { steps: [{ path: "a" }, { path: "b" }] }, paths, on);
    expect(body(code, "run").slice(2)).toEqual([
      "chassis.moveToPose(24, 48, 180, 2000, {.forwards = false}); // to the start of b()",
      "chassis.waitUntilDone();",
      RESET,
      "macros::aim(macros::stage(4, 0)); // L4, alliance goal",
      "macros::wait_settled();",
      "macros::drop();",
      "macros::home_async();",
      "b();",
    ]);
    expect(body(code, "b")).toEqual(["chassis.moveToPoint(40, 30, 2000, {.minSpeed = 1, .earlyExitRange = 1});"]);
  });

  it("waits for a lead-in that's still driving before a pickup, and for the path before when there's no lead-in", () => {
    const paths = {
      a: path([{ x: 72, y: 24, theta: 0 }, { x: 72, y: 30 }]),
      pin: path([{ x: 48, y: 48, target: "cup-yellow-2", mech: { kind: "pickup" } }, { x: 60, y: 60 }]),
    };
    const code = autonCode("au", { steps: [{ path: "a" }, { path: "pin" }] }, paths, on);
    expect(body(code, "run").slice(2)).toEqual([
      "chassis.moveToPoint(41.7, 48, 2000, {.minSpeed = 1, .earlyExitRange = 1}); // to the start of pin()",
      "chassis.waitUntilDone();",
      "macros::pickup();",
      "pin();",
    ]);
    const there = { ...paths, pin: path([{ x: 72, y: 30, mech: { kind: "home", waitHome: true } }, { x: 60, y: 60 }]) };
    expect(body(autonCode("au", { steps: [{ path: "a" }, { path: "pin" }] }, there, on), "run").slice(2)).toEqual([
      "chassis.waitUntilDone();",
      "macros::home();",
      "pin();",
    ]);
    const reset = { a: score({ kind: "score", level: 1 }), b: path([{ x: 31.5, y: 48, mech: { kind: "home", waitHome: true } }, { x: 60, y: 60 }]) };
    expect(body(autonCode("au", { steps: [{ path: "a" }, { path: "b" }] }, reset, on), "run").slice(2)).toEqual(["macros::home();", "b();"]);
  });

  it("waits after the setPose of a path that sets its own pose before a blocking action (a later step can follow a moving path)", () => {
    const paths = {
      a: path([{ x: 18, y: 72, theta: 0 }, { x: 40, y: 72, params: { minSpeed: 40, earlyExitRange: 4 } }]),
      b: path([{ x: 48, y: 72, theta: 0, mech: { kind: "home", waitHome: true } }, { x: 60, y: 60 }], { resetPose: true }),
    };
    const code = autonCode("au", { steps: [{ path: "a" }, { path: "b" }] }, paths, on);
    expect(body(code, "b").slice(0, 3)).toEqual(["chassis.setPose(48, 72, 0);", "chassis.waitUntilDone();", "macros::home();"]);
    const prog = ghostProgram(autonSteps({ steps: [{ path: "a" }, { path: "b" }] }, paths), robotOn);
    expect(prog.code).toMatch(/chassis\.setPose\([^\n]*\n {4}chassis\.waitUntilDone\(\);\n {4}macros::home\(\);/);
    expect(markPlan(markedCode({ name: "au", auton: { steps: [{ path: "a" }, { path: "b" }] }, paths, robot: robotOn }), prog.code, prog.sources).problem).toBeNull();
    const start = { ...paths, b: { ...paths.b, points: [{ ...paths.b.points[0], mech: { kind: "start" as const } }, paths.b.points[1]] } };
    expect(body(autonCode("au", { steps: [{ path: "a" }, { path: "b" }] }, start, on), "b").slice(0, 3)).toEqual(["chassis.setPose(48, 72, 0);", "claw::grab();", "macros::home_async();"]);
  });
});

describe("a path used turned around", () => {
  it("keeps its action, and its goal's tier (red and blue goals are both alliance)", () => {
    const paths = {
      a: path([{ x: 60, y: 30, theta: 0 }, { x: 84, y: 30 }]),
      b: path([
        { x: 24, y: 48, target: "goal-blue-2", theta: 180, params: { reverse: true }, mech: { kind: "score", level: 4 } },
        { x: 96, y: 52, theta: 0 },
        { x: 120, y: 48, target: "goal-1a", mech: { kind: "score", level: 2, raise: "swingFirst" } },
      ]),
    };
    const code = autonCode("au", { steps: [{ path: "a" }, { path: "b", rotate: true }] }, paths, on);
    expect(body(code, "run")).toContain("macros::aim(macros::stage(4, 0)); // L4, alliance goal");
    expect(code).toContain("chassis.setPoseFromGoal(120, 96, {.distance = 7.5});\n    macros::aim(macros::stage(4, 0));");
    expect(body(code, "b_rot180")).toContain("macros::aim_swing_first(macros::stage(2, 1)); // L2, neutral goal");
    expect(code).toContain("// goal 1\n    macros::aim_swing_first(");
  });
});

describe("the Mechanism code switch off", () => {
  const paths: Record<string, PathDefinition> = {
    start: path([
      { x: 60, y: 48, theta: 180, params: { wait: 500 }, mech: { kind: "start" } },
      { x: 24, y: 48, target: "goal-blue-2", theta: 90, action: "donut", params: { reverse: true, wait: 200 }, mech: { kind: "score", level: 5 } },
      { x: 48, y: 48, theta: 0, action: "turn", target: "cup-yellow-2", mech: { kind: "pickup", waitHome: true } },
      { x: 72, y: 60, params: { slowdown: 0.4, wait: 100 }, mech: { kind: "home", waitHome: true } },
    ]),
    loader: path([
      { x: 100, y: 12, theta: 0, mech: { kind: "home" } },
      { x: 141.6, y: 12, theta: 90, action: "turn", target: "loader-red-top", mech: { kind: "pickup" } },
      { x: 120, y: 48, target: "goal-1a", mech: { kind: "score", raise: "atGoal", homeAfter: false, timeout: 900 } },
    ]),
    pin: path([{ x: 48, y: 48, target: "cup-yellow-2", mech: { kind: "pickup" } }, { x: 60, y: 60, mech: { kind: "home" } }]),
  };
  const auton: AutonDefinition = { steps: [{ path: "start" }, { path: "loader" }, { path: "pin" }, { path: "loader", rotate: true }] };
  const stripped = Object.fromEntries(Object.entries(paths).map(([k, v]) => [k, bare(v)]));

  it("writes exactly the code of the same paths without actions", () => {
    for (const telemetry of [false, true]) {
      for (const [name, def] of Object.entries(paths)) {
        expect(pathCode(name, def, { ...off, telemetry })).toBe(pathCode(name, stripped[name], { ...off, telemetry }));
        expect(pathCode(name, { ...def, resetPose: true }, { ...off, telemetry })).toBe(pathCode(name, { ...stripped[name], resetPose: true }, { ...off, telemetry }));
      }
      expect(autonCode("au", auton, paths, { ...off, telemetry })).toBe(autonCode("au", auton, stripped, { ...off, telemetry }));
      expect(autonCode("au", auton, paths, { ...off, telemetry })).toBe(autonCode("au", auton, paths, { clawOffset: 6.3, goalOffset: 7.5, exits, telemetry }));
    }
    const steps = autonSteps(auton, paths);
    expect(ghostProgram(steps, robotOff).code).toBe(ghostProgram(autonSteps(auton, stripped), robotOff).code);
  });

  it("adds only unmarked elevator lines and arrival waits when it's on", () => {
    const code = autonCode("au", auton, paths, { ...on, telemetry: true });
    expect(code).toContain("macros::");
    expect(code).not.toMatch(/macros::[^\n]*\n\s*telemetry::mark/);
    expect(code).not.toMatch(/claw::[^\n]*\n\s*telemetry::mark/);
  });
});

describe("reading a path's actions from its file", () => {
  it("keeps a good action as it is, cleans a bad one, and keeps the point either way", () => {
    const def = path([
      { x: 18, y: 72, theta: 0, mech: { kind: "start" } },
      { x: 24, y: 48, target: "goal-blue-2", mech: { kind: "score", level: 5, tier: 0, raise: "swingFirst", homeAfter: false, timeout: 1200 } },
      { x: 48, y: 48, target: "cup-yellow-2", mech: { kind: "pickup", waitHome: true } },
      { x: 60, y: 60, mech: null },
    ]);
    const back = cleanPath(JSON.parse(JSON.stringify(def)));
    expect(back.points.map(p => p.mech)).toEqual([...def.points.slice(0, 3).map(p => p.mech), undefined]);
    expect("mech" in back.points[3]).toBe(false);

    const bad = cleanPath(JSON.parse(JSON.stringify({
      points: [
        { x: 18, y: 72, mech: { kind: "dance" } },
        { x: 24, y: 48, target: "goal-blue-2", mech: { kind: "score", level: 12, tier: 5, raise: "fly", timeout: -3, homeAfter: "yes" } },
        { x: 30, y: 30, mech: "home" },
      ],
      params: null,
    })));
    expect(bad.points).toHaveLength(3);
    expect(bad.points[0]).toEqual({ x: 18, y: 72 });
    expect(bad.points[1].mech).toEqual({ kind: "score", level: 7 });
    expect(bad.points[2]).toEqual({ x: 30, y: 30 });
  });
});

describe("the ghost with the Mechanism code on", () => {
  const def = path([
    { x: 60, y: 48, theta: 180, mech: { kind: "start" } },
    { x: 24, y: 48, target: "goal-blue-2", params: { reverse: true }, mech: { kind: "score", level: 5 } },
  ]);

  it("knows every call it runs, and takes the profile's times for them", () => {
    const steps = [{ def }];
    const sim = simulateCode(ghostProgram(steps, robotOn).code, robotOn)!;
    expect(sim.diagnostics).toEqual([]);
    const mech = sim.timeline.filter(e => /^(macros|claw)::/.test(e.text.trim()));
    expect(mech.map(e => [e.text.trim().replace(/\(.*$/, ""), Math.round((e.end - e.start) * 1000)])).toEqual([
      ["claw::grab", 0], ["macros::home_async", 0], ["macros::aim_lift", 0], ["macros::swing_arm", 900], ["macros::drop", 250], ["macros::home_async", 0],
    ]);
    const reset = sim.timeline.find(e => e.kind === "pose" && /setPoseFromGoal/.test(e.text))!;
    expect(mech[3].start).toBeGreaterThanOrEqual(reset.end - 1e-6);
  });

  it("grows by the fixed times (swing 0.9 s, drop 0.25 s) and is unchanged with it off", () => {
    const with_ = simulateSteps([{ def }], robotOn, 15).duration;
    const without = simulateSteps([{ def }], robotOff, 15).duration;
    expect(without).toBeCloseTo(simulateSteps([{ def: bare(def) }], robotOff, 15).duration, 6);
    expect(with_ - without).toBeCloseTo(1.15, 1);
  });

  it("never estimates an elevator line", () => {
    const longer = path([...def.points, { x: 40, y: 30, theta: 0, action: "turn", mech: { kind: "home", waitHome: true } }]);
    const keys = (r: typeof robot) => [...estimatesFor(longer, r).keys()].sort();
    expect(keys(robotOn)).toEqual(keys(robotOff));
    expect(keys(robotOn).every(k => /^\d+:(move|slow|turn)$/.test(k))).toBe(true);
  });

  it("lines a log of the same code up with the ghost, mark for mark", () => {
    const paths = {
      goal: path([
        { x: 60, y: 48, theta: 180, mech: { kind: "start" } },
        { x: 24, y: 48, target: "goal-blue-2", theta: 90, action: "donut", params: { reverse: true }, mech: { kind: "score", level: 5 } },
        { x: 48, y: 48, target: "cup-yellow-2", mech: { kind: "pickup" } },
        { x: 60, y: 30, theta: 0, action: "turn" },
      ]),
      out: path([{ x: 60, y: 30, theta: 0, mech: { kind: "home", waitHome: true } }, { x: 84, y: 30 }, { x: 60, y: 30, params: { reverse: true } }]),
    };
    const input: CompareInput = { name: "mech-auton", auton: { steps: [{ path: "goal" }, { path: "out" }] }, paths, robot: robotOn };
    const program = ghostProgram(autonSteps(input.auton, paths), robotOn);
    expect(markPlan(markedCode(input), program.code, program.sources).problem).toBeNull();
    const cmp = compareRun(robotRun(parseTelemetryCsv(fakeTelemetryLog(input, robotOn))), input);
    expect(cmp.marks!.problem).toBeNull();
    for (const m of cmp.moves) expect(Math.abs(m.diff)).toBeLessThan(0.03);
  });
});
