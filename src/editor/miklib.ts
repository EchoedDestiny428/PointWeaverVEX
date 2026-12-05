/** A number with at most two decimals and no trailing zeros. */
const num = (v: number) => String(Math.round(v * 100) / 100);

/** Volts out of 12 for a LemLib speed out of 127. */
const volts = (speed: number) => num((speed * 12) / 127);

/** Splits a C++ argument list on its top-level commas. */
function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = text.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** Splits a line into its indent, its statement and its trailing // comment. */
function splitLine(line: string): { indent: string; stmt: string; comment: string } {
  const indent = /^\s*/.exec(line)![0];
  let quote = '';
  for (let i = indent.length; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '/' && line[i + 1] === '/') {
      return { indent, stmt: line.slice(indent.length, i).trim(), comment: line.slice(i) };
    }
  }
  return { indent, stmt: line.slice(indent.length).trim(), comment: '' };
}

interface Call {
  name: string;
  args: string[];
  params: Map<string, string>;
}

/** A chassis.<name>(...) call with its positional args and its {.key = value} params. */
function parseCall(stmt: string): Call | null {
  const m = /^chassis\.(\w+)\((.*)\);$/.exec(stmt);
  if (!m) return null;
  const args = splitArgs(m[2]);
  const params = new Map<string, string>();
  if (args.length && args[args.length - 1].startsWith('{')) {
    const body = args.pop()!.slice(1, -1);
    for (const entry of splitArgs(body)) {
      const kv = /^\.(\w+)\s*=\s*(.+)$/.exec(entry);
      if (kv) params.set(kv[1], kv[2].trim());
    }
  }
  return { name: m[1], args, params };
}

const MOTIONS = new Set(['moveToPoint', 'moveToPose', 'turnToHeading', 'turnToPoint', 'donut']);

/** The kind of statement a line holds, for deciding which mikLib motions can block. */
function kindOf(stmt: string): 'motion' | 'waitDone' | 'end' | 'skip' | 'other' {
  if (!stmt || stmt.startsWith('telemetry::mark(')) return 'skip';
  if (stmt === '}') return 'end';
  const call = parseCall(stmt);
  if (call && MOTIONS.has(call.name)) return 'motion';
  if (call && ['waitUntilDone', 'setPose', 'setPoseFromGoal', 'pushUntilStopped'].includes(call.name)) return 'waitDone';
  return 'other';
}

/** Writes params in the order mikLib's struct declares them (designated initializers must follow it). */
function paramList(order: string[], values: Record<string, string | null | undefined>): string {
  const parts = order.filter(k => values[k] != null).map(k => `.${k} = ${values[k]}`);
  return parts.length ? `, {${parts.join(', ')}}` : '';
}

const TURN_DIRECTION: Record<string, string> = {
  'lemlib::AngularDirection::CW_CLOCKWISE': 'mik::turn_direction::cw',
  'lemlib::AngularDirection::CCW_COUNTERCLOCKWISE': 'mik::turn_direction::ccw',
};

/** The mikLib params shared by every motion: speeds, early exit, timeout and whether it blocks. */
function common(call: Call, timeout: string | undefined, async: boolean) {
  const p = call.params;
  return {
    min_voltage: p.has('minSpeed') ? volts(Number(p.get('minSpeed'))) : null,
    max_voltage: p.has('maxSpeed') ? volts(Number(p.get('maxSpeed'))) : null,
    exit_error: p.get('earlyExitRange') ?? null,
    timeout: timeout ?? null,
    wait: async ? 'false' : null,
  };
}

/** One LemLib motion call as its mikLib equivalent. */
function motion(call: Call, async: boolean): { text: string; note?: string } {
  const p = call.params;
  const reverse = p.get('forwards') === 'false';
  const direction = reverse ? 'vex::directionType::rev' : 'vex::directionType::fwd';
  const turnDirection = TURN_DIRECTION[p.get('direction') ?? ''] ?? null;
  const [a0, a1, a2, a3] = call.args;
  switch (call.name) {
    case 'moveToPoint':
      return {
        text: `chassis.drive_to_point(${a0}, ${a1}${paramList(
          ['direction', 'min_voltage', 'max_voltage', 'exit_error', 'timeout', 'wait'],
          { direction, ...common(call, a2, async) },
        )});`,
      };
    case 'moveToPose':
      return {
        text: `chassis.drive_to_pose(${a0}, ${a1}, ${a2}${paramList(
          ['direction', 'lead', 'drift', 'min_voltage', 'max_voltage', 'exit_error', 'timeout', 'wait'],
          { direction, lead: p.get('lead'), drift: p.get('horizontalDrift'), ...common(call, a3, async) },
        )});`,
      };
    case 'turnToHeading':
      return {
        text: `chassis.turn_to_angle(${a0}${paramList(
          ['direction', 'min_voltage', 'max_voltage', 'exit_error', 'timeout', 'wait'],
          { direction: turnDirection, ...common(call, a1, async) },
        )});`,
      };
    case 'turnToPoint':
      return {
        text: `chassis.turn_to_point(${a0}, ${a1}${paramList(
          ['direction', 'angle_offset', 'min_voltage', 'max_voltage', 'exit_error', 'timeout', 'wait'],
          { direction: turnDirection, angle_offset: reverse ? '180' : null, ...common(call, a2, async) },
        )});`,
      };
    default:
      return {
        text: `chassis.turn_to_angle(${a0}${paramList(
          ['direction', 'exit_error', 'timeout', 'wait'],
          { direction: turnDirection, exit_error: p.get('earlyExitRange') ?? null, timeout: a1 ?? null, wait: async ? 'false' : null },
        )});`,
        note: 'donut: mikLib has no orbit turn, so it turns in place',
      };
  }
}

