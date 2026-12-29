// What pgit would do for a member, reduced to its essentials: install it from its own
// lockfile, link the internal packages in, and decide when its own `build` script runs.
// The same code runs in a workspace and on the build service.
//
// Nothing here knows how a member builds. It reads the member's list of packages, the
// dependencies, the lockfile and the name of one script, all of which the member also needs
// to work alone. A member uses npm or pnpm; what pgit has to know about pnpm is in pnpm.mjs.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { specifiersIn } from "../typescript-and-import-maps/import-map.mjs";
import {
  commandsOf, folderNameOf, foldersOf, hoistPlan, mayRunScripts, nameOf, packageKeyOf, planPnpmTree, readPnpmLock,
  readPnpmWorkspace, registriesOf,
} from "./pnpm.mjs";

/** Stands in for pgit's own version. The rules in this file are an input of every build. */
const RULES = "prototype-4";

/** The kinds of dependency a manifest holds. */
const KINDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

// Fixed identity and dates, and none of the user's git configuration.
const GIT_ENV = {
  GIT_AUTHOR_NAME: "Prototype",
  GIT_AUTHOR_EMAIL: "prototype@example.invalid",
  GIT_COMMITTER_NAME: "Prototype",
  GIT_COMMITTER_EMAIL: "prototype@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

export const hashOf = (...parts) => createHash("sha256").update(parts.join("\0")).digest("hex");
export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
export const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

export function listFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(directory, entry.name), join(prefix, entry.name)) : [join(prefix, entry.name)],
  );
}

export function run(command, commandArguments, settings = {}) {
  try {
    return execFileSync(command, commandArguments, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      ...settings,
      env: { ...process.env, CI: "1", ...settings.env },
    }).trim();
  } catch (error) {
    const output = `${error.stdout ?? ""}${error.stderr ?? ""}`.trim();
    throw new Error(`${command} ${commandArguments.join(" ")}\n  in ${settings.cwd ?? process.cwd()}\n${output}`);
  }
}

