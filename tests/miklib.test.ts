import { describe, expect, it } from 'vitest';
import { autonCode, pathCode, STANDARD_FRAME, type CodeOptions } from '../src/editor/codegen';
import { toMikLib } from '../src/editor/miklib';
import type { AutonDefinition, PathDefinition } from '../src/editor/types';

const opts: CodeOptions = { clawOffset: 6.3, goalOffset: 7.5 };

const path = (points: PathDefinition['points'], extra: Partial<PathDefinition> = {}): PathDefinition => ({
  points,
  params: null,
  ...extra,
});

const score = path([
  { x: 18, y: 72, theta: 0 },
  { x: 48, y: 72, theta: null },
  { x: 48, y: 48, theta: -90, params: { reverse: true, maxSpeed: 90, earlyExitRange: 4 } },
  { x: 36, y: 40, theta: 180, action: 'turn', params: { turnTimeout: 800, turnDirection: 'cw' } },
  { x: 48, y: 24, target: 'goal-blue-3', theta: 90, action: 'donut', params: { donutFast: 110, donutSlow: 40, reverse: true } },
], { params: { timeout: 1500 } });

describe('standard frame', () => {
  it('puts the origin at the field centre and turns headings to compass ones', () => {
    expect(STANDARD_FRAME({ x: 72, y: 72, theta: 0 })).toEqual({ x: 0, y: 0, theta: 90 });
    expect(STANDARD_FRAME({ x: 144, y: 0, theta: 90 })).toEqual({ x: 72, y: -72, theta: 180 });
  });

  it('keeps driving forward consistent with compass headings: a step ahead is along (sin h, cos h)', () => {
    for (const theta of [0, 30, 90, 135, -60]) {
      const h = (theta * Math.PI) / 180;
      const from = { x: 50, y: 60, theta };
      const ahead = { x: from.x + 10 * Math.cos(h), y: from.y - 10 * Math.sin(h), theta };
      const a = STANDARD_FRAME(from);
      const b = STANDARD_FRAME(ahead);
      const hc = (a.theta * Math.PI) / 180;
      expect(b.x - a.x).toBeCloseTo(10 * Math.sin(hc));
      expect(b.y - a.y).toBeCloseTo(10 * Math.cos(hc));
    }
  });

  it('writes a path in the standard frame', () => {
    const code = pathCode('Score', score, { ...opts, frame: 'standard' });
    expect(code).toContain('// Standard frame: (0, 0) is the field\'s centre');
    expect(code).toContain('    chassis.moveToPoint(-24, 0, 1500);');
    expect(code).toContain('    chassis.moveToPose(-24, -24, 0, 1500, {.forwards = false, .maxSpeed = 90, .earlyExitRange = 4});');
    expect(code).toContain('    chassis.turnToHeading(-90, 800, {.direction = lemlib::AngularDirection::CW_CLOCKWISE});');
    expect(code).toContain('    chassis.setPoseFromGoal(-24, -48, {.distance = 7.5});');
    expect(code).toContain('    chassis.donut(180, 1000,');
  });

  it("sets an auton's start pose in the standard frame, and keeps 4253Z's frame when asked", () => {
    const auton: AutonDefinition = { steps: [{ path: 'Score' }] };
    expect(autonCode('a', auton, { Score: score }, { ...opts, frame: 'standard' })).toContain('    chassis.setPose(-54, 0, 90);');
    expect(autonCode('a', auton, { Score: score }, { ...opts, frame: '4253z' })).toContain('    chassis.setPose(18, 72, 0);');
    expect(autonCode('a', auton, { Score: score }, opts)).toContain("// 4253Z's frame");
  });
});

