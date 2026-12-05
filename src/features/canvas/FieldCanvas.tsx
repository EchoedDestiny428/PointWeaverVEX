import { useEffect, useRef } from 'react';
import type { PathDefinition } from '../../editor/types';
import { FIELD_SIZE } from '../../editor/types';
import type { HistoryMode } from '../../hooks/useLibrary';
import type { Playback } from '../../hooks/usePlayback';
import type { Theme } from '../../hooks/useTheme';
import type { RobotConfig } from '../../robot/config';
import { poseAt, type Ghost, type GhostPose } from '../../editor/ghost';
import { speedColor, speedStops } from '../../utils/speedColor';
import {
  actionOf, arrivals, clampToField, donutAt, headingVector, insertPoint, offsetPoints, removePoint, resolveParams, restOf,
  round1, shownHeading, startOf, updatePoint, updatePointParams, wrapDeg, type Arrival, type PointStart,
} from '../../editor/pathOps';
import { TARGETS, currentField, targetById, type Target } from '../../editor/targets';
import { LEAD_IN_GAP } from '../../editor/codegen';
import { mechBadge } from '../../editor/mech';
import { drawField } from './fieldArt';

/** Another path of the auton, drawn under (or, in the auton view, as) the paths you see. */
export interface StepPath {
  step: number;
  def: PathDefinition;
}

/** A robot run from an SD-card log, drawn over the ghost. */
export interface LogOverlay {
  track: Ghost;
  marks: { x: number; y: number; kind: 'stall' | 'skipped' }[];
  ghostTime: ((t: number) => number) | null;
}

interface Props {
  path: PathDefinition | null;
  steps: StepPath[];
  activeStep: number | null;
  hoverStep: number | null;
  onHoverStep: (k: number | null) => void;
  onPickStep: (k: number) => void;
  selectedIndex: number | null;
  selection: number[];
  hoverIndex: number | null;
  onSelect: (i: number | null) => void;
  onSelectMany: (indices: number[]) => void;
  onHover: (i: number | null) => void;
  update: (def: PathDefinition, mode?: HistoryMode) => void;
  checkpoint: () => void;
  playback: Playback;
  timeouts: number[];
  fitToken: number;
  theme: Theme;
  robot: RobotConfig;
  grid: boolean;
  speedColors: boolean;
  emptyHint: string;
  log?: LogOverlay | null;
}

const R_POINT = 5.5;
const R_TRANS = 4;
const HEADING_LEN = 24;
const HIT_POINT = 10;
const HIT_TIP = 8;
const HIT_LINE = 6;
const FIT_MARGIN = 30;
const FIT_BOTTOM = 76;
const HIT_TRAIL = 6;
const SPEED_LEVELS = 48;
const SNAP_PX = 14;
const ALIGN_PX = 8;
const HIT_SLOW = 7;

const makePalette = (day: boolean) => {
  const a = (o: number) => (day ? `rgba(0,0,0,${o})` : `rgba(255,255,255,${o})`);
  return {
    bg: day ? '#ffffff' : '#000000',
    fg: day ? '#000000' : '#ffffff',
    grid: a(day ? 0.05 : 0.04),
    path: a(0.92),
    context: a(0.32),
    contextHot: a(0.75),
    ghostTrail: a(0.5),
    ghostFill: a(0.12),
    ring: a(0.3),
    ringSelected: a(0.65),
    halo: a(0.1),
    haloSelected: a(0.16),
    label: a(0.5),
    muted: a(0.6),
    start: a(0.3),
    startReset: a(0.75),
    glow: day ? '217,154,0' : '255,207,77',
    slow: day ? '#c77d00' : '#ffcf4d',
    hit: day ? '#d93036' : '#e5484d',
    hitFill: day ? 'rgba(217,48,54,0.18)' : 'rgba(229,72,77,0.22)',
    log: day ? '#1769d1' : '#4da3ff',
    logFill: day ? 'rgba(23,105,209,0.14)' : 'rgba(77,163,255,0.18)',
  };
};
const PALETTES = { night: makePalette(false), day: makePalette(true) };

type View = { scale: number; ox: number; oy: number };
type Drag =
  | { kind: 'point'; index: number; mode: 'position' | 'heading'; moved: boolean }
  | { kind: 'slow'; index: number; moved: boolean }
  | { kind: 'group'; wx: number; wy: number; start: PointStart[]; clicked: number; moved: boolean }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; moved: boolean }
  | { kind: 'pan'; x: number; y: number; moved: boolean; deselect: boolean; pick: number | null };
type Hit = { index: number; mode: 'position' | 'heading' } | null;

/** Screen direction of a heading (0 = +X, clockwise; screen y points down, so it's just cos/sin). */
const dir = (theta: number): [number, number] => {
  const r = (theta * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r)];
};

const distToSegment = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

