/** What a point does with its heading. */
export type HeadingAction =
  | 'pose'
  | 'turn'
  | 'donut';

export type TurnDirection = 'auto' | 'cw' | 'ccw';

/** LemLib settings. Unset (null/undefined) = the path's default, then LemLib's. */
export interface MoveParams {
  timeout?: number | null;
  reverse?: boolean | null;
  maxSpeed?: number | null;
  minSpeed?: number | null;
  earlyExitRange?: number | null;
  turnTimeout?: number | null;
  turnDirection?: TurnDirection | null;
  donutFast?: number | null;
  donutSlow?: number | null;
  donutBehind?: boolean | null;
  donutMinInner?: number | null;
  donutStallInner?: number | null;
  donutKP?: number | null;
  donutKD?: number | null;
  donutExitHold?: number | null;
  donutExit?: number | null;
  slowdown?: number | null;
  slowSpeed?: number | null;
  goalReset?: boolean | null;
  goalSettle?: number | null;
  reseat?: boolean | null;
  goalHold?: number | null;
  aimDx?: number | null;
  aimDy?: number | null;
  aimRight?: number | null;
  aimAhead?: number | null;
  pinPush?: number | null;
  pinPushMs?: number | null;
  wait?: number | null;
}

/** A mechanism action at a point: score at a goal, pick up at a loader or pin, home, or start with the preload. */
export type MechKind = 'score' | 'pickup' | 'home' | 'start';

/** How a score raises the mechanism: while driving, swinging first, or only once at the goal. */
export type MechRaise = 'drive' | 'swingFirst' | 'atGoal';

export interface MechAction {
  kind: MechKind;
  level?: number | null;
  tier?: 0 | 1 | 2 | null;
  raise?: MechRaise | null;
  homeAfter?: boolean | null;
  timeout?: number | null;
  waitHome?: boolean | null;
}

export interface PathPoint {
  x: number;
  y: number;
  theta?: number | null;
  action?: HeadingAction | null;
  note?: string | null;
  mech?: MechAction | null;
  target?: string | null;
  faceNext?: boolean | null;
  params?: MoveParams | null;
}

export interface PathDefinition {
  points: PathPoint[];
  params: MoveParams | null;
  resetPose?: boolean | null;
}

export interface AutonStep {
  path: string;
  rotate?: boolean | null;
}

export interface AutonDefinition {
  steps: AutonStep[];
  skills?: boolean | null;
}

export interface Library {
  paths: Record<string, PathDefinition>;
  autons: Record<string, AutonDefinition>;
}

export const FIELD_SIZE = 144;
export { NAME_RE } from './names';

export const DEFAULTS = {
  timeout: 2000,
  turnTimeout: 1000,
  maxSpeed: 127,
  minSpeed: 0,
  earlyExitRange: 0,
  donutFast: 127,
  donutSlow: 25,
  donutMinInner: 0,
  slowSpeed: 50,
} as const;
