/** The motion library the code is written for. */
export type CodeLibrary = "lemlib" | "miklib";

/** The frame code coordinates are written in: standard (centre origin, compass headings) or 4253Z's. */
export type CodeFrame = "standard" | "4253z";

export interface RobotConfig {
  width: number;
  length: number;
  trackWidth: number;
  maxSpeed: number;
  acceleration: number;
  deceleration: number;
  maxTurnRate: number;
  turnAcceleration: number;
  clawOffset: number;
  goalOffset: number;
  donutRate: number;
  timeoutLeeway: number;
  horizontalDrift: number;
  linearSmallError: number;
  linearSmallTime: number;
  linearLargeError: number;
  linearLargeTime: number;
  angularSmallError: number;
  angularSmallTime: number;
  angularLargeError: number;
  angularLargeTime: number;
  linearKP: number;
  exitMove: number;
  exitGoal: number;
  exitTurn: number;
  exitDonut: number;
  turnSettle: number;
  donutTimeoutMargin: number;
  loaderPush?: number;
  loaderPushTime?: number;
  logMarks: number;
  mechCode?: number;
  library?: CodeLibrary;
  frame?: CodeFrame;
}

/** The RobotConfig settings that are numbers, which the Robot panel shows as number fields. */
export type NumericRobotKey = { [K in keyof RobotConfig]-?: Exclude<RobotConfig[K], undefined> extends number ? K : never }[keyof RobotConfig];

/** Where a robot setting shows in the Robot panel. */
export type RobotGroup = "robot" | "lemlib" | "code";