export function FieldCanvas(props: Props) {
  const { fitToken } = props;
  const C = PALETTES[props.theme];
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  const view = useRef<View>({ scale: 4, ox: 0, oy: 0 });
  const fitted = useRef(true);
  const drag = useRef<Drag | null>(null);
  const cursor = useRef<{ sx: number; sy: number; wx: number; wy: number } | null>(null);
  const hoveredTrail = useRef<{ speed: number; t: number; sx: number; sy: number } | null>(null);
  const snapHot = useRef<string | null>(null);
  const snapLines = useRef<{ x: number | null; y: number | null } | null>(null);
  const dirty = useRef(true);
  const latest = useRef(props);
  latest.current = props;

  const toScreen = (x: number, y: number): [number, number] => {
    const v = view.current;
    return [v.ox + x * v.scale, v.oy - y * v.scale];
  };
  const toWorld = (sx: number, sy: number) => {
    const v = view.current;
    return { x: (sx - v.ox) / v.scale, y: (v.oy - sy) / v.scale };
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };

  const fit = () => {
    const { w, h } = size.current;
    if (!w || !h) return;
    const aw = w - FIT_MARGIN * 2;
    const ah = h - FIT_MARGIN - FIT_BOTTOM;
    const scale = Math.max(0.5, Math.min(aw / FIELD_SIZE, ah / FIELD_SIZE));
    const ox = FIT_MARGIN + (aw - FIELD_SIZE * scale) / 2;
    const top = FIT_MARGIN + (ah - FIELD_SIZE * scale) / 2;
    view.current = { scale, ox, oy: top + FIELD_SIZE * scale };
    fitted.current = true;
    dirty.current = true;
  };

  useEffect(() => {
    const el = containerRef.current!;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const dpr = window.devicePixelRatio || 1;
      size.current = { w: width, h: height, dpr };
      const c = canvasRef.current!;
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
      if (fitted.current) fit();
      drawRef.current();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    fit();
  }, [fitToken]);

  useEffect(() => {
    dirty.current = true;
  });

  const hitTest = (sx: number, sy: number): Hit => {
    const path = latest.current.path;
    const pts = path?.points ?? [];
    const arr = path ? arrivalsOf(path) : [];
    const selected = latest.current.selection.filter(i => i < pts.length);
    const order = [...selected, ...pts.map((_, i) => i).reverse().filter(i => !selected.includes(i))];
    for (const i of order) {
      const p = pts[i];
      const [px, py] = toScreen(p.x, p.y);
      const heading = shownHeading(p, arr[i], i);
      if (heading != null) {
        const [dx, dy] = dir(heading);
        if (Math.hypot(sx - (px + dx * HEADING_LEN), sy - (py + dy * HEADING_LEN)) < HIT_TIP) {
          return { index: i, mode: 'heading' };
        }
      }
      if (Math.hypot(sx - px, sy - py) < HIT_POINT) return { index: i, mode: 'position' };
    }
    return null;
  };

  /** Where the robot's centre goes for each point (claw spots stop short of the point). */
  const arrivalsOf = (def: PathDefinition): Arrival[] => arrivals(def, latest.current.robot);

  /** The robot's centre along a path as screen points, with each goal reset drawn as a jump. */
  const traceOf = (arr: Arrival[]) => {
    const line: { x: number; y: number; move: boolean }[] = [];
    const jumps: [[number, number], [number, number]][] = [];
    arr.forEach((a, i) => {
      const [sx, sy] = toScreen(a.x, a.y);
      line.push({ x: sx, y: sy, move: i === 0 });
      if (a.rest) {
        const [rx, ry] = toScreen(a.rest.x, a.rest.y);
        jumps.push([[sx, sy], [rx, ry]]);
        line.push({ x: rx, y: ry, move: true });
      }
      if (a.donut) {
        const n = Math.max(2, Math.ceil(Math.abs(a.donut.sweep) / 6));
        for (let k = 1; k <= n; k++) {
          const c = donutAt(a.donut, k / n);
          const [cx, cy] = toScreen(c.x, c.y);
          line.push({ x: cx, y: cy, move: false });
        }
      }
    });
    return { line, jumps };
  };

  const strokeTrace = (ctx: CanvasRenderingContext2D, line: { x: number; y: number; move: boolean }[]) => {
    ctx.beginPath();
    for (const p of line) {
      if (p.move) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  };

  /** A goal reset: a thin dashed hop from the goal's centre to where the robot really is, and a small ring there. */
  const drawJumps = (ctx: CanvasRenderingContext2D, jumps: [[number, number], [number, number]][], color: string) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    for (const [[ax, ay], [bx, by]] of jumps) {
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(bx, by, 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  };

  /** The goal, pin or loader closest to a screen spot, if it's close enough to snap to. */
  const nearestTarget = (sx: number, sy: number): Target | null => {
    let best: Target | null = null;
    let bestD = SNAP_PX;
    for (const t of TARGETS) {
      const [tx, ty] = toScreen(t.x, t.y);
      const d = Math.hypot(sx - tx, sy - ty);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    return best;
  };

  /**
   * The x and/or y of the goal or loader a dragged point lines up with: the closest within ALIGN_PX on screen, each
   * axis on its own (pins aren't lined up with). Null when it's near none.
   */
  const alignTo = (x: number, y: number): { x: number | null; y: number | null } | null => {
    const near = ALIGN_PX / view.current.scale;
    let ax: number | null = null;
    let ay: number | null = null;
    let dx = near;
    let dy = near;
    for (const t of TARGETS) {
      if (t.kind === 'pin') continue;
      if (Math.abs(x - t.x) < dx) {
        dx = Math.abs(x - t.x);
        ax = t.x;
      }
      if (Math.abs(y - t.y) < dy) {
        dy = Math.abs(y - t.y);
        ay = t.y;
      }
    }
    return ax == null && ay == null ? null : { x: ax, y: ay };
  };

  /** Where a slowdown starts on the way into point i (screen), or null if it has none. */
  const slowMarker = (def: PathDefinition, arr: Arrival[], i: number): [number, number] | null => {
    const frac = resolveParams(def.params, def.points[i]?.params).slowdown;
    if (!(frac > 0) || i < 1 || !arr[i]) return null;
    const a = restOf(arr[i - 1]);
    const b = arr[i];
    return toScreen(b.x + (a.x - b.x) * frac, b.y + (a.y - b.y) * frac);
  };

  const slowHit = (sx: number, sy: number): number | null => {
    const path = latest.current.path;
    if (!path) return null;
    const arr = arrivalsOf(path);
    for (let i = 1; i < path.points.length; i++) {
      const m = slowMarker(path, arr, i);
      if (m && Math.hypot(sx - m[0], sy - m[1]) < HIT_SLOW) return i;
    }
    return null;
  };

  /** The auton step whose path runs under the cursor (not the one being edited). */
  const stepHit = (sx: number, sy: number): number | null => {
    const { steps, activeStep } = latest.current;
    let best: number | null = null;
    let bestD = HIT_LINE;
    for (const s of steps) {
      if (s.step === activeStep) continue;
      const pts = traceOf(arrivalsOf(s.def)).line;
      for (let i = 0; i < pts.length; i++) {
        const d = pts[i].move
          ? Math.hypot(sx - pts[i].x, sy - pts[i].y)
          : distToSegment(sx, sy, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
        if (d < bestD) {
          bestD = d;
          best = s.step;
        }
      }
    }
    return best;
  };

  const draw = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { w, h, dpr } = size.current;
    const { path, selection, hoverIndex, playback, grid, theme, steps } = latest.current;
    const v = view.current;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    drawField(ctx, toScreen, v.scale, theme, currentField());
    const [fx, fy] = toScreen(0, FIELD_SIZE);
    const fs = FIELD_SIZE * v.scale;

    if (grid) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = C.grid;
      ctx.beginPath();
      for (let d = 6; d < FIELD_SIZE; d += 6) {
        if (d % 24 === 0) continue;
        const sx = Math.round(fx + d * v.scale) + 0.5;
        ctx.moveTo(sx, fy);
        ctx.lineTo(sx, fy + fs);
        const sy = Math.round(fy + fs - d * v.scale) + 0.5;
        ctx.moveTo(fx, sy);
        ctx.lineTo(fx + fs, sy);
      }
      ctx.stroke();
    }

    drawRulers(ctx, fx, fy, fs);

    hoveredTrail.current = null;
    if (path) drawTargets(ctx);
    if (path) drawSnapLines(ctx);
    drawSteps(ctx, steps);
    if (path) drawPath(ctx, path, selection, hoverIndex);
    const log = latest.current.log;
    if (log) drawLogTrail(ctx, log);
    drawGhost(ctx, playback);
    if (log) drawLogRobot(ctx, log, playback);
    if (path) drawDragFootprint(ctx, path);
    if (latest.current.speedColors && playback.ghost.poses.length > 1) drawSpeedLegend(ctx);
    drawTooltips(ctx);

    const d = drag.current;
    if (d?.kind === 'box' && d.moved) {
      const bx = Math.min(d.x0, d.x1);
      const by = Math.min(d.y0, d.y1);
      const bw = Math.abs(d.x1 - d.x0);
      const bh = Math.abs(d.y1 - d.y0);
      ctx.fillStyle = C.halo;
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = C.muted;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(Math.round(bx) + 0.5, Math.round(by) + 0.5, Math.round(bw), Math.round(bh));
      ctx.setLineDash([]);
    }

    const c = cursor.current;
    if (c && c.wx >= 0 && c.wx <= FIELD_SIZE && c.wy >= 0 && c.wy <= FIELD_SIZE) {
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.fillStyle = C.label;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(`x ${c.wx.toFixed(1)}   y ${c.wy.toFixed(1)}`, 14, h - 14);
    }
  };

  /** Inch ticks just outside the bottom (x) and left (y) edges: a label every tile, a tick every 6 in. */
  const drawRulers = (ctx: CanvasRenderingContext2D, fx: number, fy: number, fs: number) => {
    const scale = view.current.scale;
    const bottom = fy + fs;
    const marks = Array.from({ length: FIELD_SIZE / 6 + 1 }, (_, i) => i * 6);
    ctx.strokeStyle = C.label;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const m of marks) {
      const major = m % 24 === 0;
      const sx = Math.round(fx + m * scale) + 0.5;
      ctx.moveTo(sx, bottom + 4);
      ctx.lineTo(sx, bottom + (major ? 10 : 7));
      const sy = Math.round(bottom - m * scale) + 0.5;
      ctx.moveTo(fx - 4, sy);
      ctx.lineTo(fx - (major ? 10 : 7), sy);
    }
    ctx.stroke();

    ctx.fillStyle = C.label;
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const m of marks) if (m % 24 === 0) ctx.fillText(String(m), Math.round(fx + m * scale), bottom + 12);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const m of marks) if (m % 24 === 0) ctx.fillText(String(m), fx - 12, Math.round(bottom - m * scale));
  };

  /** ghost = the playing robot; otherwise a start footprint (solid when the pose is set there) */
  const drawRobot = (ctx: CanvasRenderingContext2D, x: number, y: number, thetaDeg: number, ghost: boolean, reset = false) => {
    const v = view.current;
    const [sx, sy] = toScreen(x, y);
    const { robot } = latest.current;
    const L = robot.length * v.scale;
    const W = robot.width * v.scale;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate((thetaDeg * Math.PI) / 180);
    ctx.lineWidth = 1.25;
    if (ghost) {
      ctx.fillStyle = C.ghostFill;
      ctx.strokeStyle = C.fg;
      ctx.fillRect(-L / 2, -W / 2, L, W);
    } else {
      ctx.strokeStyle = reset ? C.startReset : C.start;
      if (!reset) ctx.setLineDash([3, 3]);
    }
    ctx.strokeRect(-L / 2, -W / 2, L, W);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(L / 2, 0);
    ctx.stroke();
    ctx.restore();
  };

  /** The auton's paths: every step in the auton view (the hovered one bright), faint context while editing one. */
  const drawSteps = (ctx: CanvasRenderingContext2D, steps: StepPath[]) => {
    const { activeStep, hoverStep, path } = latest.current;
    const autonView = !path;
    ctx.font = '600 10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (autonView && steps[0]?.def.points.length) {
      const a0 = startOf(arrivalsOf(steps[0].def)[0]);
      drawRobot(ctx, a0.x, a0.y, a0.theta, false, true);
    }
    let end: { x: number; y: number } | null = null;
    for (const s of steps) {
      const arr = arrivalsOf(s.def);
      const start = arr.length ? startOf(arr[0]) : null;
      if (end && start && !s.def.resetPose && Math.hypot(start.x - end.x, start.y - end.y) > LEAD_IN_GAP) {
        const hot = s.step === hoverStep;
        ctx.strokeStyle = s.step === activeStep ? C.path : autonView ? (hot ? C.fg : C.muted) : hot ? C.contextHot : C.context;
        ctx.lineWidth = autonView ? (hot ? 2.25 : 1.5) : 1.25;
        ctx.setLineDash([6, 4]);
        const [ax, ay] = toScreen(end.x, end.y);
        const [bx, by] = toScreen(arr[0].x, arr[0].y);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (arr.length) end = restOf(arr[arr.length - 1]);
    }
    for (const s of steps) {
      if (s.step === activeStep) continue;
      const arr = arrivalsOf(s.def);
      const pts = arr.map((a, i) => ({ ...a, theta: shownHeading(s.def.points[i], a, i) }));
      if (!pts.length) continue;
      const hot = s.step === hoverStep;
      const color = autonView ? (hot ? C.fg : C.muted) : hot ? C.contextHot : C.context;
      ctx.strokeStyle = color;
      ctx.lineWidth = autonView ? (hot ? 2.25 : 1.5) : 1.25;
      if (!autonView) ctx.setLineDash([5, 4]);
      const trace = traceOf(arr);
      strokeTrace(ctx, trace.line);
      ctx.setLineDash([]);
      drawJumps(ctx, trace.jumps, color);
      if (!autonView) continue;
      ctx.fillStyle = C.bg;
      for (let i = 1; i < pts.length; i++) {
        const [sx, sy] = toScreen(pts[i].x, pts[i].y);
        ctx.beginPath();
        ctx.arc(sx, sy, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (pts[i].theta != null) {
          const [dx, dy] = dir(pts[i].theta!);
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + dx * 12, sy + dy * 12);
          ctx.stroke();
        }
      }
      const [bx, by] = toScreen(pts[0].x, pts[0].y);
      ctx.fillStyle = hot ? C.fg : C.muted;
      ctx.beginPath();
      ctx.arc(bx, by, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = C.bg;
      ctx.fillText(String(s.step + 1), bx, by + 0.5);
      s.def.points.forEach((p, i) => {
        if (!p.mech) return;
        const [mx, my] = toScreen(pts[i].x, pts[i].y);
        drawMechPill(ctx, mechBadge(p.mech), mx, my, pts[i].theta, hot ? 'outline' : 'faint');
      });
    }
  };

  /** The plain ghost trail: dashed, under the path line, so corner cutting shows where the two split. */
  const drawGhostTrail = (ctx: CanvasRenderingContext2D, poses: GhostPose[], jumps: number[]) => {
    ctx.strokeStyle = C.ghostTrail;
    ctx.lineWidth = 1.75;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    poses.forEach((p, i) => {
      const [sx, sy] = toScreen(p.x, p.y);
      if (i === 0 || jumps.includes(i)) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    drawJumps(ctx, jumps.map(k => [toScreen(poses[k - 1].x, poses[k - 1].y), toScreen(poses[k].x, poses[k].y)]), C.ghostTrail);
  };

  /** Draws the ghost's trail, colored by its speed. */
  const drawSpeedTrail = (ctx: CanvasRenderingContext2D, poses: GhostPose[], jumps: number[]) => {
    const top = latest.current.robot.maxSpeed;
    const level = (speed: number) => Math.round(Math.min(1, speed / top) * (SPEED_LEVELS - 1));
    const pts = poses.map(p => toScreen(p.x, p.y));

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = C.bg;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    pts.forEach(([sx, sy], i) => (i === 0 || jumps.includes(i) ? ctx.moveTo(sx, sy) : ctx.lineTo(sx, sy)));
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.lineWidth = 2.5;
    let run = -1;
    for (let i = 1; i < pts.length; i++) {
      const lv = level(poses[i].speed);
      if (jumps.includes(i)) {
        if (run >= 0) ctx.stroke();
        run = -1;
        continue;
      }
      if (lv !== run) {
        if (run >= 0) ctx.stroke();
        run = lv;
        ctx.strokeStyle = speedColor(lv / (SPEED_LEVELS - 1), latest.current.theme);
        ctx.beginPath();
        ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
      }
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    drawJumps(ctx, jumps.map(k => [pts[k - 1], pts[k]]), C.ghostTrail);

    const c = cursor.current;
    if (!c || drag.current) return;
    let best = -1;
    let bestD = HIT_TRAIL;
    pts.forEach(([sx, sy], i) => {
      const d = Math.hypot(c.sx - sx, c.sy - sy);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best >= 0) hoveredTrail.current = { speed: poses[best].speed, t: poses[best].t, sx: pts[best][0], sy: pts[best][1] };
  };

  const drawGhost = (ctx: CanvasRenderingContext2D, playback: Playback) => {
    const poses = playback.ghost.poses;
    if (poses.length > 1) {
      if (latest.current.speedColors) drawSpeedTrail(ctx, poses, playback.ghost.jumps);
      else drawGhostTrail(ctx, poses, playback.ghost.jumps);
    }
    if (playback.state !== 'stopped') {
      const t = playback.timeRef.current;
      const sync = latest.current.log?.ghostTime;
      const pose = poseAt(playback.ghost, sync ? sync(t) : t);
      if (pose) drawRobot(ctx, pose.x, pose.y, pose.theta, true);
    }
  };

  /** The robot's run from a log: a solid line where its odometry had it, and where it stalled or skipped a reset. */
  const drawLogTrail = (ctx: CanvasRenderingContext2D, log: LogOverlay) => {
    const { poses, jumps } = log.track;
    if (poses.length > 1) {
      const pts = poses.map(p => toScreen(p.x, p.y));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = C.bg;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 4;
      ctx.beginPath();
      pts.forEach(([sx, sy], i) => (i === 0 || jumps.includes(i) ? ctx.moveTo(sx, sy) : ctx.lineTo(sx, sy)));
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = C.log;
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach(([sx, sy], i) => (i === 0 || jumps.includes(i) ? ctx.moveTo(sx, sy) : ctx.lineTo(sx, sy)));
      ctx.stroke();
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      drawJumps(ctx, jumps.map(k => [pts[k - 1], pts[k]]), C.log);
    }
    ctx.save();
    ctx.strokeStyle = C.hit;
    ctx.lineWidth = 2;
    for (const m of log.marks) {
      const [sx, sy] = toScreen(m.x, m.y);
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, Math.PI * 2);
      ctx.stroke();
      if (m.kind === 'stall') {
        ctx.beginPath();
        ctx.moveTo(sx - 4, sy - 4);
        ctx.lineTo(sx + 4, sy + 4);
        ctx.moveTo(sx + 4, sy - 4);
        ctx.lineTo(sx - 4, sy + 4);
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  /** The robot's footprint at the playback time, in the log's color. */
  const drawLogRobot = (ctx: CanvasRenderingContext2D, log: LogOverlay, playback: Playback) => {
    if (playback.state === 'stopped' || log.track.poses.length < 2) return;
    const t = playback.timeRef.current;
    if (t > log.track.duration + 0.5) return;
    const pose = poseAt(log.track, t);
    if (!pose) return;
    const v = view.current;
    const [sx, sy] = toScreen(pose.x, pose.y);
    const { robot } = latest.current;
    const L = robot.length * v.scale;
    const W = robot.width * v.scale;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate((pose.theta * Math.PI) / 180);
    ctx.lineWidth = 1.5;
    ctx.fillStyle = C.logFill;
    ctx.strokeStyle = C.log;
    ctx.fillRect(-L / 2, -W / 2, L, W);
    ctx.strokeRect(-L / 2, -W / 2, L, W);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(L / 2, 0);
    ctx.stroke();
    ctx.restore();
  };

  /** Top-right key for the trail colors: the ramp from stopped to the robot's top speed. */
  const drawSpeedLegend = (ctx: CanvasRenderingContext2D) => {
    const { w } = size.current;
    const top = latest.current.robot.maxSpeed;
    const barW = 72;
    const barH = 6;
    ctx.font = '10px Inter, system-ui, sans-serif';
    const right = `${Math.round(top)} in/s`;
    const rw = ctx.measureText(right).width;
    const lw = ctx.measureText('Speed').width;
    const zw = ctx.measureText('0').width;
    const boxW = 10 + lw + 8 + zw + 6 + barW + 6 + rw + 10;
    const bx = w - 14 - boxW;
    const by = 8;
    ctx.fillStyle = C.bg;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, 20, 5);
    ctx.fill();
    ctx.globalAlpha = 1;

    let x = bx + 10;
    const mid = by + 10.5;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.label;
    ctx.fillText('Speed', x, mid);
    x += lw + 8;
    ctx.fillText('0', x, mid);
    x += zw + 6;
    const grad = ctx.createLinearGradient(x, 0, x + barW, 0);
    const stops = speedStops(latest.current.theme);
    stops.forEach((hex, i) => grad.addColorStop(i / (stops.length - 1), hex));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(x, mid - barH / 2, barW, barH, 3);
    ctx.fill();
    x += barW + 6;
    ctx.fillStyle = C.label;
    ctx.fillText(right, x, mid);
  };

  /** A curved arrow around a point that turns (or donuts, dashed) to its heading after arriving. */
  const drawTurnMark = (ctx: CanvasRenderingContext2D, sx: number, sy: number, donut: boolean, color: string) => {
    const r = 11;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    if (donut) ctx.setLineDash([2.5, 2.5]);
    ctx.beginPath();
    ctx.arc(sx, sy, r, -Math.PI * 0.95, Math.PI * 0.45);
    ctx.stroke();
    ctx.setLineDash([]);
    const a = Math.PI * 0.45;
    const ex = sx + Math.cos(a) * r;
    const ey = sy + Math.sin(a) * r;
    ctx.beginPath();
    ctx.moveTo(ex - 3.5, ey - 1);
    ctx.lineTo(ex, ey);
    ctx.lineTo(ex + 1.2, ey - 3.6);
    ctx.stroke();
  };

  /** Draws a point's mechanism action badge beside it. */
  const drawMechPill = (
    ctx: CanvasRenderingContext2D, text: string, sx: number, sy: number, heading: number | null, tone: 'solid' | 'outline' | 'faint',
  ) => {
    ctx.save();
    ctx.font = '600 9px Inter, system-ui, sans-serif';
    const w = Math.max(13, ctx.measureText(text).width + 7);
    const h = 13;
    const corners: [number, number][] = [[1, -1], [-1, -1], [-1, 1]];
    let [cx, cy] = corners[0];
    if (heading != null) {
      const [dx, dy] = dir(heading);
      [cx, cy] = corners.reduce((best, c) => (c[0] * dx + c[1] * dy < best[0] * dx + best[1] * dy ? c : best));
    }
    const x = cx > 0 ? sx + 10 : sx - 10 - w;
    const y = cy < 0 ? sy - 9 - h : sy + 9;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 4);
    ctx.fillStyle = tone === 'solid' ? C.fg : C.bg;
    ctx.fill();
    if (tone !== 'solid') {
      ctx.strokeStyle = C.muted;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = tone === 'solid' ? C.bg : tone === 'outline' ? C.fg : C.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + h / 2 + 0.5);
    ctx.restore();
  };

  /** The goals, pins and loaders a point can snap to: soft glows, brighter while a point is dragged near one. */
  const drawTargets = (ctx: CanvasRenderingContext2D) => {
    const dragging = drag.current?.kind === 'point' && drag.current.mode === 'position';
    for (const t of TARGETS) {
      const [sx, sy] = toScreen(t.x, t.y);
      const hot = snapHot.current === t.id;
      const r = (t.kind === 'goal' ? 13 : 9) * (hot ? 1.5 : 1);
      const alpha = hot ? 0.75 : dragging ? 0.45 : 0.28;
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
      g.addColorStop(0, `rgba(${C.glow},${alpha})`);
      g.addColorStop(0.45, `rgba(${C.glow},${alpha * 0.45})`);
      g.addColorStop(1, `rgba(${C.glow},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(${C.glow},${hot ? 1 : 0.8})`;
      ctx.beginPath();
      ctx.arc(sx, sy, hot ? 2.5 : 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  /** While a point is dragged level with a goal or loader: a dashed guide across the field along that line. */
  const drawSnapLines = (ctx: CanvasRenderingContext2D) => {
    const lines = snapLines.current;
    if (!lines || drag.current?.kind !== 'point') return;
    ctx.save();
    ctx.strokeStyle = `rgba(${C.glow},0.75)`;
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    if (lines.y != null) {
      const [x0, y] = toScreen(0, lines.y);
      const [x1] = toScreen(FIELD_SIZE, lines.y);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
    }
    if (lines.x != null) {
      const [x, y0] = toScreen(lines.x, 0);
      const [, y1] = toScreen(lines.x, FIELD_SIZE);
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
      ctx.stroke();
    }
    ctx.restore();
  };

  /** While a point is dragged: the robot where that point puts it, red where it would hit the wall. */
  const drawDragFootprint = (ctx: CanvasRenderingContext2D, path: PathDefinition) => {
    const d = drag.current;
    if (d?.kind !== 'point' || !d.moved) return;
    const p = path.points[d.index];
    const arrival = arrivalsOf(path)[d.index];
    if (!p || !arrival) return;
    const a = restOf(arrival);
    const theta = arrival.final;
    const { robot } = latest.current;
    const f = headingVector(theta);
    const side = { x: -f.y, y: f.x };
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, w]) => ({
      x: a.x + (f.x * robot.length * u) / 2 + (side.x * robot.width * w) / 2,
      y: a.y + (f.y * robot.length * u) / 2 + (side.y * robot.width * w) / 2,
    }));
    const hit = corners.some(c => c.x < 0 || c.x > FIELD_SIZE || c.y < 0 || c.y > FIELD_SIZE);
    ctx.beginPath();
    corners.forEach((c, k) => {
      const [sx, sy] = toScreen(c.x, c.y);
      if (k === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = hit ? C.hitFill : C.ghostFill;
    ctx.fill();
    ctx.strokeStyle = hit ? C.hit : C.fg;
    ctx.lineWidth = hit ? 2 : 1.25;
    ctx.stroke();
    const [cx, cy] = toScreen(a.x, a.y);
    const L = (robot.length / 2) * view.current.scale;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos((theta * Math.PI) / 180) * L, cy + Math.sin((theta * Math.PI) / 180) * L);
    ctx.stroke();
  };

  const drawPath = (ctx: CanvasRenderingContext2D, path: PathDefinition, selection: number[], hoverIndex: number | null) => {
    const pts = path.points;
    const v = view.current;
    if (pts.length === 0) return;
    const { activeStep, timeouts } = latest.current;
    const arr = arrivalsOf(path);

    const s0 = startOf(arr[0]);
    drawRobot(ctx, s0.x, s0.y, s0.theta, false, activeStep == null || activeStep === 0 || !!path.resetPose);

    if (pts.length > 1) {
      ctx.strokeStyle = C.path;
      ctx.lineWidth = 1.5;
      const trace = traceOf(arr);
      strokeTrace(ctx, trace.line);
      drawJumps(ctx, trace.jumps, C.muted);
    }

    ctx.font = '600 9px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 1; i < pts.length; i++) {
      const r = resolveParams(path.params, pts[i].params);
      const [sx, sy] = toScreen(arr[i].x, arr[i].y);
      const from = restOf(arr[i - 1]);
      const [ax, ay] = toScreen(from.x, from.y);
      if (i < pts.length - 1 && r.earlyExitRange > 0) {
        ctx.strokeStyle = selection.includes(i) ? C.ringSelected : C.ring;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.arc(sx, sy, r.earlyExitRange * v.scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const m = slowMarker(path, arr, i);
      if (m) {
        ctx.strokeStyle = C.slow;
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(m[0], m[1]);
        ctx.lineTo(sx, sy);
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.save();
        ctx.translate(m[0], m[1]);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = C.slow;
        ctx.strokeStyle = C.bg;
        ctx.lineWidth = 1.5;
        ctx.fillRect(-4.5, -4.5, 9, 9);
        ctx.strokeRect(-4.5, -4.5, 9, 9);
        ctx.restore();
      }
      if (r.reverse) {
        const mx = (ax + sx) / 2;
        const my = (ay + sy) / 2;
        ctx.fillStyle = C.fg;
        ctx.beginPath();
        ctx.roundRect(mx - 6, my - 6, 12, 12, 3);
        ctx.fill();
        ctx.fillStyle = C.bg;
        ctx.fillText('R', mx, my + 0.5);
      }
    }

    ctx.lineWidth = 1;
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(arr[i].x - pts[i].x, arr[i].y - pts[i].y) < 0.05) continue;
      const [px, py] = toScreen(pts[i].x, pts[i].y);
      const [cx, cy] = toScreen(arr[i].x, arr[i].y);
      ctx.strokeStyle = C.muted;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = C.muted;
      ctx.beginPath();
      ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    const order = [...pts.map((_, i) => i).filter(i => !selection.includes(i)), ...selection.filter(i => i < pts.length)];
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const i of order) {
      const p = pts[i];
      const [sx, sy] = toScreen(p.x, p.y);
      const sel = selection.includes(i);
      const hov = i === hoverIndex;

      if (sel || hov) {
        ctx.fillStyle = sel ? C.haloSelected : C.halo;
        ctx.beginPath();
        ctx.arc(sx, sy, 11, 0, Math.PI * 2);
        ctx.fill();
      }

      const heading = shownHeading(p, arr[i], i);
      if (heading != null) {
        const faced = !!arr[i]?.faced;
        const [dx, dy] = dir(heading);
        const tx = sx + dx * HEADING_LEN;
        const ty = sy + dy * HEADING_LEN;
        ctx.strokeStyle = sel ? C.fg : C.muted;
        ctx.lineWidth = 1.5;
        if (faced) ctx.setLineDash([3, 2.5]);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = sel && !faced ? C.fg : C.bg;
        ctx.beginPath();
        ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        const action = actionOf(p);
        if (i > 0 && (action === 'turn' || action === 'donut')) drawTurnMark(ctx, sx, sy, action === 'donut', sel ? C.fg : C.muted);
      }

      if (p.target && targetById(p.target)) {
        ctx.strokeStyle = `rgba(${C.glow},0.9)`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(sx, sy, 8.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      const radius = p.theta != null ? R_POINT : R_TRANS;
      ctx.fillStyle = sel ? C.fg : C.bg;
      ctx.strokeStyle = sel ? C.fg : p.theta != null ? C.fg : C.muted;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (timeouts.includes(i)) {
        ctx.strokeStyle = C.fg;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.arc(sx, sy, 15, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (p.mech) drawMechPill(ctx, mechBadge(p.mech), sx, sy, heading, sel ? 'solid' : 'outline');

      ctx.fillStyle = sel ? C.fg : C.label;
      ctx.fillText(String(i), sx + 9, sy + 10);
    }
  };

  /** A small label above a spot on the field. */
  const drawTip = (ctx: CanvasRenderingContext2D, text: string, sx: number, sy: number) => {
    ctx.font = '11px Inter, system-ui, sans-serif';
    const tw = ctx.measureText(text).width;
    const bx = sx - tw / 2 - 7;
    const by = sy - 30;
    ctx.fillStyle = C.fg;
    ctx.beginPath();
    ctx.roundRect(bx, by, tw + 14, 20, 5);
    ctx.fill();
    ctx.fillStyle = C.bg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, sx, by + 10.5);
  };

  /** The ghost's speed at the trail spot under the cursor (not over a point). */
  const drawTooltips = (ctx: CanvasRenderingContext2D) => {
    const ht = hoveredTrail.current;
    const c = cursor.current;
    if (!ht || !c || hitTest(c.sx, c.sy)) return;
    ctx.fillStyle = speedColor(ht.speed / latest.current.robot.maxSpeed, latest.current.theme);
    ctx.strokeStyle = C.bg;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ht.sx, ht.sy, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    drawTip(ctx, `${Math.round(ht.speed)} in/s · ${ht.t.toFixed(2)} s`, ht.sx, ht.sy);
  };

  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    let raf = 0;
    let drawnAt = -1;
    const loop = () => {
      const { state, timeRef } = latest.current.playback;
      if (dirty.current || state === 'playing' || (state !== 'stopped' && timeRef.current !== drawnAt)) {
        dirty.current = false;
        drawnAt = timeRef.current;
        drawRef.current();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const setCursor = (c: string) => {
    if (canvasRef.current) canvasRef.current.style.cursor = c;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const { sx, sy } = local(e);
    const w = toWorld(sx, sy);
    const { path, selectedIndex, selection, onSelect, update } = latest.current;
    canvasRef.current!.setPointerCapture(e.pointerId);

    if (e.button === 1 || e.button === 2) {
      drag.current = { kind: 'pan', x: sx, y: sy, moved: false, deselect: false, pick: null };
      return;
    }
    if (e.button !== 0) return;

    const hit = path ? hitTest(sx, sy) : null;
    if (path && hit) {
      if (e.shiftKey) {
        update(removePoint(path, hit.index));
        if (selectedIndex == null || selectedIndex === hit.index) onSelect(null);
        else if (selectedIndex > hit.index) onSelect(selectedIndex - 1);
        return;
      }
      if (hit.mode === 'position' && selection.length > 1 && selection.includes(hit.index)) {
        const start = selection.filter(i => i < path.points.length).map(i => ({ i, x: path.points[i].x, y: path.points[i].y }));
        drag.current = { kind: 'group', wx: w.x, wy: w.y, start, clicked: hit.index, moved: false };
        setCursor('grabbing');
        return;
      }
      onSelect(hit.index);
      drag.current = { kind: 'point', index: hit.index, mode: hit.mode, moved: false };
      setCursor('grabbing');
      return;
    }

    const slow = path ? slowHit(sx, sy) : null;
    if (path && slow != null) {
      onSelect(slow);
      drag.current = { kind: 'slow', index: slow, moved: false };
      setCursor('grabbing');
      return;
    }

    drag.current = e.shiftKey && path
      ? { kind: 'box', x0: sx, y0: sy, x1: sx, y1: sy, moved: false }
      : { kind: 'pan', x: sx, y: sy, moved: false, deselect: true, pick: stepHit(sx, sy) };
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const { sx, sy } = local(e);
    const { path, update, onSelect } = latest.current;
    if (!path || e.button !== 0 || hitTest(sx, sy)) return;
    const w = toWorld(sx, sy);
    const pts = path.points;
    let at = pts.length;
    let best = HIT_POINT * 1.5;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = toScreen(pts[i].x, pts[i].y);
      const [bx, by] = toScreen(pts[i + 1].x, pts[i + 1].y);
      const d = distToSegment(sx, sy, ax, ay, bx, by);
      if (d < best) {
        best = d;
        at = i + 1;
      }
    }
    const spot = e.ctrlKey || e.metaKey ? null : nearestTarget(sx, sy);
    const where = spot ? { x: spot.x, y: spot.y, target: spot.id } : clampToField(w.x, w.y);
    update(insertPoint(path, at, { ...where, theta: pts.length === 0 ? 0 : null }));
    onSelect(at);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const { sx, sy } = local(e);
    const w = toWorld(sx, sy);
    cursor.current = { sx, sy, wx: w.x, wy: w.y };
    dirty.current = true;
    const d = drag.current;
    const { path, update, checkpoint, onHover, hoverIndex, hoverStep, onHoverStep } = latest.current;

    if (!d) {
      const hit = path ? hitTest(sx, sy) : null;
      const idx = hit?.index ?? null;
      if (idx !== hoverIndex) onHover(idx);
      const slow = hit ? null : slowHit(sx, sy);
      const step = hit || slow != null ? null : stepHit(sx, sy);
      if (step !== hoverStep) onHoverStep(step);
      setCursor(hit || slow != null ? 'grab' : step != null ? 'pointer' : 'default');
      return;
    }

    if (d.kind === 'slow' && path) {
      const arr = arrivalsOf(path);
      const a = arr[d.index - 1] && restOf(arr[d.index - 1]);
      const b = arr[d.index];
      if (!a || !b) return;
      const [ax, ay] = toScreen(a.x, a.y);
      const [bx, by] = toScreen(b.x, b.y);
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
      const t = ((sx - ax) * (bx - ax) + (sy - ay) * (by - ay)) / len2;
      const frac = Math.max(0.05, Math.min(0.95, Math.round((1 - t) * 20) / 20));
      if (!d.moved) {
        checkpoint();
        d.moved = true;
      }
      update(updatePointParams(path, d.index, { slowdown: frac }), false);
      return;
    }

    if (d.kind === 'box') {
      d.x1 = sx;
      d.y1 = sy;
      if (!d.moved && Math.hypot(sx - d.x0, sy - d.y0) >= 3) d.moved = true;
      return;
    }

    if (d.kind === 'group' && path) {
      const dx = w.x - d.wx;
      const dy = w.y - d.wy;
      if (!d.moved) {
        if (Math.hypot(dx, dy) * view.current.scale < 3) return;
        checkpoint();
        d.moved = true;
      }
      update(offsetPoints(path, d.start, dx, dy), false);
      return;
    }

    if (d.kind === 'pan') {
      const dx = sx - d.x;
      const dy = sy - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      d.moved = true;
      view.current.ox += dx;
      view.current.oy += dy;
      d.x = sx;
      d.y = sy;
      fitted.current = false;
      setCursor('grabbing');
      return;
    }

    if (d.kind === 'point' && path) {
      const p = path.points[d.index];
      if (!p) return;
      if (!d.moved) {
        checkpoint();
        d.moved = true;
      }
      if (d.mode === 'position') {
        const spot = e.ctrlKey || e.metaKey ? null : nearestTarget(sx, sy);
        snapHot.current = spot?.id ?? null;
        snapLines.current = null;
        if (spot) {
          update(updatePoint(path, d.index, { x: spot.x, y: spot.y, target: spot.id }), false);
        } else {
          const grid = e.altKey ? (v: number) => Math.round(v / 6) * 6 : round1;
          const at = clampToField(w.x, w.y, grid);
          const line = e.ctrlKey || e.metaKey || e.altKey ? null : alignTo(at.x, at.y);
          if (line?.x != null) at.x = line.x;
          if (line?.y != null) at.y = line.y;
          snapLines.current = line;
          update(updatePoint(path, d.index, { ...at, target: null }), false);
        }
      } else {
        let deg = (Math.atan2(-(w.y - p.y), w.x - p.x) * 180) / Math.PI;
        deg = e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg);
        update(updatePoint(path, d.index, { theta: wrapDeg(deg), faceNext: null }), false);
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    snapHot.current = null;
    snapLines.current = null;
    dirty.current = true;
    canvasRef.current?.releasePointerCapture(e.pointerId);
    if (!d) return;
    const { path, onSelect, onSelectMany, onPickStep } = latest.current;
    if (d.kind === 'box') {
      if (!d.moved) {
        onSelect(null);
      } else {
        const [x0, x1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
        const [y0, y1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
        const inside = (path?.points ?? []).flatMap((p, i) => {
          const [px, py] = toScreen(p.x, p.y);
          return px >= x0 && px <= x1 && py >= y0 && py <= y1 ? [i] : [];
        });
        onSelectMany(inside);
      }
      dirty.current = true;
    }
    if (d.kind === 'pan' && !d.moved) {
      if (d.pick != null) onPickStep(d.pick);
      else if (d.deselect) onSelect(null);
    }
    if (d.kind === 'group' && !d.moved) onSelect(d.clicked);
    setCursor('default');
  };

  const onPointerLeave = () => {
    cursor.current = null;
    if (latest.current.hoverIndex != null && !drag.current) latest.current.onHover(null);
    if (latest.current.hoverStep != null && !drag.current) latest.current.onHoverStep(null);
    dirty.current = true;
  };

  const onWheel = (e: React.WheelEvent) => {
    const { sx, sy } = local(e);
    const { path, selectedIndex, update } = latest.current;

    const p = selectedIndex != null ? path?.points[selectedIndex] : null;
    const heading = path && p ? shownHeading(p, arrivalsOf(path)[selectedIndex!], selectedIndex!) : null;
    if (path && p && heading != null) {
      const [px, py] = toScreen(p.x, p.y);
      if (Math.hypot(sx - px, sy - py) < HEADING_LEN + 6) {
        const delta = e.deltaY > 0 ? 5 : -5;
        update(updatePoint(path, selectedIndex!, { theta: wrapDeg(heading + delta), faceNext: null }), `wheel-${selectedIndex}`);
        return;
      }
    }

    const v = view.current;
    const w = toWorld(sx, sy);
    const minScale = Math.min(size.current.w, size.current.h) / FIELD_SIZE * 0.4;
    const scale = Math.max(minScale, Math.min(60, v.scale * Math.exp(-e.deltaY * 0.0015)));
    view.current = { scale, ox: sx - w.x * scale, oy: sy + w.y * scale };
    fitted.current = false;
    dirty.current = true;
  };

  const showHint = !props.path && props.steps.every(s => !s.def.points.length);

  return (
    <div className="canvas-wrap" ref={containerRef}>
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
        onContextMenu={e => e.preventDefault()}
      />
      {showHint && <div className="canvas-hint">{props.emptyHint}</div>}
    </div>
  );
}