describe('mikLib output', () => {
  it('writes each call as its mikLib equivalent, in the standard frame', () => {
    const code = pathCode('Score', score, { ...opts, library: 'miklib', frame: '4253z' });
    expect(code).toContain('// Written for mikLib (VEXcode).');
    expect(code).toContain('    chassis.drive_to_point(-24, 0, {.direction = vex::directionType::fwd, .timeout = 1500});');
    expect(code).toContain(
      '    chassis.drive_to_pose(-24, -24, 0, {.direction = vex::directionType::rev, .max_voltage = 8.5, .exit_error = 4, .timeout = 1500});',
    );
    expect(code).toContain('    chassis.turn_to_angle(-90, {.direction = mik::turn_direction::cw, .timeout = 800});');
    expect(code).toContain('    chassis.drive_to_point(-24, -48, {.direction = vex::directionType::rev, .timeout = 1500}); // blue goal 3');
    expect(code).toContain('    chassis.wait();');
    expect(code).toContain(
      '    { float h = to_rad(chassis.get_absolute_heading()); chassis.set_coordinates(-24 + 7.5 * sin(h), -48 + 7.5 * cos(h), chassis.get_absolute_heading()); }',
    );
    expect(code).toContain('    chassis.turn_to_angle(180, {.timeout = 1000}); // donut: mikLib has no orbit turn, so it turns in place');
    expect(code).not.toMatch(/moveToPoint|moveToPose|turnToHeading|setPoseFromGoal|lemlib::/);
  });

  it('lets a motion run on (.wait = false) only when something runs alongside it, and waits before the next motion', () => {
    const out = toMikLib([
      'void p() {',
      '    chassis.moveToPoint(0, 24, 1000);',
      '    pros::delay(200);',
      '    chassis.turnToHeading(90, 800);',
      '    chassis.moveToPoint(24, 24, 1000, {.minSpeed = 1, .earlyExitRange = 2});',
      '    chassis.waitUntil(6);',
      '    chassis.cancelMotion();',
      '    chassis.moveToPoint(24, 24, 600, {.maxSpeed = 40});',
      '    intake::spin(127);',
      '}',
    ].join('\n'));
    expect(out.split('\n')).toEqual([
      'void p() {',
      '    chassis.drive_to_point(0, 24, {.direction = vex::directionType::fwd, .timeout = 1000, .wait = false});',
      '    wait(200, msec);',
      '    chassis.wait();',
      '    chassis.turn_to_angle(90, {.timeout = 800});',
      '    chassis.drive_to_point(24, 24, {.direction = vex::directionType::fwd, .min_voltage = 0.09, .exit_error = 2, .timeout = 1000, .wait = false});',
      '    chassis.wait_until(6);',
      '    chassis.cancel_motion();',
      '    chassis.drive_to_point(24, 24, {.direction = vex::directionType::fwd, .max_voltage = 3.78, .timeout = 600, .wait = false});',
      '    intake::spin(127);',
      '    chassis.wait();',
      '}',
    ]);
  });

  it('turns to face a point with its back by turning 180 past it, and pushes for a fixed time', () => {
    const out = toMikLib([
      'void p() {',
      '    chassis.turnToPoint(10, 20, 700, {.forwards = false, .direction = lemlib::AngularDirection::CCW_COUNTERCLOCKWISE});',
      '    chassis.pushUntilStopped(true, 45, 600);',
      '    chassis.setPoseFromGoal(0, 0, {.forwards = true, .distance = 7});',
      '}',
    ].join('\n'));
    expect(out).toContain('chassis.turn_to_point(10, 20, {.direction = mik::turn_direction::ccw, .angle_offset = 180, .timeout = 700});');
    expect(out).toContain('    chassis.drive_with_voltage(4.25, 4.25); // push for a fixed time (mikLib has no push until stopped)\n    wait(600, msec);\n    chassis.stop_drive(vex::brakeType::hold);');
    expect(out).toContain('chassis.set_coordinates(0 - 7 * sin(h), 0 - 7 * cos(h), chassis.get_absolute_heading());');
  });

  it('leaves calls it has no mikLib version of, and comments, as they are', () => {
    const out = toMikLib('void p() {\n    // hi\n    macros::home();\n    telemetry::mark(1001);\n}');
    expect(out).toBe('void p() {\n    // hi\n    macros::home();\n    telemetry::mark(1001);\n}');
  });
});
