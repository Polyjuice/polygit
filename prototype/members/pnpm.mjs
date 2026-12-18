// What pgit has to know about pnpm to install a member that uses it: how to read its
// list of packages and its lockfile, and where it puts every package and every link.
//
// Nothing here runs pnpm. The names of the folders and the choice of what is hoisted
// follow pnpm's own code (pnpm 10.33.3: depPathToFilename, refToRelative, hoistGraph),
// and run.mjs compares the result with what pnpm itself lays out.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------------------
// YAML, as far as pnpm writes it: maps and lists by indentation, and one-line {…} and […]
// ---------------------------------------------------------------------------------------

/** Cut a comment off a line: a `#` at its start or after a space, outside quotes. */
function withoutComment(line) {
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === "'" || char === '"') {
      // A quote opens only where a value can start.
      if (index === 0 || /[\s:,[{-]/.test(line[index - 1])) quote = char;
    } else if (char === "#" && (index === 0 || /\s/.test(line[index - 1]))) return line.slice(0, index);
  }
  return line;
}

function unquoted(text) {
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) return text.slice(1, -1).replaceAll("''", "'");
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) return JSON.parse(text);
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null" || text === "~") return null;
  return text; // a number stays text: a version such as 5.10 must not become 5.1
}

/** Where the quoted text that starts at `from` ends. */
function endOfQuote(text, from) {
  const quote = text[from];
  for (let index = from + 1; index < text.length; index++) {
    if (text[index] === "\\" && quote === '"') index++;
    else if (text[index] === quote) {
      if (quote === "'" && text[index + 1] === "'") index++;
      else return index;
    }
  }
  throw new Error(`a quote is not closed in: ${text}`);
}

/** A value written on one line: {a: b, c: [d, e]}. */
function readFlow(text) {
  let at = 0;
  const skip = () => {
    while (text[at] === " ") at++;
  };
  const token = (stops) => {
    skip();
    if (text[at] === "'" || text[at] === '"') {
      const end = endOfQuote(text, at);
      const value = unquoted(text.slice(at, end + 1));
      at = end + 1;
      return value;
    }
    const start = at;
    while (at < text.length && !stops(at)) at++;
    return unquoted(text.slice(start, at).trim());
  };
  const value = () => {
    skip();
    if (text[at] === "{") {
      at++;
      const map = {};
      for (;;) {
        skip();
        if (text[at] === "}") break;
        const key = token((index) => text[index] === ":" && (text[index + 1] === " " || index + 1 === text.length));
        at++; // the colon
        map[key] = value();
        skip();
        if (text[at] === ",") at++;
      }
      at++;
      return map;
    }
    if (text[at] === "[") {
      at++;
      const list = [];
      for (;;) {
        skip();
        if (text[at] === "]") break;
        list.push(value());
        skip();
        if (text[at] === ",") at++;
      }
      at++;
      return list;
    }
    return token((index) => text[index] === "," || text[index] === "}" || text[index] === "]");
  };
  return value();
}

export function readYaml(text) {
  const lines = [];
  for (const raw of text.split("\n")) {
    const line = withoutComment(raw).trimEnd();
    if (line.trim()) lines.push({ indent: line.length - line.trimStart().length, text: line.trim() });
  }
  let at = 0;
  const isItem = (line) => line.text === "-" || line.text.startsWith("- ");
  const scalar = (text) => (text.startsWith("{") || text.startsWith("[") ? readFlow(text) : unquoted(text));

  const block = () => (isItem(lines[at]) ? list(lines[at].indent) : map(lines[at].indent));
  const list = (indent) => {
    const items = [];
    while (at < lines.length && lines[at].indent === indent && isItem(lines[at])) {
      const rest = lines[at].text.slice(1).trim();
      at++;
      if (rest) items.push(scalar(rest));
      else items.push(at < lines.length && lines[at].indent > indent ? block() : null);
    }
    return items;
  };
  const map = (indent) => {
    const result = {};
    while (at < lines.length && lines[at].indent === indent && !isItem(lines[at])) {
      const { text } = lines[at];
      let key;
      let rest;
      if (text[0] === "'" || text[0] === '"') {
        const end = endOfQuote(text, 0);
        key = unquoted(text.slice(0, end + 1));
        if (text[end + 1] !== ":") throw new Error(`this is not a key: ${text}`);
        rest = text.slice(end + 2).trim();
      } else {
        const colon = /:(\s|$)/.exec(text);
        if (!colon) throw new Error(`this is not a key: ${text}`);
        key = text.slice(0, colon.index);
        rest = text.slice(colon.index + 1).trim();
      }
      at++;
      if (/^[|>][+-]?$/.test(rest)) {
        // Text over several lines.
        const parts = [];
        while (at < lines.length && lines[at].indent > indent) parts.push(lines[at++].text);
        result[key] = parts.join(rest[0] === "|" ? "\n" : " ");
      } else if (rest) result[key] = scalar(rest);
      else if (at < lines.length && (lines[at].indent > indent || (lines[at].indent === indent && isItem(lines[at])))) result[key] = block();
      else result[key] = null;
    }
    return result;
  };
  if (!lines.length) return {};
  const value = block();
  if (at < lines.length) throw new Error(`could not read the line: ${lines[at].text}`);
  return value;
}

