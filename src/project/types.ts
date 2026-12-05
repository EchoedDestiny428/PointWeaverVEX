export interface ProjectFile {
  path: string;
  content: string;
}

export interface ProjectSnapshot {
  root: string;
  name: string;
  files: ProjectFile[];
}

export function isSourceFile(path: string): boolean {
  return /\.(cpp|cc|cxx)$/i.test(path);
}

/** How a project's routine selector table is found: one regex for its entries, one for the default's name. */
export interface RoutineRegistry {
  entry: RegExp;
  defaultName?: RegExp;
}

/** What routine discovery looks for. */
export interface DiscoverOptions {
  chassisNames?: string[];
  registry?: RoutineRegistry;
}