/** Run a command without waiting for it, so that several can run at once. */
function execute(command, commandArguments, cwd, env = {}) {
  return new Promise((settle) => {
    const child = spawn(command, commandArguments, { cwd, env: { ...process.env, CI: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => settle({ code: 1, output: String(error) }));
    child.on("close", (code) => settle({ code, output: output.trim() }));
  });
}

// ---------------------------------------------------------------------------------------
// Version ranges, as far as the fixtures use them: exact, ^ and ~
// ---------------------------------------------------------------------------------------

export function satisfies(version, range) {
  const found = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!found) return false; // a prerelease, such as a snapshot, meets no ordinary range
  const [major, minor, patch] = found.slice(1).map(Number);
  if (range === "*" || range === "") return true;
  const asked = /^([\^~]?)(\d+)\.(\d+)\.(\d+)$/.exec(range.trim());
  if (!asked) throw new Error(`this prototype does not read the range ${range}`);
  const [low0, low1, low2] = asked.slice(2).map(Number);
  const atLeast = major - low0 || minor - low1 || patch - low2;
  if (asked[1] === "") return atLeast === 0;
  if (atLeast < 0) return false;
  if (asked[1] === "~") return major === low0 && minor === low1;
  if (low0 > 0) return major === low0;
  return low1 > 0 ? major === 0 && minor === low1 : major === 0 && minor === 0 && patch === low2;
}

// ---------------------------------------------------------------------------------------
// Reading a lockfile: which of its entries a member's own packages reach
// ---------------------------------------------------------------------------------------

function fitsThisMachine(entry) {
  const fits = (allowed, actual) =>
    !allowed?.length || (allowed.some((value) => value.startsWith("!")) ? !allowed.includes(`!${actual}`) : allowed.includes(actual));
  return fits(entry.os, process.platform) && fits(entry.cpu, process.arch);
}

/** The places Node looks in for a package, from the directory of a lockfile entry upwards. */
function* lookupPlaces(key) {
  let at = key;
  for (;;) {
    yield at;
    if (at === "") return;
    const cut = at.lastIndexOf("/node_modules/");
    if (cut >= 0) at = at.slice(0, cut);
    else if (at.startsWith("node_modules/") || !at.includes("/")) at = "";
    else at = at.slice(0, at.lastIndexOf("/"));
  }
}

/** The lockfile entry a dependent gets for a name, as Node would find it in the installed tree. */
export function resolveIn(packages, from, name) {
  for (const place of lookupPlaces(from)) {
    const key = `${place ? `${place}/` : ""}node_modules/${name}`;
    if (packages[key]) return key;
  }
  return undefined;
}

/**
 * What of a lockfile is installed for a member.
 *
 * It starts at the member's own packages and follows what each depends on. An internal
 * package of another member is not followed: what the lockfile says about it, and about
 * whatever only it needs, is left out. That package gets its own member's tree.
 *
 * @param internal       every internal package name of the polyrepo
 * @param own            the names of this member's own packages
 * @param roots          lockfile keys of the packages to start from ("" is the member's root)
 * @param development    whether build-time dependencies of those packages count
 * @param everyPlatform  keep the packages of other platforms too
 */
export function planTree(lock, { internal, own, roots, development, everyPlatform = false }) {
  const packages = lock.packages;
  const place = new Set();
  const links = new Set();
  const internalLinks = new Set();
  const otherPlatform = new Set();
  const visited = new Set(roots);

  const follow = (key, withDevelopment) => {
    const entry = packages[key];
    const kinds = [entry.dependencies, entry.optionalDependencies, entry.peerDependencies, withDevelopment ? entry.devDependencies : undefined];
    for (const name of new Set(kinds.flatMap((kind) => Object.keys(kind ?? {})))) {
      if (internal.has(name) && !own.has(name)) {
        internalLinks.add(name);
        continue;
      }
      const found = resolveIn(packages, key, name);
      if (found) reach(found); // absent: an optional or peer dependency that the lockfile leaves out
    }
  };
  const reach = (key) => {
    const entry = packages[key];
    if (entry.link) {
      // Another package of the same member.
      links.add(key);
      if (!visited.has(entry.resolved)) {
        visited.add(entry.resolved);
        follow(entry.resolved, development);
      }
      return;
    }
    if (visited.has(key)) return;
    visited.add(key);
    if (!everyPlatform && !fitsThisMachine(entry)) {
      otherPlatform.add(key);
      return;
    }
    place.add(key);
    follow(key, false);
  };
  for (const root of roots) follow(root, development);

  const sorted = (set) => [...set].sort();
  return {
    place: sorted(place),
    links: sorted(links),
    internalLinks: sorted(internalLinks),
    otherPlatform: sorted(otherPlatform),
    withInstallScript: sorted(place).filter((key) => packages[key].hasInstallScript),
  };
}

/** The lockfile keys of a member's own packages: its root, and the folders it lists. */
const ownKeys = (lock) => Object.keys(lock.packages).filter((key) => !key.includes("node_modules/") && !lock.packages[key].link);

// ---------------------------------------------------------------------------------------
// The polyrepo
// ---------------------------------------------------------------------------------------

/**
 * @param here      directory of the prototype: holds repos/
 * @param work      directory to build everything in
 * @param registry  address of the registry that holds the internal packages
 * @param publish   (manifest, tarball) => void: puts a stable version into that registry
 * @param announce  (name) => void: tells that registry a name of ours, before any version of it exists
 */
export function createPolyrepo({ here, work, registry, publish, announce = () => {} }) {
  const git = (gitArguments, cwd, env = {}) => run("git", gitArguments, { cwd, env: { ...GIT_ENV, ...env } });

  // npm as the member's own package manager, without anything of the user's configuration.
  const emptyConfiguration = (label) => {
    const file = join(work, "kept", `npmrc-${label}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    return file;
  };
  const NPM_ENV = {
    NPM_CONFIG_USERCONFIG: emptyConfiguration("user"),
    NPM_CONFIG_GLOBALCONFIG: emptyConfiguration("global"),
    NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
    NPM_CONFIG_CACHE: join(work, "kept", "npm-cache"),
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NPM_CONFIG_FUND: "false",
    NPM_CONFIG_AUDIT: "false",
    NPM_CONFIG_PROGRESS: "false",
  };
  // A member can name one registry for all its names, in its own `.npmrc`. npm then asks
  // there, and nothing set here says otherwise.
  const namesItsOwnRegistry = (directory) => {
    for (let at = directory; !relative(work, at).startsWith(".."); at = dirname(at)) {
      const file = join(at, ".npmrc");
      if (existsSync(file)) return /^\s*registry\s*=/m.test(readFileSync(file, "utf8"));
    }
    return false;
  };
  const npm = (npmArguments, cwd) => run("npm", npmArguments, { cwd, env: namesItsOwnRegistry(cwd) ? { ...NPM_ENV, NPM_CONFIG_REGISTRY: undefined } : NPM_ENV });

  // pnpm as the member's own package manager, in the same way. PNPM_CMD chooses which pnpm.
  const PNPM = (process.env.PNPM_CMD ?? "pnpm").split(" ");
  const PNPM_ENV = {
    npm_config_userconfig: emptyConfiguration("user"),
    XDG_CONFIG_HOME: join(work, "kept", "pnpm", "config"),
    XDG_DATA_HOME: join(work, "kept", "pnpm", "data"),
    XDG_STATE_HOME: join(work, "kept", "pnpm", "state"),
    PNPM_HOME: join(work, "kept", "pnpm", "home"),
    npm_config_store_dir: join(work, "kept", "pnpm", "store"),
    pnpm_config_store_dir: join(work, "kept", "pnpm", "store"),
  };
  const pnpm = (pnpmArguments, cwd, env = {}) => run(PNPM[0], [...PNPM.slice(1), ...pnpmArguments], { cwd, env: { ...PNPM_ENV, ...env } });
  // pnpm can check, before it runs a script, that the installed tree is the one it made
  // itself, and install again where it is not. pgit made the tree, so pgit turns that off
  // for the scripts it runs.
  const NO_CHECK = { pnpm_config_verify_deps_before_run: "false", npm_config_verify_deps_before_run: "false" };

  const temporary = (label) => {
    mkdirSync(join(work, "temporary"), { recursive: true });
    return mkdtempSync(join(work, "temporary", `${label}-`));
  };

  /** The members, in the order they were added. */
  const members = [];
  /** The build service: every build it has made. */
  const service = { byFingerprint: new Map(), byMember: new Map(), packages: new Map(), tested: new Map(), stable: new Map() };
  /** Every `build` script that was run, for counting. */
  const scriptsRun = [];
  /** Every `test` script that was run. */
  const testsRun = [];
  /** What pgit's own install did, for counting. */
  const installed = { fetched: [], filesPlaced: 0, scriptsRun: [] };

  // -------------------------------------------------------------------------------------
  // What a member says
  // -------------------------------------------------------------------------------------

  /** A member as its files describe it: its packages, its `build` script and its lockfile. */
  function readMember(name, directory) {
    const rootFile = join(directory, "package.json");
    const root = existsSync(rootFile) ? readJson(rootFile) : undefined;
    // The package manager is the one whose files the member holds.
    const manager = existsSync(join(directory, "pnpm-lock.yaml")) || existsSync(join(directory, "pnpm-workspace.yaml")) ? "pnpm" : "npm";
    let folders;
    let lock;
    let settings = {};
    if (manager === "pnpm") {
      // pnpm reads the list from pnpm-workspace.yaml, and a pattern in it names every folder it fits.
      settings = readPnpmWorkspace(directory);
      folders = foldersOf(directory, settings.packages);
      const lockFile = join(directory, "pnpm-lock.yaml");
      lock = existsSync(lockFile) ? readPnpmLock(lockFile, registriesOf(directory)) : undefined;
    } else {
      const listed = [root?.workspaces ?? []].flat();
      if (listed.some((folder) => typeof folder !== "string" || folder.includes("*"))) {
        throw new Error(`${name} lists its packages with a pattern, which this prototype does not read for npm`);
      }
      folders = listed.map((folder) => folder.replace(/^\.\//, "").replace(/\/$/, ""));
      const lockFile = join(directory, "package-lock.json");
      lock = existsSync(lockFile) ? readJson(lockFile) : undefined;
    }
    const packages = [".", ...folders]
      .filter((dir) => existsSync(join(directory, dir, "package.json")))
      .map((dir) => {
        const manifest = readJson(join(directory, dir, "package.json"));
        return { name: manifest.name, member: name, dir, key: dir === "." ? "" : dir, manifest, private: Boolean(manifest.private) };
      });
    return { name, manager, settings, packages, build: root?.scripts?.build, test: root?.scripts?.test, lock };
  }

  const everyPackage = () => members.flatMap((member) => member.packages);
  const byName = (name) => everyPackage().find((pkg) => pkg.name === name);
  const memberNamed = (name) => members.find((member) => member.name === name);
  const internalNames = () => new Set(everyPackage().map((pkg) => pkg.name));
  const ownNames = (member) => new Set(member.packages.map((pkg) => pkg.name));
  const published = (member) => member.packages.filter((pkg) => !pkg.private);

  /**
   * The packages of its own member that a package names with `workspace:*`. The published
   * package names each of them at one exact number, and pgit writes that number in. Only
   * a published package counts.
   */
  function pinnedBy(member, pkg) {
    const names = new Set(published(member).map((other) => other.name));
    const pinned = KINDS.flatMap((kind) => Object.entries(pkg.manifest[kind] ?? {}).filter(([name, range]) => range === "workspace:*" && names.has(name)));
    return [...new Set(pinned.map(([name]) => name))].sort();
  }

  /**
   * The lockstep groups of a member: its published packages that name each other with
   * `workspace:*`, through any number of packages. A package that is not published is in
   * no group and joins none.
   *
   * @returns  every group of two packages or more, as a sorted list of names
   */
  function groupsOf(member) {
    const leader = new Map(published(member).map((pkg) => [pkg.name, pkg.name]));
    const leaderOf = (name) => (leader.get(name) === name ? name : leaderOf(leader.get(name)));
    for (const pkg of published(member)) for (const name of pinnedBy(member, pkg)) leader.set(leaderOf(pkg.name), leaderOf(name));
    const groups = new Map();
    for (const name of leader.keys()) groups.set(leaderOf(name), [...(groups.get(leaderOf(name)) ?? []), name]);
    return [...groups.values()].filter((group) => group.length > 1).map((group) => group.sort()).sort();
  }
  /** The lockstep group of a package, or the package by itself. */
  const groupOf = (member, name) => groupsOf(member).find((group) => group.includes(name)) ?? [name];

  /** The names a package depends on: to run, and with `forBuilding` also to build. */
  const namedBy = (pkg, forBuilding) =>
    Object.keys({
      ...pkg.manifest.dependencies,
      ...pkg.manifest.optionalDependencies,
      ...pkg.manifest.peerDependencies,
      ...(forBuilding ? pkg.manifest.devDependencies : {}),
    });

  /**
   * Every package of another member that this member reads: what its packages need to run
   * or to build, and what those need to run in turn.
   */
  function readsOf(member) {
    const own = ownNames(member);
    const reads = new Set();
    const visit = (name) => {
      if (own.has(name) || reads.has(name) || !byName(name)) return;
      reads.add(name);
      for (const next of namedBy(byName(name), false)) visit(next);
    };
    for (const pkg of member.packages) for (const name of namedBy(pkg, true)) visit(name);
    // An internal package that only a third-party package of the member asks for is read too.
    if (member.lock) {
      const all = { internal: internalNames(), own, development: true, everyPlatform: true };
      const plan =
        member.manager === "pnpm"
          ? planPnpmTree(member.lock, { ...all, importers: member.packages.map((pkg) => pkg.dir) })
          : planTree(member.lock, { ...all, roots: ownKeys(member.lock) });
      for (const name of plan.internalLinks) visit(name);
    }
    return [...reads].sort();
  }
  const membersReadBy = (member) => [...new Set(readsOf(member).map((name) => byName(name).member))].sort();

  /** Whether a member would have to be built before itself. */
  function inCircle(member, others = members) {
    const lookup = (name) => (name === member.name ? member : others.find((other) => other.name === name));
    const seen = new Set();
    const reaches = (name) =>
      membersReadBy(lookup(name)).some((next) => next === member.name || (!seen.has(next) && seen.add(next) && reaches(next)));
    return reaches(member.name);
  }

  // -------------------------------------------------------------------------------------
  // The install: a tree per member, made from the member's own lockfile
  // -------------------------------------------------------------------------------------

  const storeDirectory = join(work, "kept", "store");
  const fetching = new Map();

  /** One unpacked copy of a third-party package on this machine, by its checksum. */
  const storePathOf = (entry) => join(storeDirectory, hashOf(entry.integrity ?? entry.resolved));

  function storedCopyOf(entry) {
    const id = hashOf(entry.integrity ?? entry.resolved);
    const kept = storePathOf(entry);
    if (existsSync(kept)) return kept;
    if (!fetching.has(id)) {
      fetching.set(
        id,
        (async () => {
          const response = await fetch(entry.resolved);
          if (!response.ok) throw new Error(`${entry.resolved} answered ${response.status}`);
          const bytes = Buffer.from(await response.arrayBuffer());
          const checksum = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
          if (entry.integrity && !entry.integrity.split(" ").includes(checksum)) {
            throw new Error(`${entry.resolved} does not have the checksum its lockfile gives`);
          }
          mkdirSync(storeDirectory, { recursive: true });
          const scratch = mkdtempSync(join(storeDirectory, "incoming-"));
          writeFileSync(join(scratch, "package.tgz"), bytes);
          mkdirSync(join(scratch, "files"));
          execFileSync("tar", ["-xzf", "package.tgz", "-C", "files", "--strip-components=1"], { cwd: scratch });
          if (!existsSync(kept)) renameSync(join(scratch, "files"), kept);
          rmSync(scratch, { recursive: true, force: true });
          installed.fetched.push(entry.resolved);
          return kept;
        })(),
      );
    }
    return fetching.get(id);
  }

  /** Put a stored package in place without copying a file. */
  function linkTree(from, to) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const source = join(from, entry.name);
      const target = join(to, entry.name);
      if (entry.isDirectory()) linkTree(source, target);
      else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(source), target);
      else {
        linkSync(source, target);
        installed.filesPlaced++;
      }
    }
  }

  /**
   * Run the install scripts of a third-party package, as npm does after it has put every
   * package in place. An optional package whose script fails is taken out again.
   */
  async function runInstallScripts(key, entry, directory, place = join(directory, key)) {
    const scripts = readJson(join(place, "package.json")).scripts ?? {};
    const commands = [];
    for (let at = place; at.startsWith(directory); at = dirname(at)) commands.push(join(at, "node_modules", ".bin"));
    for (const event of ["preinstall", "install", "postinstall"]) {
      if (!scripts[event]) continue;
      const result = await execute("sh", ["-c", scripts[event]], place, {
        PATH: `${commands.join(":")}:${process.env.PATH}`,
        INIT_CWD: directory,
        npm_lifecycle_event: event,
        npm_package_name: entry.name ?? key.slice(key.lastIndexOf("node_modules/") + 13),
      });
      installed.scriptsRun.push({ key, event, directory });
      if (result.code === 0) continue;
      if (!entry.optional) throw new Error(`the ${event} script of ${key} failed in ${directory}\n${result.output}`);
      rmSync(place, { recursive: true, force: true });
      return;
    }
  }

  const linkTo = (target, link) => {
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { recursive: true, force: true });
    symlinkSync(relative(dirname(link), target), link);
  };

  /**
   * Make the installed tree of a member, in the layout npm gives it.
   *
   * @param directory  where the member lies: its checkout, or its place as a package
   * @param lock       its lockfile, or for a packaged member the part of it that it runs with
   * @param roots      lockfile keys of the packages that are present
   * @param placeOf    name of an internal package -> where it lies in this workspace
   */
  async function installMember({ member, directory, lock, roots, development, placeOf }) {
    if (member.manager === "pnpm") return installPnpmMember({ member, directory, lock, importers: roots, development, placeOf });
    const plan = planTree(lock, { internal: internalNames(), own: ownNames(member), roots, development });
    for (const key of ["", ...ownKeys(lock)]) rmSync(join(directory, key, "node_modules"), { recursive: true, force: true });

    const kept = new Map(await Promise.all(plan.place.filter((key) => !lock.packages[key].inBundle).map(async (key) => [key, await storedCopyOf(lock.packages[key])])));
    // A package with an install script changes its own files, so it gets a copy of its own.
    // Every other file is shared with every other tree on this machine.
    const withScript = (key) => Boolean(lock.packages[key].hasInstallScript);
    for (const [key, copy] of kept) {
      if (withScript(key)) cpSync(copy, join(directory, key), { recursive: true });
      else linkTree(copy, join(directory, key));
    }
    for (const key of kept.keys()) {
      // The commands a package offers, where npm puts them.
      const modules = key.slice(0, key.lastIndexOf("node_modules/") + "node_modules".length);
      for (const [command, file] of Object.entries(lock.packages[key].bin ?? {})) {
        chmodSync(join(directory, key, file), 0o755);
        linkTo(join(directory, key, file), join(directory, modules, ".bin", command));
      }
    }
    // The member's own packages. npm links every one of them into the tree, whether or
    // not another package of the member depends on it.
    for (const key of Object.keys(lock.packages).filter((entry) => lock.packages[entry].link)) {
      if (existsSync(join(directory, lock.packages[key].resolved))) linkTo(join(directory, lock.packages[key].resolved), join(directory, key));
    }
    // The packages of other members: one place each, wherever the lockfile would have put a copy.
    const outward = [];
    for (const name of plan.internalLinks) outward.push([join(directory, "node_modules", name), placeOf(name)]);
    for (const [link, target] of outward) linkTo(target, link);
    for (const key of [...kept.keys()].filter(withScript)) await runInstallScripts(key, lock.packages[key], directory);
    return { ...plan, outward };
  }

  /**
   * Make the installed tree of a member that uses pnpm, in the layout pnpm gives it.
   *
   * Every package lies once, in a folder of its own below `node_modules/.pnpm`, with a link
   * beside it for each thing it depends on. Each of the member's own packages gets a link
   * for each thing it declares, and for nothing else.
   *
   * @param importers  the folders of the member's packages that are present
   */
  async function installPnpmMember({ member, directory, lock, importers, development, placeOf }) {
    const plan = planPnpmTree(lock, { internal: internalNames(), own: ownNames(member), importers, development });
    for (const id of new Set([".", ...Object.keys(lock.importers)])) rmSync(join(directory, id, "node_modules"), { recursive: true, force: true });
    const virtual = join(directory, "node_modules", ".pnpm");
    const besideOf = (key) => join(virtual, folderNameOf(key), "node_modules");
    const placeIn = (key) => join(besideOf(key), nameOf(key));

    const outward = [];
    const linkOut = (name, link) => {
      outward.push([link, placeOf(name)]);
      linkTo(placeOf(name), link);
    };
    const kept = new Map(await Promise.all(plan.place.map(async (key) => [key, await storedCopyOf(lock.packages[packageKeyOf(key)])])));
    const manifests = new Map([...kept].map(([key, copy]) => [key, readJson(join(copy, "package.json"))]));
    // pnpm's lockfile does not say which packages have an install script: the package does.
    // And pnpm runs such a script only where the member allows it by name.
    const settings = lock.settings?.pgit ?? member.settings;
    const hasScript = (key) => ["preinstall", "install", "postinstall"].some((event) => manifests.get(key).scripts?.[event]);
    const withScript = (key) => hasScript(key) && mayRunScripts(settings, nameOf(key));
    for (const [key, copy] of kept) {
      if (withScript(key)) cpSync(copy, placeIn(key), { recursive: true });
      else linkTree(copy, placeIn(key));
    }

    // Beside each package: a link for each thing it depends on.
    for (const key of plan.place) {
      const { links, own, internal } = plan.bySnapshot[key];
      for (const [name, child] of Object.entries(links)) linkTo(placeIn(child), join(besideOf(key), name));
      for (const [name, path] of Object.entries(own)) linkTo(join(directory, path), join(besideOf(key), name));
      for (const name of internal) linkOut(name, join(besideOf(key), name));
    }
    // In each of the member's own packages: a link for each thing it declares. Another
    // package of the member is a link to its folder, and a package of another member a link
    // to its one place in the workspace.
    for (const id of importers) {
      const links = plan.byImporter[id];
      if (!links) continue;
      const modules = join(directory, id, "node_modules");
      for (const [name, key] of Object.entries(links.links)) linkTo(placeIn(key), join(modules, name));
      for (const [name, path] of Object.entries(links.own)) if (existsSync(join(directory, id, path))) linkTo(join(directory, id, path), join(modules, name));
      for (const name of links.internal) linkOut(name, join(modules, name));
    }
    // What pnpm hoists, for third-party packages that use what they do not declare.
    const projects = member.packages.filter((pkg) => pkg.dir !== "." && pkg.name && importers.includes(pkg.dir)).map((pkg) => ({ id: pkg.dir, name: pkg.name }));
    const hoisted = hoistPlan(lock, plan, { importers, projects });
    const hoistDirectory = join(virtual, "node_modules");
    for (const [name, target] of hoisted) {
      if (target.key) linkTo(placeIn(target.key), join(hoistDirectory, name));
      else if (target.own !== undefined) linkTo(join(directory, target.own), join(hoistDirectory, name));
      else linkOut(target.internal, join(hoistDirectory, name));
    }
    // The commands: of what each own package declares, of what is hoisted, and, for a
    // package that runs an install script, its own and those of what it depends on. pnpm
    // writes a small script for each; a link does here.
    const commands = (key, modules) => {
      for (const [command, file] of Object.entries(commandsOf(manifests.get(key)))) {
        chmodSync(join(placeIn(key), file), 0o755);
        linkTo(join(placeIn(key), file), join(modules, ".bin", command));
      }
    };
    for (const id of importers) for (const key of Object.values(plan.byImporter[id]?.links ?? {})) commands(key, join(directory, id, "node_modules"));
    for (const target of hoisted.values()) if (target.key) commands(target.key, hoistDirectory);
    for (const key of plan.place.filter(withScript)) for (const each of [key, ...Object.values(plan.bySnapshot[key].links)]) commands(each, join(placeIn(key), "node_modules"));

    for (const key of plan.place.filter(withScript)) await runInstallScripts(key, { optional: lock.snapshots[key].optional, name: nameOf(key) }, directory, placeIn(key));
    return { ...plan, outward };
  }

  /** The part of pnpm's lockfile that a member's published packages need to run, for every platform. */
  function runtimePartOfPnpm(member) {
    const importers = published(member).map((pkg) => pkg.dir).filter((id) => member.lock.importers[id]);
    const plan = planPnpmTree(member.lock, { internal: internalNames(), own: ownNames(member), importers, development: false, everyPlatform: true });
    const pick = (from, keys) => Object.fromEntries(keys.map((key) => [key, from[key]]));
    return {
      lockfileVersion: member.lock.lockfileVersion,
      // What the member says about install scripts goes along: it decides for its packages wherever they are installed.
      settings: { pgit: { allowBuilds: member.settings.allowBuilds, onlyBuiltDependencies: member.settings.onlyBuiltDependencies } },
      importers: Object.fromEntries(
        importers.map((id) => {
          const { devDependencies, ...rest } = member.lock.importers[id];
          return [id, rest];
        }),
      ),
      packages: pick(member.lock.packages, [...new Set(plan.place.map(packageKeyOf))]),
      snapshots: pick(member.lock.snapshots, plan.place),
    };
  }

  /** The part of a lockfile that a member's published packages need to run, for every platform. */
  function runtimePartOf(member) {
    if (member.manager === "pnpm") return runtimePartOfPnpm(member);
    const roots = published(member).map((pkg) => pkg.key);
    const plan = planTree(member.lock, { internal: internalNames(), own: ownNames(member), roots, development: false, everyPlatform: true });
    const packages = {};
    for (const key of roots) {
      const { devDependencies, ...entry } = member.lock.packages[key];
      packages[key] = entry;
    }
    for (const key of plan.place) packages[key] = member.lock.packages[key];
    // The links between the member's own packages, as far as both ends are published.
    for (const [key, entry] of Object.entries(member.lock.packages)) {
      if (entry.link && roots.includes(entry.resolved)) packages[key] = entry;
    }
    return { lockfileVersion: member.lock.lockfileVersion, packages };
  }

  // -------------------------------------------------------------------------------------
  // A workspace: some members as source, the others as packages
  // -------------------------------------------------------------------------------------

  const checkoutOf = (workspace, member) => join(workspace.root, member.name);
  const packagedPlaceOf = (workspace, member) => join(workspace.root, ".polygit", "packages", member.name);
  const directoryOf = (workspace, member) => (workspace.source.has(member.name) ? checkoutOf(workspace, member) : packagedPlaceOf(workspace, member));
  /** The one place of an internal package in a workspace. */
  const placeOf = (workspace, name) => join(directoryOf(workspace, memberNamed(byName(name).member)), byName(name).dir);

  /** Unpack the packages of a member where its checkout would be, and install what they run with. */
  async function layOutAsPackage(workspace, member) {
    const record = service.byMember.get(member.name);
    const directory = packagedPlaceOf(workspace, member);
    rmSync(directory, { recursive: true, force: true });
    for (const pkg of published(member)) {
      mkdirSync(join(directory, pkg.dir), { recursive: true });
      execFileSync("tar", ["-xzf", record.packages[pkg.name].tarball, "-C", join(directory, pkg.dir), "--strip-components=1"]);
    }
    await installMember({
      member,
      directory,
      lock: record.runtimeLock,
      roots: published(member).map((pkg) => (member.manager === "pnpm" ? pkg.dir : pkg.key)),
      development: false,
      placeOf: (name) => placeOf(workspace, name),
    });
  }

  const treeNoteOf = (workspace, memberName) => join(workspace.root, ".polygit", "trees", `${memberName}.json`);
  /** What a member's tree is made from: its lockfile. */
  const treeInputsOf = (directory) => hashOf(...["pnpm-lock.yaml", "package-lock.json"].map((file) => (existsSync(join(directory, file)) ? readFileSync(join(directory, file), "utf8") : "")));

  /** Install a member held as source from the lockfile in its checkout, as it is right now. */
  async function installSource(workspace, memberName) {
    const directory = join(workspace.root, memberName);
    const member = readMember(memberName, directory);
    const roots = member.manager === "pnpm" ? member.packages.map((pkg) => pkg.dir) : ownKeys(member.lock);
    const plan = await installMember({ member, directory, lock: member.lock, roots, development: true, placeOf: (name) => placeOf(workspace, name) });
    // The note is pgit's own and lies outside the member: what the tree was made from, and
    // every link in it that leads to another member.
    writeJson(treeNoteOf(workspace, memberName), { inputs: treeInputsOf(directory), outward: plan.outward.map(([link, target]) => [relative(workspace.root, link), relative(workspace.root, target)]) });
    return plan;
  }

  /**
   * Whether the tree of a member held as source is still the one pgit made. The member's
   * own package manager, run by hand, installs the tree its own way: with a copy from the
   * registry where pgit had put a link to another member.
   *
   * @returns  why the tree has to be made again, or nothing
   */
  function treeProblemOf(workspace, memberName) {
    const directory = join(workspace.root, memberName);
    const noteFile = treeNoteOf(workspace, memberName);
    if (!existsSync(noteFile)) return "pgit has not made it";
    const note = readJson(noteFile);
    if (note.inputs !== treeInputsOf(directory)) return "its lockfile has changed";
    for (const [link, target] of note.outward) {
      const at = join(workspace.root, link);
      const leadsTo = existsSync(at) ? realpathSync(at) : undefined;
      if (leadsTo !== realpathSync(join(workspace.root, target))) return `${link} no longer leads to ${target}`;
    }
    return undefined;
  }

  /**
   * Whether a script run by hand leaves the tree of a member held as source alone. pnpm
   * can install before it runs a script, where it finds a tree it did not make itself. A
   * member that uses pnpm says in its own `pnpm-workspace.yaml` that pnpm is not to:
   * `false`, or `warn`, which only says so. What pnpm does where nothing is said differs
   * between its versions, so saying nothing counts as leaving it on.
   *
   * @returns  what pgit says about the member, or nothing
   */
  function scriptProblemOf(workspace, memberName) {
    if (memberNamed(memberName).manager !== "pnpm") return undefined;
    const stated = readPnpmWorkspace(join(workspace.root, memberName)).verifyDepsBeforeRun;
    if (stated === false || stated === "warn") return undefined;
    return stated === undefined
      ? "pnpm-workspace.yaml does not say verifyDepsBeforeRun: false, so pnpm may install before a script run by hand"
      : `pnpm-workspace.yaml says verifyDepsBeforeRun: ${stated}, so a script run by hand does not run in the tree pgit made`;
  }

  /**
   * @param source   names of the members held as source
   * @param present  names of the members that are there at all; by default every member
   */
  async function createWorkspace({ name, area = "workspaces", source, present = members.map((member) => member.name), clone = {} }) {
    const root = join(work, area, name);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    const workspace = { name, root, source: new Set(source), present };
    for (const memberName of present.filter((entry) => workspace.source.has(entry))) {
      const { origin, commit } = clone[memberName] ?? memberNamed(memberName);
      git(["clone", "--quiet", origin, join(root, memberName)], work);
      git(["checkout", "--quiet", "--detach", commit], join(root, memberName));
    }
    for (const memberName of present.filter((entry) => !workspace.source.has(entry))) await layOutAsPackage(workspace, memberNamed(memberName));
    for (const memberName of present.filter((entry) => workspace.source.has(entry))) await installSource(workspace, memberName);
    return workspace;
  }

  /** Put a checkout back to its recorded commit. Built files and installed packages stay. */
  function restore(workspace, memberName) {
    const directory = join(workspace.root, memberName);
    git(["checkout", "--quiet", "--force", "--detach", memberNamed(memberName).commit], directory);
    git(["clean", "--quiet", "-fd"], directory);
  }

  // -------------------------------------------------------------------------------------
  // The fingerprint of a build: everything it is built from
  // -------------------------------------------------------------------------------------

  /**
   * The content of a checkout as it is right now: committed or not, tracked or new, and
   * without what git ignores. Equal content gives the same name as a commit of it would.
   */
  function treeOfCheckout(directory) {
    const env = { GIT_INDEX_FILE: join(temporary("index"), "index") };
    git(["read-tree", "HEAD"], directory, env);
    git(["add", "--all"], directory, env);
    return git(["write-tree"], directory, env);
  }

  /**
   * @param tree      the content of the member, its `build` script and its lockfile among it
   * @param digestOf  name of an internal package -> the digest of its built files
   */
  function fingerprintOf(member, tree, digestOf) {
    return hashOf(JSON.stringify({ rules: RULES, node: process.version, tree, internal: readsOf(member).map((name) => [name, digestOf(name)]) }));
  }

  /** What a build wrote: the files git ignores, apart from the installed packages. */
  function builtFilesOf(directory) {
    const files = [];
    for (const entry of git(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"], directory).split("\n").filter(Boolean)) {
      if (entry.split("/").includes("node_modules")) continue;
      if (entry.endsWith("/")) files.push(...listFiles(join(directory, entry)).map((file) => join(entry, file)));
      else files.push(entry);
    }
    return files.filter((file) => !file.split("/").includes("node_modules")).sort();
  }

  // -------------------------------------------------------------------------------------
  // One build, and what is checked about it
  // -------------------------------------------------------------------------------------

  /** Run a member's own `build` script, the way its package manager runs it. A member without one has nothing to build. */
  async function runBuild(member, directory) {
    if (!member.build) return { ok: true, output: "" };
    scriptsRun.push({ member: member.name, directory });
    const result =
      member.manager === "pnpm"
        ? await execute(PNPM[0], [...PNPM.slice(1), "run", "build"], directory, { ...PNPM_ENV, ...NO_CHECK })
        : await execute("npm", ["run", "build"], directory, NPM_ENV);
    return { ok: result.code === 0, output: result.output };
  }

  /** Run a member's own `test` script, the way its package manager runs it. A member without one has nothing to test. */
  async function runTest(member, directory) {
    if (!member.test) return { ok: true, output: "" };
    testsRun.push({ member: member.name, directory });
    const result =
      member.manager === "pnpm"
        ? await execute(PNPM[0], [...PNPM.slice(1), "run", "test"], directory, { ...PNPM_ENV, ...NO_CHECK })
        : await execute("npm", ["run", "test"], directory, NPM_ENV);
    return { ok: result.code === 0, output: result.output };
  }

  /** The files inside a tarball, as a map from path to bytes. */
  function filesOf(tarball) {
    const directory = temporary("unpacked");
    execFileSync("tar", ["-xzf", tarball, "-C", directory, "--strip-components=1"]);
    return new Map(listFiles(directory).sort().map((file) => [file, readFileSync(join(directory, file))]));
  }

  /**
   * A hash over a package's files, with the version field left out, and with the order in
   * which its manifest lists dependencies left out too: pnpm 10 writes them in an order
   * that changes from one run to the next.
   *
   * @param pinned  the packages of its lockstep group that it names at one exact number.
   *                That number is written in like its own version, and left out like it.
   */
  function digestOfFiles(files, pinned = []) {
    const hash = createHash("sha256");
    for (const [file, content] of files) {
      let bytes = content;
      if (file === "package.json") {
        const manifest = JSON.parse(bytes.toString("utf8"));
        delete manifest.version;
        for (const kind of KINDS) {
          if (!manifest[kind]) continue;
          for (const name of pinned) if (manifest[kind][name] !== undefined) manifest[kind][name] = "";
          manifest[kind] = Object.fromEntries(Object.entries(manifest[kind]).sort(([one], [other]) => (one < other ? -1 : 1)));
        }
        bytes = Buffer.from(JSON.stringify(manifest));
      }
      hash.update(file).update("\0").update(bytes).update("\0");
    }
    return hash.digest("hex");
  }

  /** Every import in the files of a package must stay inside it or name a dependency it declares to run. */
  function undeclaredImports(files) {
    const manifest = JSON.parse(files.get("package.json").toString("utf8"));
    const declared = new Set([manifest.name, ...Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies })]);
    const problems = [];
    for (const [file, content] of files) {
      if (!/\.(js|d\.ts)$/.test(file)) continue;
      for (const specifier of specifiersIn(content.toString("utf8"))) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(specifier)) continue; // node:fs and the like
        if (specifier.startsWith(".")) {
          if (relative(".", join(dirname(file), specifier)).startsWith("..")) problems.push(`${manifest.name}: ${file} imports ${specifier}, which is outside the package`);
          continue;
        }
        const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        if (!declared.has(name)) problems.push(`${manifest.name}: ${file} imports ${name}, which is not among its dependencies`);
      }
    }
    return problems;
  }

  /** Pack every published package of a member as it lies there, and name its content. */
  function packagesOf(member, directory) {
    const packed = {};
    const problems = [];
    for (const pkg of published(member)) {
      const destination = temporary("packed");
      // A package is packed by its member's own package manager. pnpm writes the versions
      // of the member's other packages in where the source says `workspace:`.
      if (member.manager === "pnpm") pnpm(["pack", "--pack-destination", destination], join(directory, pkg.dir), NO_CHECK);
      else npm(["pack", "--ignore-scripts", "--pack-destination", destination], join(directory, pkg.dir));
      const tarball = join(destination, readdirSync(destination).find((entry) => entry.endsWith(".tgz")));
      const files = filesOf(tarball);
      packed[pkg.name] = { tarball, digest: digestOfFiles(files, pinnedBy(member, pkg)), files: [...files.keys()] };
      problems.push(...undeclaredImports(files));
    }
    return { packed, problems };
  }

  /**
   * Build a member where it lies and pack its packages. A build that writes a file git does
   * not ignore changes what the member is made of, so it is refused.
   */
  async function buildAndPack(member, directory) {
    const before = treeOfCheckout(directory);
    const build = await runBuild(member, directory);
    if (!build.ok) return { failed: true, output: build.output, problems: [] };
    if (treeOfCheckout(directory) !== before) {
      const stray = git(["status", "--porcelain"], directory);
      return { failed: true, output: build.output, problems: [`its build wrote files that git does not ignore: ${stray.replace(/\s+/g, " ")}`] };
    }
    const { packed, problems } = packagesOf(member, directory);
    return { failed: problems.length > 0, output: build.output, problems, packed, builtFiles: builtFilesOf(directory) };
  }

  // -------------------------------------------------------------------------------------
  // The build service: one member at a time, alone
  // -------------------------------------------------------------------------------------

  /**
   * Build a member from a commit. It has its own files, and the packages of the members it
   * reads, installed as packages. No other member is there.
   *
   * @param origin, commit  where to build from; by default the member's recorded commit
   * @param keep            whether others may then install and fetch this build
   */
  async function buildOnService(memberName, { origin, commit, label = "first", keep = true } = {}) {
    const recorded = memberNamed(memberName);
    const from = { origin: origin ?? recorded.origin, commit: commit ?? recorded.commit };
    // Read what the member says at that commit, before anything is laid out.
    const probe = join(temporary("probe"), memberName);
    git(["clone", "--quiet", from.origin, probe], work);
    git(["checkout", "--quiet", "--detach", from.commit], probe);
    const member = { ...readMember(memberName, probe), ...from };

    const workspace = await createWorkspace({
      name: `${memberName}-${label}`,
      area: "service",
      source: [memberName],
      present: [...membersReadBy(member), memberName],
      clone: { [memberName]: from },
    });
    const directory = checkoutOf(workspace, member);
    const fingerprint = fingerprintOf(member, treeOfCheckout(directory), (name) => service.packages.get(name).digest);
    const result = await buildAndPack(member, directory);
    if (result.failed) return { member: memberName, fingerprint, ...result };

    const record = { member: memberName, fingerprint, builtFiles: result.builtFiles, packages: {}, runtimeLock: member.lock ? runtimePartOf(member) : { packages: {} } };
    record.built = join(work, "service-built", fingerprint);
    for (const file of result.builtFiles) cpSync(join(directory, file), join(record.built, file), { recursive: true });
    for (const pkg of published(member)) {
      const kept = join(work, "service-packages", `${pkg.name.replace("/", "+")}-${fingerprint.slice(0, 12)}.tgz`);
      mkdirSync(dirname(kept), { recursive: true });
      cpSync(result.packed[pkg.name].tarball, kept);
      // Until it is published, a package carries the number it declares. The record says
      // which packages are in its lockstep group: the package itself does not.
      record.packages[pkg.name] = {
        tarball: kept, packed: kept, digest: result.packed[pkg.name].digest, files: result.packed[pkg.name].files,
        version: pkg.manifest.version, declared: pkg.manifest.version, group: groupOf(member, pkg.name), pinned: pinnedBy(member, pkg),
      };
    }
    if (keep) {
      service.byFingerprint.set(fingerprint, record);
      service.byMember.set(memberName, record);
      for (const [name, entry] of Object.entries(record.packages)) service.packages.set(name, entry);
    }
    return record;
  }

  // -------------------------------------------------------------------------------------
  // Tests, and what CI does
  // -------------------------------------------------------------------------------------

  /** Test a member held as source in a workspace, once it is up to date. */
  async function testIn(workspace, memberName) {
    const directory = join(workspace.root, memberName);
    return runTest(readMember(memberName, directory), directory);
  }

  /**
   * Test a member on the service, as it was last built there: alone, with its built files,
   * against the packages of the members it reads. The result is kept under the fingerprint
   * of the build, so the same inputs are never tested twice.
   */
  async function testOnService(memberName) {
    const member = memberNamed(memberName);
    const record = service.byMember.get(memberName);
    const workspace = await createWorkspace({ name: `${memberName}-test-${service.tested.size}`, area: "service", source: [memberName], present: [...membersReadBy(member), memberName] });
    const directory = checkoutOf(workspace, member);
    for (const file of record.builtFiles) cpSync(join(record.built, file), join(directory, file), { recursive: true });
    const result = await runTest(member, directory);
    service.tested.set(record.fingerprint, { member: memberName, ...result });
    return result;
  }

  /** A push: the polyrepo now names another commit of a member. By itself it builds and tests nothing. */
  function push(memberName, { origin, commit }) {
    const probe = join(temporary("pushed"), memberName);
    git(["clone", "--quiet", origin, probe], work);
    git(["checkout", "--quiet", "--detach", commit], probe);
    members[members.findIndex((member) => member.name === memberName)] = { ...readMember(memberName, probe), origin, commit };
  }

  /**
   * What CI does with the polycommit as it is now. It goes through the members in the
   * order they read each other. A member whose inputs the service has not built is built.
   * A member whose inputs have no test result is tested. Everything else was done before.
   */
  async function ci() {
    const built = [];
    const tested = [];
    const failed = [];
    const done = new Map();
    const visit = async (name) => {
      if (done.has(name)) return done.get(name);
      const member = memberNamed(name);
      let ok = true;
      for (const dependency of membersReadBy(member)) ok = (await visit(dependency)) && ok;
      done.set(name, false);
      if (!ok) return false; // a member it reads does not build: there is nothing to build this one against
      const tree = git(["rev-parse", `${member.commit}^{tree}`], member.origin);
      const fingerprint = fingerprintOf(member, tree, (packageName) => service.packages.get(packageName).digest);
      const known = service.byFingerprint.get(fingerprint);
      if (known) {
        // Built before, perhaps for an earlier polycommit: that build is the one in use again.
        service.byMember.set(name, known);
        for (const [packageName, entry] of Object.entries(known.packages)) service.packages.set(packageName, entry);
      } else {
        const record = await buildOnService(name, { label: `ci-${built.length}-${scriptsRun.length}` });
        if (record.failed) {
          failed.push({ member: name, step: "build", output: `${record.output ?? ""}\n${(record.problems ?? []).join("\n")}` });
          return false;
        }
        built.push(name);
      }
      if (!service.tested.has(fingerprint)) {
        const result = await testOnService(name);
        tested.push(name);
        if (!result.ok) failed.push({ member: name, step: "test", output: result.output });
      } else if (!service.tested.get(fingerprint).ok) failed.push({ member: name, step: "test", output: service.tested.get(fingerprint).output });
      done.set(name, true);
      return true;
    };
    for (const member of [...members]) await visit(member.name);
    return { built, tested, failed, passed: failed.length === 0 };
  }

  // -------------------------------------------------------------------------------------
  // Adding a member to the polyrepo, the way it would come about
  // -------------------------------------------------------------------------------------

  /**
   * Create a member's repository from its fixture. Its lockfile is written by npm, as the
   * member's own developers would have it written, and committed with the rest.
   *
   * @returns  what npm said when it could not write the lockfile, or nothing
   */
  function createOrigin(memberName) {
    const origin = join(work, "origins", memberName);
    rmSync(origin, { recursive: true, force: true });
    cpSync(join(here, "repos", memberName), origin, { recursive: true });
    // Where the member's package manager finds our packages is said in its own `.npmrc`:
    // one line for the scope, or one line that sends every name to our registry.
    const ownNpmrc = join(origin, ".npmrc");
    if (existsSync(ownNpmrc)) writeFileSync(ownNpmrc, readFileSync(ownNpmrc, "utf8").replaceAll("REGISTRY", registry));
    else writeFileSync(ownNpmrc, `@poly:registry=${registry}/\n`);
    // The registry is told a new name at the push that brings it, before any version of it
    // exists. From then on it never passes that name on.
    for (const pkg of readMember(memberName, origin).packages.filter((entry) => !entry.private)) announce(pkg.name);
    try {
      if (existsSync(join(origin, "pnpm-workspace.yaml"))) pnpm(["install", "--lockfile-only", "--no-frozen-lockfile"], origin);
      else npm(["install", "--package-lock-only", "--ignore-scripts"], origin);
    } catch (error) {
      return { refused: String(error.message) };
    }
    git(["init", "--quiet", "--initial-branch=main"], origin);
    git(["add", "--all"], origin);
    git(["commit", "--quiet", "--message", `Initial ${memberName}`], origin);
    const member = { ...readMember(memberName, origin), origin, commit: git(["rev-parse", "HEAD"], origin) };
    members.push(member);
    return { member };
  }

  // -------------------------------------------------------------------------------------
  // Stable versions: which number a content gets, and what is written into the package
  // -------------------------------------------------------------------------------------

  /** The manifest inside a packed package. It is what is published: packing can have changed it. */
  const manifestIn = (tarball) => JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }));
  const newestOf = (versions) => [...versions].sort((one, other) => one.localeCompare(other, undefined, { numeric: true })).at(-1);

  /**
   * Write a number into a packed package: as its own version, and as the version of each
   * package of its lockstep group that it names. The member's package manager wrote the
   * numbers that the source declares, and publishing gives numbers without a commit, so
   * those can be behind. Every other byte of the archive stays as it was packed.
   *
   * @returns  the package with the number in it; the same file where nothing had to be written
   */
  function stamped(tarball, number, pinned) {
    const archive = gunzipSync(readFileSync(tarball));
    const textAt = (header, from, length) => header.subarray(from, from + length).toString("latin1").replace(/\0[^]*$/, "");
    const parts = [];
    let wrote = false;
    let typeBefore;
    let at = 0;
    while (at + 512 <= archive.length) {
      const header = archive.subarray(at, at + 512);
      if (header.every((byte) => byte === 0)) break; // the end of the archive
      const size = parseInt(textAt(header, 124, 12).trim(), 8) || 0;
      const length = 512 + Math.ceil(size / 512) * 512;
      const path = [textAt(header, 345, 155), textAt(header, 0, 100)].filter(Boolean).join("/");
      if (path === "package/package.json" && !wrote) {
        if (typeBefore === 0x78) throw new Error(`${tarball}: this prototype does not write into a file that has an extended header`);
        const before = archive.subarray(at + 512, at + 512 + size).toString("utf8");
        const manifest = JSON.parse(before);
        const named = KINDS.flatMap((kind) => pinned.filter((name) => manifest[kind]?.[name] !== undefined).map((name) => [kind, name]));
        if (manifest.version === number && named.every(([kind, name]) => manifest[kind][name] === number)) return tarball;
        manifest.version = number;
        for (const [kind, name] of named) manifest[kind][name] = number;
        const indent = /^\{\r?\n([ \t]+)"/.exec(before)?.[1] ?? 2;
        const body = Buffer.from(`${JSON.stringify(manifest, null, indent)}${before.endsWith("\n") ? "\n" : ""}`);
        const head = Buffer.from(header);
        head.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, 12, "latin1");
        head.fill(" ", 148, 156); // the checksum of a header counts its own field as spaces
        head.write(`${head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148, 8, "latin1");
        parts.push(head, body, Buffer.alloc((512 - (body.length % 512)) % 512));
        wrote = true;
      } else parts.push(archive.subarray(at, at + length));
      typeBefore = header[156];
      at += length;
    }
    if (!wrote) throw new Error(`${tarball} holds no package/package.json`);
    parts.push(archive.subarray(at));
    const file = join(temporary("stamped"), basename(tarball));
    writeFileSync(file, gzipSync(Buffer.concat(parts)));
    return file;
  }

  /** The declared number where no package of the unit has it yet, and otherwise the next free patch number on its line. */
  function numberFor(declared, unit) {
    const taken = unit.flatMap((name) => [...(service.stable.get(name)?.keys() ?? [])]);
    if (!taken.includes(declared)) return declared;
    const line = declared.slice(0, declared.lastIndexOf(".") + 1);
    return `${line}${Math.max(...taken.filter((version) => version.startsWith(line)).map((version) => Number(version.slice(line.length)))) + 1}`;
  }

  /**
   * `pgit publish` for a member, as the service last built it: every package whose content
   * has no stable version gets one, in the registry.
   *
   * A package by itself keeps the number that names its content. A lockstep group is
   * published as a unit: one number has to name the content of every package of it. Where
   * none does, every package of the group is published at one new number, the unchanged
   * ones too, and each names the others at that number.
   *
   * @returns  what was published, what kept its number, and why nothing was published
   */
  function publishMember(memberName) {
    const member = memberNamed(memberName);
    const record = service.byMember.get(memberName);
    const groups = groupsOf(member);
    const units = [...groups, ...published(member).map((pkg) => [pkg.name]).filter(([name]) => !groups.flat().includes(name))];
    const stableOf = (name) => service.stable.get(name) ?? new Map();

    const plan = new Map(); // package -> the number it gets or keeps
    const refused = [];
    for (const unit of units) {
      const naming = [...stableOf(unit[0]).keys()].filter((version) => unit.every((name) => stableOf(name).get(version)?.digest === record.packages[name].digest));
      const declared = [...new Set(unit.map((name) => record.packages[name].declared))];
      if (!naming.length && declared.length > 1) {
        refused.push(`${unit.join(" and ")} are one lockstep group and declare ${declared.join(" and ")}`);
        continue;
      }
      const number = naming.length ? newestOf(naming) : numberFor(declared[0], unit);
      for (const name of unit) plan.set(name, { number, fresh: !naming.length, unit });
    }

    // The check at publishing: the range a package is published with, for another internal
    // package, is met by the number that package has in this polycommit. A package of its
    // own group it names at the group's number, which is written in below.
    const numberOf = (name) => plan.get(name)?.number ?? service.packages.get(name)?.version;
    for (const [name, { fresh }] of plan) {
      if (!fresh) continue;
      const manifest = manifestIn(record.packages[name].packed);
      for (const [dependency, range] of Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
        if (!byName(dependency) || record.packages[name].pinned.includes(dependency)) continue;
        if (!satisfies(numberOf(dependency) ?? "", range)) refused.push(`${name} asks for ${dependency} ${range}, and ${dependency} is at ${numberOf(dependency)} in this polycommit`);
      }
    }
    if (refused.length) return { published: [], kept: [], refused };

    const out = { published: [], kept: [], refused };
    for (const [name, { number, fresh, unit }] of plan) {
      const entry = record.packages[name];
      if (fresh) {
        const written = stamped(entry.packed, number, entry.pinned);
        const tarball = join(work, "service-packages", "stable", `${name.replace("/", "+")}-${number}.tgz`);
        mkdirSync(dirname(tarball), { recursive: true });
        cpSync(written, tarball);
        publish(manifestIn(tarball), tarball);
        service.stable.set(name, new Map([...stableOf(name), [number, { digest: entry.digest, tarball }]]));
        out.published.push({ name, version: number, unit });
      } else out.kept.push({ name, version: number });
      // From now on the package of this build is the stable one, as the registry holds it.
      record.packages[name] = { ...entry, version: number, tarball: stableOf(name).get(number).tarball };
      service.packages.set(name, record.packages[name]);
    }
    return out;
  }

  /** Build a member on the service and give each of its packages its stable version in the registry. */
  async function buildAndPublish(memberName) {
    const record = await buildOnService(memberName);
    if (record.failed) throw new Error(`${memberName} does not build: ${record.output}\n${record.problems.join("\n")}`);
    const { refused } = publishMember(memberName);
    if (refused.length) throw new Error(`${memberName} is not published:\n${refused.join("\n")}`);
    return record;
  }

  /**
   * `pgit version`, in a checkout: raise the number a package declares. A package of a
   * lockstep group is raised with its group, whichever of them is named.
   *
   * @param how  `minor`, `major`, or an exact number
   * @returns    the packages that were raised, and the number they now declare
   */
  function raiseVersion(memberName, directory, packageName, how) {
    const member = readMember(memberName, directory);
    const names = groupOf(member, packageName);
    const packages = names.map((name) => member.packages.find((pkg) => pkg.name === name));
    const declared = [...new Set(packages.map((pkg) => pkg.manifest.version))];
    let number = how;
    if (how === "minor" || how === "major") {
      if (declared.length > 1) throw new Error(`${names.join(" and ")} are one lockstep group and declare ${declared.join(" and ")}: there is no one number to raise from`);
      const [major, minor] = declared[0].split(".").map(Number);
      number = how === "major" ? `${major + 1}.0.0` : `${major}.${minor + 1}.0`;
    }
    for (const pkg of packages) writeJson(join(directory, pkg.dir, "package.json"), { ...pkg.manifest, version: number });
    return { names, number };
  }

  /** A commit that differs from the recorded one, in a repository of its own. */
  function variantOf(memberName, edit) {
    const origin = join(temporary(`variant-${memberName}`), memberName);
    git(["clone", "--quiet", memberNamed(memberName).origin, origin], work);
    edit(origin);
    git(["add", "--all"], origin);
    git(["commit", "--quiet", "--message", "A variant"], origin);
    return { origin, commit: git(["rev-parse", "HEAD"], origin) };
  }

  // -------------------------------------------------------------------------------------
  // What is checked when a member is pushed
  // -------------------------------------------------------------------------------------

  /**
   * @param directory  a checkout of the member, as it would be pushed
   * @returns          why the push is refused; empty when it is not
   */
  async function refusalsOf(memberName, directory) {
    const member = readMember(memberName, directory);
    const others = members.filter((other) => other.name !== memberName);
    const problems = [];
    for (const pkg of member.packages) {
      const holder = others.flatMap((other) => other.packages).find((other) => other.name === pkg.name);
      if (holder) problems.push(`${pkg.name} is also the name of a package of ${holder.member}`);
    }
    if (problems.length) return problems;
    const view = [...others, member];
    const reads = (name) => view.flatMap((entry) => entry.packages).find((pkg) => pkg.name === name);
    if (inCircle(member, others)) problems.push(`${memberName} is in a circle with another member: neither could be built first`);

    // The packages of a lockstep group declare one version.
    for (const group of groupsOf(member)) {
      const declared = group.map((name) => [name, member.packages.find((pkg) => pkg.name === name).manifest.version]);
      if (new Set(declared.map(([, version]) => version)).size > 1) {
        problems.push(`${group.join(", ")} name each other with workspace:* and are one lockstep group, and they declare more than one version: ${declared.map((pair) => pair.join(" ")).join(", ")}`);
      }
    }

    // Every range for another member's package is met by a version that is published.
    const own = ownNames(member);
    for (const pkg of member.packages) {
      for (const [name, range] of Object.entries({ ...pkg.manifest.dependencies, ...pkg.manifest.devDependencies, ...pkg.manifest.peerDependencies })) {
        if (own.has(name) || !reads(name)) continue;
        const response = await fetch(`${registry}/${name.replace("/", "%2f")}`);
        const versions = response.ok ? Object.keys((await response.json()).versions) : [];
        if (!versions.some((version) => satisfies(version, range))) {
          problems.push(`${pkg.name} asks for ${name} ${range}, and no published version meets that (published: ${versions.join(", ") || "none"})`);
        }
      }
    }

    // A member that depends on a package that is not public sends its name to our registry,
    // by a line for its scope or by the line for every name. It would not install alone otherwise.
    const askedAt = registriesOf(directory);
    const astray = new Set();
    for (const pkg of member.packages) {
      for (const name of Object.keys({ ...pkg.manifest.dependencies, ...pkg.manifest.devDependencies, ...pkg.manifest.optionalDependencies, ...pkg.manifest.peerDependencies })) {
        if (own.has(name) || !reads(name) || reads(name).manifest.publishConfig?.access === "public") continue;
        if (askedAt(name) !== `${registry}/`) astray.add(`${memberName} depends on ${name}, which is not public, and sends that name to ${askedAt(name)}`);
      }
    }
    problems.push(...astray);

    // The lockfile covers everything the member declares. It is the check npm makes itself.
    if (!member.lock) problems.push(`${memberName} has dependencies and no lockfile`);
    for (const pkg of member.lock && member.manager === "pnpm" ? member.packages : []) {
      // pnpm's lockfile repeats, for each package of the member, what the package declares.
      for (const kind of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const [name, range] of Object.entries(pkg.manifest[kind] ?? {})) {
          if (member.lock.importers[pkg.dir]?.[kind]?.[name]?.specifier !== range) problems.push(`the lockfile of ${memberName} is behind: ${pkg.name} declares ${name} ${range}`);
        }
      }
    }
    for (const pkg of member.lock && member.manager !== "pnpm" ? member.packages : []) {
      const entry = member.lock.packages[pkg.key];
      for (const kind of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
        for (const [name, range] of Object.entries(pkg.manifest[kind] ?? {})) {
          if (entry?.[kind]?.[name] !== range) problems.push(`the lockfile of ${memberName} is behind: ${pkg.name} declares ${name} ${range}`);
          else if (!resolveIn(member.lock.packages, pkg.key, name) && kind !== "optionalDependencies") {
            problems.push(`the lockfile of ${memberName} holds no ${name} for ${pkg.name}`);
          }
        }
      }
    }
    return problems;
  }

  // -------------------------------------------------------------------------------------
  // A workspace, at the moment something is needed
  // -------------------------------------------------------------------------------------

  const stampFileOf = (workspace, memberName) => join(workspace.root, ".polygit", "stamps", `${memberName}.json`);

  /**
   * Bring every member held as source up to date. Nothing is remembered between calls
   * except one stamp per member, kept outside the member: every call compares what the
   * member would be built from with what its files were built from.
   *
   * @param fetch        whether a build the service already made is fetched instead of made again
   * @param concurrency  how many builds may run at once
   */
  async function bringUpToDate(workspace, { fetch: mayFetch = false, concurrency = 4 } = {}) {
    const states = new Map();
    const trees = new Map(); // member -> why its tree was made again
    const log = [];
    let running = 0;
    let mostAtOnce = 0;
    const waiting = [];
    const withSlot = async (task) => {
      while (running >= concurrency) await new Promise((free) => waiting.push(free));
      running++;
      mostAtOnce = Math.max(mostAtOnce, running);
      try {
        return await task();
      } finally {
        running--;
        waiting.shift()?.();
      }
    };
    const digestOf = (name) => {
      const holder = byName(name).member;
      return workspace.source.has(holder) ? states.get(holder).digests[name] : service.packages.get(name).digest;
    };

    const decide = async (memberName) => {
      const directory = join(workspace.root, memberName);
      const member = readMember(memberName, directory);
      const fingerprint = fingerprintOf(member, treeOfCheckout(directory), digestOf);
      const stampFile = stampFileOf(workspace, memberName);
      const stamp = existsSync(stampFile) ? readJson(stampFile) : undefined;
      if (stamp?.fingerprint === fingerprint) return { ...stamp, action: "kept" };

      const known = mayFetch ? service.byFingerprint.get(fingerprint) : undefined;
      if (known) {
        // The files of the build before go, and the fetched ones take their place.
        for (const file of stamp?.builtFiles ?? []) rmSync(join(directory, file), { force: true });
        for (const file of known.builtFiles) cpSync(join(known.built, file), join(directory, file), { recursive: true });
        const digests = Object.fromEntries(Object.entries(known.packages).map(([name, entry]) => [name, entry.digest]));
        const fetched = { member: memberName, fingerprint, digests, builtFiles: known.builtFiles };
        writeJson(stampFile, fetched);
        return { ...fetched, action: "fetched" };
      }

      const started = Date.now();
      const result = await withSlot(() => buildAndPack(member, directory));
      log.push({ member: memberName, started, ended: Date.now() });
      if (result.failed) return { member: memberName, fingerprint, action: "failed", output: result.output, problems: result.problems };
      const digests = Object.fromEntries(Object.entries(result.packed).map(([name, entry]) => [name, entry.digest]));
      const built = { member: memberName, fingerprint, digests, builtFiles: result.builtFiles };
      writeJson(stampFile, built);
      return { ...built, action: "built" };
    };

    const settling = new Map();
    const ensure = (memberName) => {
      if (!settling.has(memberName)) {
        settling.set(
          memberName,
          (async () => {
            // Every member this one reads that is held as source comes first, also one it
            // reaches only through a member that is not held as source.
            const member = readMember(memberName, join(workspace.root, memberName));
            const before = await Promise.all(membersReadBy(member).filter((name) => workspace.source.has(name)).map(ensure));
            const broken = before.find((state) => state.action === "failed" || state.action === "blocked");
            // The tree first: a build runs in the tree that pgit made, from the lockfile as it is now.
            const tree = treeProblemOf(workspace, memberName);
            if (tree) {
              await installSource(workspace, memberName);
              trees.set(memberName, tree);
            }
            const state = broken ? { member: memberName, action: "blocked", because: broken.member } : await decide(memberName);
            states.set(memberName, state);
            return state;
          })(),
        );
      }
      return settling.get(memberName);
    };
    await Promise.all([...workspace.source].map(ensure));
    return { states, log, mostAtOnce, trees };
  }

  return {
    members, service, scriptsRun, testsRun, installed, storeDirectory, storePathOf,
    testIn, testOnService, push, ci,
    git, npm, pnpm, pnpmVersion: () => pnpm(["--version"], work), temporary, readMember, byName, memberNamed, published, readsOf, membersReadBy, inCircle,
    createOrigin, buildAndPublish, variantOf, refusalsOf,
    groupsOf, pinnedBy, publishMember, raiseVersion, manifestIn, filesOf,
    createWorkspace, installSource, treeProblemOf, scriptProblemOf, restore, placeOf, directoryOf,
    treeOfCheckout, fingerprintOf, builtFilesOf, packagesOf, digestOfFiles, buildAndPack, buildOnService,
    bringUpToDate,
  };
}