/** A goal reset as mikLib code: the robot's centre goes `distance` out from the goal along its heading. */
function goalReset(call: Call): string {
  const [gx, gy] = call.args;
  const d = call.params.get('distance') ?? '0';
  const sign = call.params.get('forwards') === 'true' ? '-' : '+';
  return `{ float h = to_rad(chassis.get_absolute_heading()); chassis.set_coordinates(${gx} ${sign} ${d} * sin(h), ${gy} ${sign} ${d} * cos(h), chassis.get_absolute_heading()); }`;
}

/**
 * Rewrites PointWeaver's LemLib output (in the standard frame) as mikLib calls for VEXcode. Motions block unless
 * something runs alongside them; a motion left running is waited for before the next one starts.
 */
export function toMikLib(code: string): string {
  const lines = code.split('\n');
  const kinds = lines.map(l => kindOf(splitLine(l).stmt));
  const out: string[] = [];
  let running = false;
  const waitFirst = (indent: string) => {
    if (running) out.push(`${indent}chassis.wait();`);
    running = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const { indent, stmt, comment } = splitLine(lines[i]);
    const tail = comment ? ` ${comment}` : '';
    if (kinds[i] === 'end' && running) waitFirst(indent + '    ');
    if (/^void \w+\(\) \{/.test(stmt)) running = false;
    const delay = /^pros::delay\((.+)\);$/.exec(stmt);
    if (delay) {
      out.push(`${indent}wait(${delay[1]}, msec);${tail}`);
      continue;
    }
    const call = parseCall(stmt);
    if (!call) {
      out.push(lines[i]);
      continue;
    }
    if (MOTIONS.has(call.name)) {
      waitFirst(indent);
      let next = i + 1;
      while (next < lines.length && kinds[next] === 'skip') next++;
      const blocks = next >= lines.length || kinds[next] === 'motion' || kinds[next] === 'waitDone' || kinds[next] === 'end';
      const m = motion(call, !blocks);
      running = !blocks;
      const notes = [m.note, comment.replace(/^\/\/\s*/, '')].filter(Boolean).join(', ');
      out.push(`${indent}${m.text}${notes ? ` // ${notes}` : ''}`);
      continue;
    }
    switch (call.name) {
      case 'waitUntil':
        out.push(`${indent}chassis.wait_until(${call.args[0]});${tail}`);
        break;
      case 'waitUntilDone':
        out.push(`${indent}chassis.wait();${tail}`);
        running = false;
        break;
      case 'cancelMotion':
        out.push(`${indent}chassis.cancel_motion();${tail}`);
        running = false;
        break;
      case 'setPose':
        waitFirst(indent);
        out.push(`${indent}chassis.set_coordinates(${call.args.join(', ')});${tail}`);
        break;
      case 'setPoseFromGoal':
        waitFirst(indent);
        out.push(`${indent}${goalReset(call)}${tail || ' // reset from the goal (no push in mikLib)'}`);
        break;
      case 'pushUntilStopped': {
        waitFirst(indent);
        const [fwd, power, ms] = call.args;
        const v = `${fwd === 'false' ? '-' : ''}${volts(Number(power))}`;
        out.push(`${indent}chassis.drive_with_voltage(${v}, ${v});${tail || ' // push for a fixed time (mikLib has no push until stopped)'}`);
        out.push(`${indent}wait(${ms}, msec);`);
        out.push(`${indent}chassis.stop_drive(vex::brakeType::hold);`);
        break;
      }
      default:
        out.push(lines[i]);
    }
  }
  return out.join('\n');
}
