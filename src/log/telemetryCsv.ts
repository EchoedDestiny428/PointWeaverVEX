/** A telemetry CSV from the robot's SD card: metadata lines, a header row, then a row about every 10 ms. */

export interface TelemetryLog {
  meta: Record<string, string>;
  routes: string[];
  columns: string[];
  data: Record<string, Float64Array>;
  rows: number;
}

export class TelemetryLogError extends Error {}

/** A column's values, or an array of NaN when the log doesn't have it (an older logger). */
export function column(log: TelemetryLog, name: string): Float64Array {
  return log.data[name] ?? new Float64Array(log.rows).fill(NaN);
}

export const hasColumn = (log: TelemetryLog, name: string) => name in log.data;

export function parseTelemetryCsv(text: string): TelemetryLog {
  const meta: Record<string, string> = {};
  const routes: string[] = [];
  let columns: string[] | null = null;
  const values: number[][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const body = line.slice(1).trim();
      const comma = body.indexOf(',');
      const key = (comma < 0 ? body : body.slice(0, comma)).trim();
      const value = comma < 0 ? '' : body.slice(comma + 1).trim();
      if (!key) continue;
      meta[key] = value;
      if (key === 'route') routes.push(value);
      continue;
    }
    if (!columns) {
      columns = line.split(',').map(c => c.trim());
      continue;
    }
    const cells = line.split(',');
    if (cells.length < columns.length) continue;
    values.push(cells.map(c => {
      const v = Number(c);
      return c.trim() === '' || Number.isNaN(v) ? NaN : v;
    }));
  }
  if (!columns) throw new TelemetryLogError("no header row (is this a robot telemetry CSV?)");
  if (!columns.includes('time_ms')) throw new TelemetryLogError('no time_ms column');
  const data: Record<string, Float64Array> = {};
  columns.forEach((name, k) => {
    const out = new Float64Array(values.length);
    for (let i = 0; i < values.length; i++) out[i] = values[i][k];
    data[name] = out;
  });
  return { meta, routes, columns, data, rows: values.length };
}

/** The auton name and code hash in a route string ("<auton> #<hash>"), as PointWeaver writes it. */
export function parseRoute(route: string | undefined | null): { auton: string; hash: string | null } | null {
  if (!route) return null;
  const m = route.match(/^(.*?)\s+#([0-9a-f]{8})\s*$/);
  return m ? { auton: m[1], hash: m[2] } : { auton: route.trim(), hash: null };
}