// ---------------------------------------------------------------------------------------
// What a member says: its settings, and which of its folders are packages
// ---------------------------------------------------------------------------------------

/** `pnpm-workspace.yaml`: the list of packages, and the settings of the member. */
export function readPnpmWorkspace(directory) {
  const file = join(directory, "pnpm-workspace.yaml");
  return existsSync(file) ? readYaml(readFileSync(file, "utf8")) : {};
}

/** The folders a list of patterns names, as pnpm reads it: `a`, `a/*`, `a/**` and `!a/b`. */
export function foldersOf(directory, patterns) {
  const found = (pattern) => {
    const walk = (at, segments) => {
      if (!segments.length) return existsSync(join(directory, at, "package.json")) ? [at] : [];
      const [first, ...rest] = segments;
      const folders = () =>
        readdirSync(join(directory, at), { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && entry.name !== ".git")
          .map((entry) => entry.name);
      if (first === "**") return [...walk(at, rest), ...folders().flatMap((name) => walk(join(at, name), segments))];
      if (first.includes("*")) {
        const shape = new RegExp(`^${first.split("*").map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
        return folders().filter((name) => shape.test(name)).flatMap((name) => walk(join(at, name), rest));
      }
      return existsSync(join(directory, at, first)) ? walk(join(at, first), rest) : [];
    };
    return walk("", pattern.replace(/^\.\//, "").replace(/\/$/, "").split("/"));
  };
  const left = new Set((patterns ?? []).filter((pattern) => pattern.startsWith("!")).flatMap((pattern) => found(pattern.slice(1))));
  const kept = (patterns ?? []).filter((pattern) => !pattern.startsWith("!")).flatMap(found);
  return [...new Set(kept)].filter((folder) => folder && !left.has(folder)).sort();
}

/** The registry a member names for a package: its `.npmrc` gives one per scope, and one for the rest. */
export function registriesOf(directory) {
  const registries = { default: "https://registry.npmjs.org/" };
  const file = join(directory, ".npmrc");
  for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
    const found = /^\s*(?:(@[^:\s]+):)?registry\s*=\s*(\S+)/.exec(line);
    if (found) registries[found[1] ?? "default"] = found[2].endsWith("/") ? found[2] : `${found[2]}/`;
  }
  return (name) => registries[name.startsWith("@") ? name.slice(0, name.indexOf("/")) : "default"] ?? registries.default;
}

/** Whether a member lets a package run its install scripts. With pnpm, none does unless the member says so. */
export function mayRunScripts(settings, name) {
  if (settings?.allowBuilds && name in settings.allowBuilds) return settings.allowBuilds[name] === true;
  return (settings?.onlyBuiltDependencies ?? []).includes(name);
}

// ---------------------------------------------------------------------------------------
// The lockfile
// ---------------------------------------------------------------------------------------

/** `name@version(peers)` without what is in brackets: the key of the package itself. */
export const packageKeyOf = (key) => (key.includes("(") ? key.slice(0, key.indexOf("(")) : key);
export const nameOf = (key) => key.slice(0, key.indexOf("@", 1));
export const versionOf = (key) => packageKeyOf(key).slice(key.indexOf("@", 1) + 1);

/** What a dependency of a lockfile entry leads to. pnpm: refToRelative. */
export function refToRelative(reference, name) {
  if (reference.startsWith("link:")) return null;
  if (reference[0] === "@") return reference;
  const at = reference.indexOf("@");
  if (at === -1) return `${name}@${reference}`;
  const colon = reference.indexOf(":");
  const bracket = reference.indexOf("(");
  if ((colon === -1 || at < colon) && (bracket === -1 || at < bracket)) return reference;
  return `${name}@${reference}`;
}

/** The folder a lockfile entry gets below `node_modules/.pnpm`. pnpm: depPathToFilename. */
export function folderNameOf(key, longest = 120) {
  let name = key.startsWith("file:") ? key.replace(":", "+") : key;
  name = name.replace(/[\\/:*?"<>|#]/g, "+");
  if (name.includes("(")) name = name.replace(/\)$/, "").replace(/\)\(|\(|\)/g, "_");
  if (name.length > longest || (name !== name.toLowerCase() && !name.startsWith("file+"))) {
    return `${name.substring(0, longest - 33)}_${createHash("sha256").update(name).digest("hex").substring(0, 32)}`;
  }
  return name;
}

/**
 * Read `pnpm-lock.yaml`, and give every package the address it is fetched from. The
 * lockfile holds a checksum for each package and an address only for an unusual one: the
 * usual address follows from the registry that the member names for the package.
 */
export function readPnpmLock(file, registryOf = () => "https://registry.npmjs.org/") {
  const lock = readYaml(readFileSync(file, "utf8"));
  if (!String(lock.lockfileVersion).startsWith("9.")) throw new Error(`this prototype reads version 9 of pnpm's lockfile, and ${file} is version ${lock.lockfileVersion}`);
  for (const part of ["importers", "packages", "snapshots"]) lock[part] ??= {};
  for (const [key, entry] of Object.entries(lock.packages)) {
    const name = entry.name ?? nameOf(key);
    const version = (entry.version ?? versionOf(key)).replace(/\+.*$/, "");
    entry.integrity = entry.resolution?.integrity;
    entry.resolved = entry.resolution?.tarball ?? `${registryOf(name)}${name}/-/${name.slice(name.indexOf("/") + 1)}-${version}.tgz`;
  }
  for (const key of Object.keys(lock.snapshots)) lock.snapshots[key] ??= {};
  return lock;
}

function fitsThisMachine(entry) {
  const fits = (allowed, actual) =>
    !allowed?.length || (allowed.some((value) => value.startsWith("!")) ? !allowed.includes(`!${actual}`) : allowed.includes(actual));
  return fits(entry.os, process.platform) && fits(entry.cpu, process.arch);
}

/**
 * What of a lockfile is installed for a member, and which links hold it together.
 *
 * It starts at the member's own packages and follows what each depends on. An internal
 * package of another member is not followed: what the lockfile says about it, and about
 * whatever only it needs, is left out. That package gets its own member's tree.
 *
 * @param internal       every internal package name of the polyrepo
 * @param own            the names of this member's own packages
 * @param importers      the folders of the packages that are present ("." is the member's root)
 * @param development    whether build-time dependencies of those packages count
 * @param everyPlatform  keep the packages of other platforms too
 * @param partial        the lockfile may name an entry it does not hold, as the copy that pnpm
 *                       keeps of what it installed does after an install of only some packages
 */
export function planPnpmTree(lock, { internal, own, importers, development, everyPlatform = false, partial = false }) {
  const place = new Set();
  const absent = new Set();
  const otherPlatform = new Set();
  const internalLinks = new Set();
  const byImporter = {};
  const bySnapshot = {};
  const isInternal = (name) => internal.has(name) && !own.has(name);

  const reach = (key) => {
    if (place.has(key) || otherPlatform.has(key)) return;
    const entry = lock.packages[packageKeyOf(key)];
    if (!entry || !lock.snapshots[key]) {
      if (!partial) throw new Error(`the lockfile names ${key} and holds no entry for it`);
      absent.add(key);
      return;
    }
    if (!everyPlatform && !fitsThisMachine(entry)) {
      otherPlatform.add(key);
      return;
    }
    place.add(key);
    const links = (bySnapshot[key] = { links: {}, own: {}, internal: [] });
    for (const [name, reference] of Object.entries({ ...lock.snapshots[key].dependencies, ...lock.snapshots[key].optionalDependencies })) {
      if (reference.startsWith("link:")) {
        // The member has pointed this dependency at one of its own folders, from its root.
        links.own[name] = reference.slice("link:".length);
        continue;
      }
      if (isInternal(name)) {
        internalLinks.add(name);
        links.internal.push(name);
        continue;
      }
      const child = refToRelative(reference, name);
      reach(child);
      if (place.has(child)) links.links[name] = child;
    }
  };

  for (const id of importers) {
    const importer = lock.importers[id];
    if (!importer) continue;
    const links = (byImporter[id] = { links: {}, own: {}, internal: [] });
    for (const kind of [importer.dependencies, importer.optionalDependencies, development ? importer.devDependencies : undefined]) {
      for (const [name, { version: reference }] of Object.entries(kind ?? {})) {
        if (reference.startsWith("link:")) links.own[name] = reference.slice("link:".length); // another package of the same member
        else if (isInternal(name)) {
          internalLinks.add(name);
          links.internal.push(name);
        } else {
          const key = refToRelative(reference, name);
          reach(key);
          if (place.has(key)) links.links[name] = key;
        }
      }
    }
  }
  return { place: [...place].sort(), otherPlatform: [...otherPlatform].sort(), absent: [...absent].sort(), internalLinks: [...internalLinks].sort(), byImporter, bySnapshot };
}

/**
 * What pnpm links into `node_modules/.pnpm/node_modules`, where a package finds what it
 * uses without declaring it. pnpm: getHoistedDependencies and hoistGraph.
 *
 * One name gets one package: the nearest to the member's own packages, and among equally
 * near ones the first by the path of whoever asks for it. What the member's root declares
 * is not hoisted, and each of the member's own packages is.
 *
 * @param projects  the member's own packages that are present, apart from its root: { id, name }
 * @returns         name -> { key } for a lockfile entry, { own } for a package of the member,
 *                  { internal } for a package of another member
 */
export function hoistPlan(lock, plan, { importers, projects }) {
  const placeOf = (key) => `${folderNameOf(key)}/node_modules/${nameOf(key)}`;
  const directOf = (id) => {
    const links = plan.byImporter[id];
    return links ? [...Object.entries(links.links).map(([name, key]) => [name, { key }]), ...links.internal.map((name) => [name, { internal: name }])] : [];
  };
  const childrenOf = (key) => [
    ...Object.entries(plan.bySnapshot[key].links).map(([name, child]) => [name, { key: child }]),
    ...plan.bySnapshot[key].internal.map((name) => [name, { internal: name }]),
  ];

  const first = new Map(projects.map(({ id, name }) => [name, { own: id }]));
  const direct = new Set();
  for (const id of importers) {
    for (const [name, target] of directOf(id)) {
      if (direct.has(name)) continue;
      direct.add(name);
      first.set(name, target);
    }
  }

  // Each package is counted where it is first met, going down from the member's own packages.
  const visited = new Set();
  const notYet = (keys) => keys.filter((key) => !visited.has(key) && visited.add(key));
  const nodes = [{ id: "", depth: -1, children: [...first] }];
  const descend = (depth, keys) => {
    const below = [];
    for (const key of keys) {
      nodes.push({ id: placeOf(key), depth, children: childrenOf(key) });
      below.push(notYet(Object.values(plan.bySnapshot[key].links)));
    }
    for (const next of below) descend(depth + 1, next);
  };
  descend(0, notYet(importers.flatMap((id) => Object.values(plan.byImporter[id]?.links ?? {}))));
  nodes.sort((one, other) => one.depth - other.depth || (one.id > other.id ? 1 : one.id < other.id ? -1 : 0));

  const root = plan.byImporter["."];
  const taken = new Set(root ? [...Object.keys(root.links), ...Object.keys(root.own), ...root.internal] : []);
  const hoisted = new Map();
  for (const node of nodes) {
    for (const [name, target] of node.children) {
      if (taken.has(name.toLowerCase())) continue;
      if (!hoisted.has(name)) hoisted.set(name, target);
      if (target.own === undefined) taken.add(name.toLowerCase());
    }
  }
  return hoisted;
}

/** The commands a package offers: name -> file. */
export function commandsOf(manifest) {
  if (typeof manifest.bin === "string") return { [manifest.name.slice(manifest.name.indexOf("/") + 1)]: manifest.bin };
  return manifest.bin ?? {};
}
