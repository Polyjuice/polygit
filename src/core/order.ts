import { isAbsolute, relative, resolve, sep } from "node:path";
import type { MemberConfig } from "./config.js";
import { readMemberPackages, type MemberPackage } from "./packages.js";
import { resolveMemberPath } from "./paths.js";

/** That one member reads another: which of the other's packages it names, and how. */
export interface Read {
  from: string;
  to: string;
  /** Packages named as packages: by a range, `*` or the like. */
  byName: string[];
  /** Packages named by a path into the other member's folder, such as `file:../x`. */
  byPath: string[];
}

export interface WorkspaceOrder {
  /** Every member with the packages it holds, in the order the members are listed. */
  members: { member: string; packages: MemberPackage[] }[];
  reads: Read[];
  /**
   * The order the members build in. The members of one step read nothing of each
   * other and build at the same time. A step that is a circle holds members that
   * read each other, so that none of them could be built first.
   */
  steps: { step: number; members: string[]; circle: boolean }[];
  /** A name that more than one member holds a package under. A name belongs to one package. */
  heldTwice: { name: string; members: string[] }[];
  /** What could not be followed: a path that leads to no member, a name with two holders, an unreadable manifest. */
  problems: string[];
}

/** The path a dependency is stated by, where it is stated by one: `file:../x`, `link:../x`, or a bare `../x`. */
const pathIn = (range: string): string | undefined => /^(?:file|link|portal):(.*)$/.exec(range)?.[1] ?? (/^(?:\.{1,2}\/|\/)/.test(range) ? range : undefined);
/** The package a dependency really names, where it is stated under another name: `npm:real@^1.0.0`. */
const aliasIn = (range: string): string | undefined => /^npm:((?:@[^/]+\/)?[^@]+)/.exec(range)?.[1];

/**
 * Work out, from what the members themselves say, which member reads which and
 * the order they build in. Nothing is kept: the manifests are read each time.
 *
 * A member reads another when one of its packages names one of the other's
 * packages among its dependencies, of any kind: what it needs for building
 * counts like what it needs to run. A dependency by path is followed to the
 * member the path leads into. Any other is followed by its name.
 */
export async function workOutOrder(root: string, configured: MemberConfig[]): Promise<WorkspaceOrder> {
  const problems: string[] = [];
  const members: WorkspaceOrder["members"] = [];
  const directoryOf = new Map<string, string>();
  for (const member of configured) {
    const directory = resolveMemberPath(root, member.path);
    directoryOf.set(member.path, directory);
    const read = await readMemberPackages(directory);
    for (const problem of read.problems) problems.push(`${member.path}: ${problem}`);
    members.push({ member: member.path, packages: read.packages });
  }

  const holders = new Map<string, string[]>();
  for (const { member, packages } of members) {
    for (const name of new Set(packages.map((pkg) => pkg.name))) {
      if (name !== undefined) holders.set(name, [...(holders.get(name) ?? []), member]);
    }
  }
  const heldTwice = [...holders].filter(([, held]) => held.length > 1).map(([name, held]) => ({ name, members: held })).sort((one, other) => one.name.localeCompare(other.name));

  const inside = (directory: string, path: string): boolean => path === directory || path.startsWith(directory + sep);
  const memberAt = (path: string): string | undefined => [...directoryOf].find(([, directory]) => inside(directory, path))?.[0];

  const found = new Map<string, Read>();
  const note = (from: string, to: string, name: string, how: "byName" | "byPath"): void => {
    const key = `${from}\n${to}`;
    const read = found.get(key) ?? { from, to, byName: [], byPath: [] };
    if (!read[how].includes(name)) read[how].push(name);
    found.set(key, read);
  };
  for (const { member, packages } of members) {
    const own = new Set(packages.map((pkg) => pkg.name));
    for (const pkg of packages) {
      for (const [stated, range] of Object.entries(pkg.dependencies)) {
        const name = aliasIn(range) ?? stated;
        const path = pathIn(range);
        if (path !== undefined) {
          const target = isAbsolute(path) ? path : resolve(directoryOf.get(member)!, pkg.dir, path);
          const to = memberAt(target);
          if (to === undefined) problems.push(`${member}: ${pkg.name ?? pkg.dir} names ${name} by the path ${path}, which leads to no member (${relative(root, target) || "."})`);
          else if (to !== member) note(member, to, name, "byPath");
          continue;
        }
        if (own.has(name) || range.startsWith("workspace:")) continue; // another package of the same member
        const held = (holders.get(name) ?? []).filter((holder) => holder !== member);
        if (held.length === 1) note(member, held[0], name, "byName");
        else if (held.length > 1) problems.push(`${member}: ${pkg.name ?? pkg.dir} names ${name}, which ${held.join(" and ")} both hold`);
        // Otherwise it is a third-party package.
      }
    }
  }
  const reads = [...found.values()].map((read) => ({ ...read, byName: read.byName.sort(), byPath: read.byPath.sort() }));

  return { members, reads, steps: stepsOf(members.map((entry) => entry.member), reads), heldTwice, problems };
}

/**
 * The order to build in. Members that read each other in a circle are found
 * first and taken as one unit. Each unit then comes one step after the last
 * unit it reads.
 */
function stepsOf(names: string[], reads: Read[]): WorkspaceOrder["steps"] {
  const readBy = new Map<string, string[]>(names.map((name) => [name, []]));
  for (const read of reads) readBy.get(read.from)!.push(read.to);

  // Tarjan's algorithm: every set of members that all reach each other.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const unitOf = new Map<string, number>();
  const units: string[][] = [];
  const visit = (name: string): void => {
    index.set(name, index.size);
    low.set(name, index.get(name)!);
    stack.push(name);
    onStack.add(name);
    for (const next of readBy.get(name)!) {
      if (!index.has(next)) {
        visit(next);
        low.set(name, Math.min(low.get(name)!, low.get(next)!));
      } else if (onStack.has(next)) low.set(name, Math.min(low.get(name)!, index.get(next)!));
    }
    if (low.get(name) !== index.get(name)) return;
    const unit: string[] = [];
    for (;;) {
      const member = stack.pop()!;
      onStack.delete(member);
      unitOf.set(member, units.length);
      unit.push(member);
      if (member === name) break;
    }
    units.push(unit);
  };
  for (const name of names) if (!index.has(name)) visit(name);

  // Tarjan hands a unit out after every unit it reads, so one pass gives each its step.
  const stepOf: number[] = [];
  units.forEach((unit, at) => {
    const before = unit.flatMap((name) => readBy.get(name)!).map((name) => unitOf.get(name)!).filter((other) => other !== at);
    stepOf[at] = before.length ? Math.max(...before.map((other) => stepOf[other])) + 1 : 0;
  });
  const position = new Map(names.map((name, at) => [name, at]));
  const inOrder = (unit: string[]): string[] => [...unit].sort((one, other) => position.get(one)! - position.get(other)!);
  const steps: WorkspaceOrder["steps"] = [];
  for (let step = 0; step <= Math.max(-1, ...stepOf); step++) {
    const here = units.filter((_, at) => stepOf[at] === step);
    const alone = here.filter((unit) => unit.length === 1).flat();
    if (alone.length) steps.push({ step: step + 1, members: inOrder(alone), circle: false });
    for (const unit of here.filter((entry) => entry.length > 1)) steps.push({ step: step + 1, members: inOrder(unit), circle: true });
  }
  return steps;
}
