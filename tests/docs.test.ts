import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dataDir, deleteDoc, fileFor, readAll, readSettings, renameDoc, writeJson } from "../electron/docs";

let base = "";
const fresh = () => (base = mkdtempSync(path.join(tmpdir(), "pw-docs-")));
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

describe("documents on disk, with folders", () => {
  it("saves a path in a folder as a subfolder and reads it back by its whole name", () => {
    fresh();
    writeJson(fileFor(base, "path", "skills 148/start"), { points: [] });
    writeJson(fileFor(base, "path", "loose"), { points: [1] });
    expect(existsSync(path.join(base, "paths", "skills 148", "start.json"))).toBe(true);
    const skipped: string[] = [];
    expect(readAll(base, "path", skipped)).toEqual({ "skills 148/start": { points: [] }, loose: { points: [1] } });
    expect(skipped).toEqual([]);
  });

  it("moves a file between folders on rename and removes the folder it left empty", () => {
    fresh();
    writeJson(fileFor(base, "path", "a/b/one"), {});
    renameDoc(base, "path", "a/b/one", "c/one");
    expect(existsSync(path.join(base, "paths", "c", "one.json"))).toBe(true);
    expect(existsSync(path.join(base, "paths", "a"))).toBe(false);
    expect(existsSync(path.join(base, "paths"))).toBe(true);
    writeJson(fileFor(base, "path", "c/two"), {});
    expect(() => renameDoc(base, "path", "c/two", "c/one")).toThrow(/taken/);
  });

  it("deletes a file and the folders it leaves empty, not the folder others are in", () => {
    fresh();
    writeJson(fileFor(base, "path", "x/a"), {});
    writeJson(fileFor(base, "path", "x/b"), {});
    deleteDoc(base, "path", "x/a");
    expect(existsSync(path.join(base, "paths", "x"))).toBe(true);
    deleteDoc(base, "path", "x/b");
    expect(existsSync(path.join(base, "paths", "x"))).toBe(false);
  });

  it("refuses names that could leave the folder, and skips unreadable files", () => {
    fresh();
    for (const bad of ["../evil", "a/../../b", "a\\b", "C:/x", "/abs", "a//b"]) expect(() => fileFor(base, "path", bad)).toThrow(/Invalid/);
    mkdirSync(path.join(base, "paths", "f"), { recursive: true });
    writeFileSync(path.join(base, "paths", "f", "broken.json"), "{ nope");
    const skipped: string[] = [];
    expect(readAll(base, "path", skipped)).toEqual({});
    expect(skipped[0]).toMatch(/paths\/f\/broken\.json/);
  });

  it("refuses the names Windows keeps for itself, in any case and any folder", () => {
    fresh();
    for (const bad of ["con", "NUL", "a/Aux", "com1/x", "x/lpt9", " prn"]) expect(() => fileFor(base, "path", bad)).toThrow(/Invalid.*Windows/);
    for (const ok of ["console", "com10", "nul2", "a/connect"]) expect(() => fileFor(base, "path", ok)).not.toThrow();
  });

  it("says which files and folders it left out, and why, but not hidden ones or other file types", () => {
    fresh();
    const paths = path.join(base, "paths");
    mkdirSync(path.join(paths, "bad.folder"), { recursive: true });
    writeFileSync(path.join(paths, "bad.folder", "x.json"), "{}");
    writeFileSync(path.join(paths, "what#.json"), "{}");
    const deep = path.join(paths, ...Array.from({ length: 9 }, (_, i) => `d${i + 1}`));
    mkdirSync(deep, { recursive: true });
    writeFileSync(path.join(deep, "too deep.json"), "{}");
    writeFileSync(path.join(path.dirname(deep), "deep enough.json"), "{}");
    mkdirSync(path.join(paths, ".git"));
    writeFileSync(path.join(paths, ".hidden.json"), "{}");
    writeFileSync(path.join(paths, "desktop.ini"), "");
    writeFileSync(path.join(paths, "notes.txt"), "");
    const skipped: string[] = [];
    expect(Object.keys(readAll(base, "path", skipped))).toEqual(["d1/d2/d3/d4/d5/d6/d7/d8/deep enough"]);
    expect(skipped).toEqual([
      "paths/bad.folder/: names can only use letters, numbers, spaces, - and _",
      "paths/d1/d2/d3/d4/d5/d6/d7/d8/d9/: folders more than 8 deep aren't read",
      "paths/what#.json: names can only use letters, numbers, spaces, - and _",
    ]);
  });
});

describe("settings.json", () => {
  it("reads it, and is null when there isn't one", () => {
    fresh();
    const skipped: string[] = [];
    expect(readSettings(base, skipped)).toBeNull();
    writeJson(path.join(base, "settings.json"), { robot: { trackWidth: 11 } });
    expect(readSettings(base, skipped)).toEqual({ robot: { trackWidth: 11 } });
    expect(skipped).toEqual([]);
  });

  it("keeps an unreadable one aside so the next settings change can't write over it", () => {
    fresh();
    writeFileSync(path.join(base, "settings.json"), "{ half written");
    const skipped: string[] = [];
    expect(readSettings(base, skipped, new Date("2026-12-05T10:20:30.400Z"))).toBeNull();
    const kept = "settings.unreadable-2026-12-05T10-20-30-400Z.json";
    expect(readdirSync(base)).toEqual([kept]);
    expect(readFileSync(path.join(base, kept), "utf8")).toBe("{ half written");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toContain(`It was kept as ${kept}`);
  });
});

describe("data folder", () => {
  const where = { packaged: false, appPath: path.join("C:", "repo"), documents: path.join("C:", "Users", "me", "Documents") };

  it("is the repo's own data folder when run from source", () => {
    expect(dataDir(where)).toBe(path.join("C:", "repo", "data"));
  });

  it("sits next to the portable exe, and in Documents for an installed app", () => {
    expect(dataDir({ ...where, packaged: true, portableDir: path.join("E:", "usb") })).toBe(path.join("E:", "usb", "PointWeaver data"));
    expect(dataDir({ ...where, packaged: true })).toBe(path.join("C:", "Users", "me", "Documents", "PointWeaver"));
  });
});
