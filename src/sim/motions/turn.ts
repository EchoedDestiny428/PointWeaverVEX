import { angleError } from "../../core/angle";
import type { TurnDirection } from "../../core/angle";
import { add, clamp, forward, headingTo, rightOf, scale, sub } from "../../core/geometry";
import type { Vec2 } from "../../core/geometry";
import type { RobotConfig } from "../../robot/config";
import { approach, approachSpeed, integrate, speedFraction } from "../kinematics";
import type { DriveState } from "../kinematics";
import { HeldFor, TURN_BRAKING_SHARE } from "./types";
import type { Motion, MotionStatus } from "./types";

export interface TurnParams {
  direction: TurnDirection;
  maxSpeed: number;
  minSpeed: number;
  earlyExitRange: number;
}

const SETTLE_WINDOW = 10;

export abstract class TurnMotion implements Motion {
  traveled = 0;
  readonly keepsMoving: boolean;
  private fixedDirection: TurnDirection | null = null;
  private settling = false;
  private readonly smallExit = new HeldFor();
  private readonly largeExit = new HeldFor();

  constructor(
    readonly timeoutMs: number,
    readonly params: TurnParams,
  ) {
    this.keepsMoving = params.minSpeed > 0;
  }

  protected abstract targetHeading(state: DriveState): number;

  /**
   * How close (deg) to the heading it ends early, or null for none. LemLib's turns only take an early exit with a
   * minSpeed (on entering earlyExitRange, or crossing the heading, which a degree stands in for).
   */
  protected earlyExit(): number | null {
    return this.keepsMoving ? Math.max(this.params.earlyExitRange, 1) : null;
  }

  /** Whether it ends early now, given whether the error is inside the early exit range: it does as soon as it is. */
  protected exitReached(inRange: boolean, _state: DriveState): boolean {
    return inRange;
  }

  protected rotate(state: DriveState, dt: number, robot: RobotConfig): void {
    state.v = approachSpeed(state.v, 0, robot, dt);
    integrate(state, dt);
  }

  /** The fastest it turns (deg/s): the robot's turn rate at this turn's max speed. */
  protected rateCap(robot: RobotConfig): number {
    return robot.maxTurnRate * speedFraction(this.params.maxSpeed);
  }

  step(state: DriveState, dt: number, robot: RobotConfig): MotionStatus {
    const target = this.targetHeading(state);
    if (this.fixedDirection === null) {
      this.fixedDirection = angleError(target, state.pose.theta, this.params.direction) >= 0 ? "cw" : "ccw";
    }
    let error = angleError(target, state.pose.theta, this.settling ? "auto" : this.fixedDirection);
    if (!this.settling && Math.abs(error) < SETTLE_WINDOW) {
      this.settling = true;
      error = angleError(target, state.pose.theta, "auto");
    }

    const early = this.earlyExit();
    if (early != null && this.exitReached(Math.abs(error) <= early, state)) return "done";
    const small = this.smallExit.update(Math.abs(error) <= robot.angularSmallError, dt, robot.angularSmallTime);
    const large = this.largeExit.update(Math.abs(error) <= robot.angularLargeError, dt, robot.angularLargeTime);
    if (small || large) return "done";

    this.updateRate(state, error, dt, robot);
    this.rotate(state, dt, robot);
    this.traveled += Math.abs(state.w) * dt;
    return "running";
  }

  /**
   * Sets this step's turn rate (state.w) from the heading error: up to the cap at the turn acceleration, braking so it
   * can stop on the heading, and never under the minSpeed's rate.
   */
  protected updateRate(state: DriveState, error: number, dt: number, robot: RobotConfig): void {
    const cap = this.rateCap(robot);
    const floor = Math.min(cap, robot.maxTurnRate * speedFraction(this.params.minSpeed));
    const braking = Math.sqrt(2 * TURN_BRAKING_SHARE * robot.turnAcceleration * Math.abs(error));
    const magnitude = Math.max(floor, Math.min(cap, braking));
    state.w = approach(state.w, Math.sign(error) * magnitude, robot.turnAcceleration * dt);
  }
}