export const ROBOT_FIELDS: Array<{
  key: NumericRobotKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  group: RobotGroup;
}> = [
  { key: "width", label: "Robot width", unit: "in", min: 6, max: 24, step: 0.5, group: "robot" },
  { key: "length", label: "Robot length", unit: "in", min: 6, max: 24, step: 0.5, group: "robot" },
  { key: "trackWidth", label: "Distance between the left and right wheels", unit: "in", min: 4, max: 24, step: 0.25, group: "robot" },
  { key: "maxSpeed", label: "Top speed", unit: "in/s", min: 10, max: 120, step: 1, group: "robot" },
  { key: "acceleration", label: "Acceleration", unit: "in/s²", min: 20, max: 600, step: 10, group: "robot" },
  { key: "deceleration", label: "Braking (0 = same as acceleration)", unit: "in/s²", min: 0, max: 600, step: 5, group: "robot" },
  { key: "maxTurnRate", label: "Top turn rate", unit: "°/s", min: 60, max: 1200, step: 10, group: "robot" },
  { key: "turnAcceleration", label: "Turn acceleration", unit: "°/s²", min: 200, max: 6000, step: 50, group: "robot" },
  { key: "donutRate", label: "Donut turn rate at fast 100 / slow 75 (about 100 if a 90° donut takes 1 s)", unit: "°/s", min: 10, max: 720, step: 5, group: "robot" },
  { key: "clawOffset", label: "Claw offset: robot centre to claw centre", unit: "in", min: 0, max: 15, step: 0.1, group: "robot" },
  { key: "goalOffset", label: "Goal offset: robot centre to goal centre when touching it", unit: "in", min: 0, max: 15, step: 0.1, group: "robot" },
  { key: "linearKP", label: "Lateral PID kP", unit: "", min: 0.5, max: 60, step: 0.5, group: "lemlib" },
  { key: "horizontalDrift", label: "horizontalDrift: 2 for omni wheels, 8 for traction, 0 off", unit: "", min: 0, max: 20, step: 0.5, group: "lemlib" },
  { key: "linearSmallError", label: "Lateral smallError", unit: "in", min: 0.05, max: 6, step: 0.05, group: "lemlib" },
  { key: "linearSmallTime", label: "Lateral smallErrorTimeout", unit: "ms", min: 0, max: 2000, step: 10, group: "lemlib" },
  { key: "linearLargeError", label: "Lateral largeError", unit: "in", min: 0.1, max: 12, step: 0.1, group: "lemlib" },
  { key: "linearLargeTime", label: "Lateral largeErrorTimeout", unit: "ms", min: 0, max: 5000, step: 50, group: "lemlib" },
  { key: "angularSmallError", label: "Angular smallError", unit: "°", min: 0.1, max: 20, step: 0.5, group: "lemlib" },
  { key: "angularSmallTime", label: "Angular smallErrorTimeout", unit: "ms", min: 0, max: 2000, step: 10, group: "lemlib" },
  { key: "angularLargeError", label: "Angular largeError", unit: "°", min: 0.1, max: 45, step: 0.5, group: "lemlib" },
  { key: "angularLargeTime", label: "Angular largeErrorTimeout", unit: "ms", min: 0, max: 5000, step: 50, group: "lemlib" },
  { key: "exitMove", label: "A stop at a point, pin or loader ends this far before it (0: wait for LemLib)", unit: "in", min: 0, max: 6, step: 0.25, group: "code" },
  { key: "exitGoal", label: "A move into a goal ends this far from the goal's centre (0: wait for LemLib)", unit: "in", min: 0, max: 15, step: 0.25, group: "code" },
  { key: "exitTurn", label: "A turn ends this close to its heading (0: wait for LemLib)", unit: "°", min: 0, max: 20, step: 0.5, group: "code" },
  { key: "exitDonut", label: "A donut ends this close to its heading (0: wait for LemLib)", unit: "°", min: 0, max: 30, step: 0.5, group: "code" },
  { key: "turnSettle", label: "Wait this long before turning in place after an early stop", unit: "ms", min: 0, max: 1000, step: 25, group: "code" },
  { key: "timeoutLeeway", label: "Added to every estimated timeout", unit: "ms", min: 0, max: 3000, step: 50, group: "code" },
  { key: "donutTimeoutMargin", label: "A donut's estimated timeout: its ghost time plus this much", unit: "%", min: 0, max: 100, step: 5, group: "code" },
  { key: "loaderPush", label: "After a drive to a loader, push into it at this power (chassis.pushUntilStopped; 0 off)", unit: "/127", min: 0, max: 127, step: 5, group: "code" },
  { key: "loaderPushTime", label: "Give the loader push up after this long", unit: "ms", min: 0, max: 2000, step: 50, group: "code" },
  { key: "logMarks", label: "1: write telemetry::route and telemetry::mark calls (needs your own telemetry code)", unit: "", min: 0, max: 1, step: 1, group: "code" },
  { key: "mechCode", label: "1: write each point's mechanism action as macros:: calls (needs your own macros)", unit: "", min: 0, max: 1, step: 1, group: "code" },
];

export const DEFAULT_ROBOT: RobotConfig = {
  width: 15,
  length: 15,

  trackWidth: 11.2,
  maxSpeed: 63,
  acceleration: 250,
  deceleration: 84,
  maxTurnRate: 660,
  turnAcceleration: 1950,
  clawOffset: 6.3,

  goalOffset: 7.17,
  donutRate: 100,
  timeoutLeeway: 100,
  horizontalDrift: 2,

  linearSmallError: 0.2,
  linearSmallTime: 100,
  linearLargeError: 1,
  linearLargeTime: 200,
  angularSmallError: 1,
  angularSmallTime: 50,
  angularLargeError: 3,
  angularLargeTime: 150,
  linearKP: 9.5,

  exitMove: 2,

  exitGoal: 8,
  exitTurn: 1,
  exitDonut: 1.5,

  turnSettle: 150,
  logMarks: 0,
  mechCode: 0,
  donutTimeoutMargin: 10,

  loaderPush: 45,

  loaderPushTime: 600,
  library: "lemlib",
  frame: "standard",
};
