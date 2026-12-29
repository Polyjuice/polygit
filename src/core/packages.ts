import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** One package of a member: its root, or a folder that the member lists as a package. */
export interface MemberPackage {
  /** The name in its `package.json`; a package without one can be named by nobody. */
  name: string | undefined;
  /** Its folder inside the member; "." is the member's root. */
  dir: string;
  private: boolean;
  /** Every dependency it states, of every kind: name -> what the manifest says for it. */
  dependencies: Record<string, string>;
}

export interface MemberPackages {
  packages: MemberPackage[];
  /** What could not be read. */
  problems: string[];
}

const DEPENDENCY_KINDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/**
 * The list of packages in a `pnpm-workspace.yaml`. Only that list is read: an
 * entry under `packages:` on a line of its own, or the list written in brackets.
 */
export function pnpmPackageList(text: string): string[] {
  const unquoted = (value: string): string => value.trim().replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2");
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^packages\s*:/.test(line));
  if (start < 0) return [];
  const inline = /^packages\s*:\s*\[(.*)\]\s*(#.*)?$/.exec(lines[start]);
  if (inline) return inline[1].split(",").map(unquoted).filter(Boolean);
  const entries: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const entry = /^\s*-\s+(.*)$/.exec(line);
    if (!entry) break; // the next key
    entries.push(unquoted(entry[1]));
  }
  return entries.filter(Boolean);
}

/**
 * The folders that a list of patterns names, as a package manager reads the
 * list: `a`, `a/*`, `a/**` and `!a/b`. Only a folder with a `package.json` counts.
 */
export async function listedFolders(directory: string, patterns: string[]): Promise<string[]> {
  const folders = async (at: string): Promise<string[]> => {
    const entries = await readdir(join(directory, at), { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")).map((entry) => entry.name);
  };
  const walk = async (at: string, segments: string[]): Promise<string[]> => {
    if (!segments.length) return (await exists(join(directory, at, "package.json"))) ? [at] : [];
    const [first, ...rest] = segments;
    if (first === "**") {
      const below = await Promise.all((await folders(at)).map((name) => walk(join(at, name), segments)));
      return [...(await walk(at, rest)), ...below.flat()];
    }
    if (first.includes("*")) {
      const shape = new RegExp(`^${first.split("*").map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
      const found = await Promise.all((await folders(at)).filter((name) => shape.test(name)).map((name) => walk(join(at, name), rest)));
      return found.flat();
    }
    return (await exists(join(directory, at, first))) ? walk(join(at, first), rest) : [];
  };
  const found = (pattern: string): Promise<string[]> => walk("", pattern.replace(/^\.\//, "").replace(/\/+$/, "").split("/"));
  const left = new Set((await Promise.all(patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => found(pattern.slice(1))))).flat());
  const kept = (await Promise.all(patterns.filter((pattern) => !pattern.startsWith("!")).map(found))).flat();
  return [...new Set(kept)].filter((folder) => folder !== "" && !left.has(folder)).sort();
}

/**
 * The packages of a member, as the member itself says them: its root, where the
 * root has a `package.json`, and every folder in the list that its own package
 * manager reads. For pnpm that is `packages` in `pnpm-workspace.yaml`, and
 * otherwise `workspaces` in the root `package.json`. A folder that is not listed
 * is not a package, whatever it holds.
 */
export async function readMemberPackages(directory: string): Promise<MemberPackages> {
  const problems: string[] = [];
  const manifestOf = async (dir: string): Promise<Record<string, unknown> | undefined> => {
    const file = join(directory, dir, "package.json");
    if (!(await exists(file))) return undefined;
    try {
      const value: unknown = JSON.parse(await readFile(file, "utf8"));
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
      problems.push(`${join(dir, "package.json")} holds no manifest`);
    } catch (error) {
      problems.push(`${join(dir, "package.json")} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    return undefined;
  };

  const root = await manifestOf(".");
  let patterns: unknown;
  const pnpmList = join(directory, "pnpm-workspace.yaml");
  if (await exists(pnpmList)) patterns = pnpmPackageList(await readFile(pnpmList, "utf8"));
  else if (await exists(join(directory, "pnpm-lock.yaml"))) patterns = [];
  else {
    const listed = root?.workspaces;
    patterns = Array.isArray(listed) ? listed : (listed as { packages?: unknown } | undefined)?.packages ?? [];
  }
  const names = Array.isArray(patterns) ? patterns.filter((pattern): pattern is string => typeof pattern === "string") : [];

  const packages: MemberPackage[] = [];
  for (const dir of [".", ...(await listedFolders(directory, names))]) {
    const manifest = dir === "." ? root : await manifestOf(dir);
    if (!manifest) continue;
    const dependencies: Record<string, string> = {};
    for (const kind of DEPENDENCY_KINDS) {
      const stated = manifest[kind];
      if (!stated || typeof stated !== "object") continue;
      for (const [name, range] of Object.entries(stated)) if (typeof range === "string") dependencies[name] ??= range;
    }
    packages.push({ name: typeof manifest.name === "string" ? manifest.name : undefined, dir, private: manifest.private === true, dependencies });
  }
  return { packages, problems };
}
