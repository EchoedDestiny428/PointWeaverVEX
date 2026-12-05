import type { RobotConfig } from "../../robot/config";
import { approach, approachSpeed, integrate, speedFraction, type DriveState } from "../kinematics";
import type { Motion, MotionStatus } from "./types";

export const PUSH_POWER = 40;
export const PUSH_TIMEOUT_MS = 500;
export const PUSH_MIN_MS = 80;
export const PUSH_STILL_MS = 60;
export const PUSH_STILL_SPEED = 1;
export const GOAL_PUSH_STILL_SPEED = 2;

/** The push into a goal before a goal reset, until the robot stops moving or the push times out. */
export class PushMotion implements Motion {
  readonly keepsMoving = false;
  readonly linear = true;
  traveled = 0;
  private elapsed = 0;
  private still = 0;
  private last: { x: number; y: number } | null = null;

  constructor(
    readonly timeoutMs: number,
    private readonly power: number,
    private readonly direction: 1 | -1,
    private readonly stillSpeed: number = PUSH_STILL_SPEED,
  ) {}

  step(state: DriveState, dt: number, robot: RobotConfig): MotionStatus {
    const p = state.pose;
    if (this.last && this.elapsed * 1000 >= PUSH_MIN_MS - 1e-6) {
      const speed = Math.hypot(p.x - this.last.x, p.y - this.last.y) / dt;
      this.still = speed < this.stillSpeed ? this.still + dt : 0;
      if (this.still * 1000 >= PUSH_STILL_MS - 1e-6) return "done";
    }
    this.last = { x: p.x, y: p.y };
    this.elapsed += dt;
    state.v = approachSpeed(state.v, this.direction * speedFraction(this.power) * robot.maxSpeed, robot, dt);
    state.w = approach(state.w, 0, robot.turnAcceleration * dt);
    integrate(state, dt);
    this.traveled += Math.abs(state.v) * dt;
    return "running";
  }
}