export class TurnToHeading extends TurnMotion {
  constructor(
    readonly heading: number,
    timeoutMs: number,
    params: TurnParams,
  ) {
    super(timeoutMs, params);
  }

  protected targetHeading(): number {
    return this.heading;
  }
}

export class TurnToPoint extends TurnMotion {
  constructor(
    readonly point: Vec2,
    readonly forwards: boolean,
    timeoutMs: number,
    params: TurnParams,
  ) {
    super(timeoutMs, params);
  }

  protected targetHeading(state: DriveState): number {
    return headingTo(state.pose, this.point) + (this.forwards ? 0 : 180);
  }
}

export type LockedSide = "left" | "right";

export class Swing extends TurnMotion {
  constructor(
    private readonly target: (state: DriveState) => number,
    readonly lockedSide: LockedSide,
    timeoutMs: number,
    params: TurnParams,
  ) {
    super(timeoutMs, params);
  }

  protected targetHeading(state: DriveState): number {
    return this.target(state);
  }

  protected override rotate(state: DriveState, dt: number, robot: RobotConfig): void {
    const offset = (this.lockedSide === "left" ? 1 : -1) * (robot.trackWidth / 2);
    const pivot = sub(state.pose, scale(rightOf(state.pose.theta), offset));
    state.pose.theta += state.w * dt;
    const center = add(pivot, scale(rightOf(state.pose.theta), offset));
    state.pose.x = center.x;
    state.pose.y = center.y;
    state.v = 0;
  }
}

export interface DonutParams {
  direction: TurnDirection;
  forwards: boolean;
  fastSpeed: number;
  slowSpeed: number;
  earlyExitRange: number;
  kP?: number;
  kD?: number;
  exitHold?: number;
}

const DONUT_HOLD_RATE = 20;

const DONUT_TICK = 0.01;

const DONUT_DRIVE_GAIN = 24;
const DONUT_STATIC_SPIN = 55;
const DONUT_STATIC_SHARE = 0.75;
const DONUT_KINETIC_SHARE = 0.8;
const DONUT_DRIVE_DELAY = 0.03;

export class Donut extends TurnMotion {
  private clock = 0;
  private nextTick = 0;
  private lastTickAt: number | null = null;
  private lastRead = 0;
  private readonly errors: { t: number; e: number }[] = [];
  private readonly spins: { t: number; s: number }[] = [];
  private holdFrom: number | null = null;

  constructor(
    readonly heading: number,
    timeoutMs: number,
    readonly donut: DonutParams,
  ) {
    super(timeoutMs, {
      direction: donut.direction,
      maxSpeed: (donut.fastSpeed + donut.slowSpeed) / 2,
      minSpeed: 0,
      earlyExitRange: donut.earlyExitRange,
    });
  }

  protected targetHeading(): number {
    return this.heading;
  }

  /** A donut ends as soon as it is within earlyExitRange. */
  protected override earlyExit(): number | null {
    return this.donut.earlyExitRange > 0 ? this.donut.earlyExitRange : null;
  }

  /**
   * With its own kP and an exitHold, it keeps its PID (and the push into the goal) running past the exit: from the first
   * step inside it, until it turns under DONUT_HOLD_RATE or exitHold ms have gone by, wherever the error is by then.
   */
  protected override exitReached(inRange: boolean, state: DriveState): boolean {
    const hold = this.donut.exitHold ?? 0;
    if (!((this.donut.kP ?? 0) > 0) || !(hold > 0)) return inRange;
    if (this.holdFrom == null) {
      if (!inRange) return false;
      this.holdFrom = this.clock;
    }
    return Math.abs(state.w) < DONUT_HOLD_RATE || this.clock - this.holdFrom >= hold / 1000 - 1e-9;
  }

