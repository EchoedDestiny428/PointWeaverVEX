import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Kind = "path" | "auton";

export const NAME_RE = /^[A-Za-z0-9_\- ]+(?:\/[A-Za-z0-9_\- ]+)*$/;
export const FOLDERS: Record<Kind, string> = { path: "paths", auton: "autons" };
export const MAX_DEPTH = 8;

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export const kindFolder = (base: string, kind: Kind): string => path.join(base, FOLDERS[kind]);

/**
 * Where everything is saved. Run from source it's the repo's own data folder, and the portable exe keeps a folder
 * next to itself, so each copy is separate. An installed app uses Documents\PointWeaver, since updates replace its
 * install folder.
 */
export function dataDir(app: { packaged: boolean; appPath: string; portableDir?: string; documents: string }): string {
  if (app.portableDir) return path.join(app.portableDir, "PointWeaver data");
  if (!app.packaged) return path.join(app.appPath, "data");
  return path.join(app.documents, "PointWeaver");
}

/** Why a name ("a/b") can't be a file or folder name, or null when it can. */
export function nameProblem(name: string): string | null {
  const reserved = name.split("/").find((part) => RESERVED.test(part.trim()));
  if (reserved) return `"${reserved}" is a name Windows keeps for itself`;
  if (!NAME_RE.test(name)) return "names can only use letters, numbers, spaces, - and _";
  return null;
}

export function fileFor(base: string, kind: unknown, name: unknown): string {
  if (kind !== "path" && kind !== "auton") throw new Error(`Unknown kind: ${String(kind)}`);
  const problem = typeof name === "string" ? nameProblem(name) : "not a name";
  if (problem) throw new Error(`Invalid name: ${String(name)} (${problem})`);
  const parts = (name as string).split("/");
  return path.join(kindFolder(base, kind), ...parts.slice(0, -1), `${parts[parts.length - 1]}.json`);
}

export const writeJson = (file: string, data: unknown): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};

export const settingsFile = (base: string): string => path.join(base, "settings.json");

/**
 * settings.json, or null when there isn't one. One that can't be read is renamed to settings.unreadable-<time>.json
 * first, so the next settings change can't write over it, and noted in skipped.
 */
export function readSettings(base: string, skipped: string[], now = new Date()): unknown {
  const file = settingsFile(base);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    const kept = `settings.unreadable-${now.toISOString().replace(/[:.]/g, "-")}.json`;
    try {
      renameSync(file, path.join(base, kept));
      skipped.push(`settings.json: ${(e as Error).message}. It was kept as ${kept}, and the default settings are used.`);
    } catch (moveError) {
      skipped.push(`settings.json: ${(e as Error).message}. It couldn't be kept aside (${(moveError as Error).message}), so back it up before changing a setting.`);
    }
    return null;
  }
}

/** Removes folders left empty above a file, up to (not including) the kind's own folder. */
export function pruneEmpty(base: string, kind: Kind, file: string): void {
  const top = kindFolder(base, kind);
  for (let dir = path.dirname(file); dir.startsWith(top) && dir !== top; dir = path.dirname(dir)) {
    try {
      if (readdirSync(dir).length) return;
      rmdirSync(dir);
    } catch {
      return;
    }
  }
}

/**
 * Every document of a kind, folders included: paths/a/b.json is "a/b". Files that can't be read, names that can't be
 * used and folders more than MAX_DEPTH deep go in skipped. Hidden entries and files that aren't .json are left out quietly.
 */
export function readAll(base: string, kind: Kind, skipped: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const walk = (dir: string, prefix: string, depth: number) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".")) continue;
      const shown = `${FOLDERS[kind]}/${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        const problem = nameProblem(entry.name);
        if (problem) skipped.push(`${shown}/: ${problem}`);
        else if (depth + 1 > MAX_DEPTH) skipped.push(`${shown}/: folders more than ${MAX_DEPTH} deep aren't read`);
        else walk(path.join(dir, entry.name), `${prefix}${entry.name}/`, depth + 1);
        continue;
      }
      if (!entry.name.toLowerCase().endsWith(".json")) continue;
      const problem = nameProblem(entry.name.slice(0, -5));
      if (problem) {
        skipped.push(`${shown}: ${problem}`);
        continue;
      }
      try {
        out[`${prefix}${entry.name.slice(0, -5)}`] = JSON.parse(readFileSync(path.join(dir, entry.name), "utf8"));
      } catch (e) {
        skipped.push(`${shown}: ${(e as Error).message}`);
      }
    }
  };
  walk(kindFolder(base, kind), "", 0);
  return out;
}

export function deleteDoc(base: string, kind: unknown, name: unknown): void {
  const file = fileFor(base, kind, name);
  if (existsSync(file)) unlinkSync(file);
  pruneEmpty(base, kind as Kind, file);
}

export function renameDoc(base: string, kind: unknown, from: unknown, to: unknown): void {
  const src = fileFor(base, kind, from);
  const dst = fileFor(base, kind, to);
  if (existsSync(dst) && src.toLowerCase() !== dst.toLowerCase()) throw new Error("That name is already taken.");
  if (!existsSync(src)) return;
  mkdirSync(path.dirname(dst), { recursive: true });
  renameSync(src, dst);
  pruneEmpty(base, kind as Kind, src);
}