  /** The donut's turn rate, scaled by how hard the wheels are driven. */
  protected override rateCap(robot: RobotConfig): number {
    const rate = robot.donutRate ?? robot.maxTurnRate * speedFraction((this.donut.fastSpeed + this.donut.slowSpeed) / 2);
    return Math.max(1, rate * ((this.donut.fastSpeed + this.donut.slowSpeed) / 175));
  }

  /** Updates the donut's spin: its own PD when kP is set, otherwise the plain turn model. */
  protected override updateRate(state: DriveState, error: number, dt: number, robot: RobotConfig): void {
    const kP = this.donut.kP ?? 0;
    const maxSpin = (this.donut.fastSpeed + this.donut.slowSpeed) / 2;
    if (!(kP > 0) || !(maxSpin > 0)) {
      super.updateRate(state, error, dt, robot);
      return;
    }

    const now = this.clock;
    this.errors.push({ t: now, e: error });
    if (now >= this.nextTick - 1e-9) {
      const read = this.errorAt(now - DONUT_TICK);
      const ticks = this.lastTickAt == null ? 1 : Math.max(1e-6, now - this.lastTickAt) / DONUT_TICK;
      const derivative = (read - this.lastRead) / ticks;
      this.spins.push({ t: now, s: clamp(kP * read + (this.donut.kD ?? 0) * derivative, -maxSpin, maxSpin) });
      this.lastRead = read;
      this.lastTickAt = this.clock;
      this.nextTick += DONUT_TICK;
      if (this.nextTick <= this.clock) this.nextTick = this.clock + DONUT_TICK;
      const nextRead = this.nextTick - DONUT_TICK - 1e-9;
      while (this.errors.length > 1 && this.errors[1].t <= nextRead) this.errors.shift();
    }
    this.clock += dt;
    const answered = now - DONUT_DRIVE_DELAY + 1e-9;
    while (this.spins.length > 1 && this.spins[1].t <= answered) this.spins.shift();

    const cap = this.rateCap(robot);
    const stuck = Math.min(DONUT_STATIC_SPIN, DONUT_STATIC_SHARE * maxSpin);
    const friction = DONUT_KINETIC_SHARE * stuck;
    const damping = (DONUT_DRIVE_GAIN * (maxSpin - friction)) / cap;
    const s = this.spins[0].s;
    const w = state.w;
    const wanted = Math.sign(s) * cap * clamp((Math.abs(s) - friction) / (maxSpin - friction), 0, 1);
    if (w === 0 && Math.abs(s) <= stuck) return;
    if (Math.abs(wanted) > Math.abs(w) && Math.sign(wanted) === Math.sign(w || wanted)) {
      state.w = Math.sign(wanted) * Math.min(Math.abs(wanted), Math.abs(w) + robot.turnAcceleration * dt);
      return;
    }
    const next = w + (DONUT_DRIVE_GAIN * s - damping * w - DONUT_DRIVE_GAIN * friction * Math.sign(w)) * dt;
    state.w = Math.sign(next) !== Math.sign(w) && Math.abs(s) <= stuck ? 0 : next;
  }

  /** The error the donut had t s into it (linear between steps; its first before it started). */
  private errorAt(t: number): number {
    const h = this.errors;
    if (t <= h[0].t) return h[0].e;
    for (let k = h.length - 1; k > 0; k--) {
      const a = h[k - 1];
      if (a.t <= t) {
        const b = h[k];
        return a.e + ((b.e - a.e) * (t - a.t)) / (b.t - a.t || 1);
      }
    }
    return h[h.length - 1].e;
  }

  protected override rotate(state: DriveState, dt: number, robot: RobotConfig): void {
    const reach = (this.donut.forwards ? 1 : -1) * (robot.goalOffset ?? robot.length / 2 + 1);
    const pivot = add(state.pose, scale(forward(state.pose.theta), reach));
    state.pose.theta += state.w * dt;
    const center = sub(pivot, scale(forward(state.pose.theta), reach));
    state.pose.x = center.x;
    state.pose.y = center.y;
    state.v = 0;
  }
}
