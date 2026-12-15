// A browser import map for an installed workspace: generated from what is on disk, so
// that a browser resolves every bare import to the same package that Node does.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** What a browser asks a package's `exports` for, in the package's own order of preference. */
const BROWSER_CONDITIONS = ["browser", "import", "default"];

const readManifest = (directory) => JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));

const hasSubpaths = (exported) =>
  typeof exported === "object" && exported !== null && !Array.isArray(exported) &&
  Object.keys(exported).some((key) => key.startsWith("."));

/** Node's lookup: the nearest `node_modules/<name>` above a directory, as a real path. */
export function findPackage(fromDirectory, name) {
  const parts = fromDirectory.split(sep);
  for (let index = parts.length; index > 0; index--) {
    if (parts[index - 1] === "node_modules") continue;
    const candidate = join(parts.slice(0, index).join(sep) || sep, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
  }
  return undefined;
}

/** The file a package exposes for a subpath, under the conditions a browser asks with. */
export function resolveExport(manifest, subpath = ".") {
  const pick = (node) => {
    if (typeof node === "string") return node;
    if (Array.isArray(node)) return node.map(pick).find(Boolean);
    if (node && typeof node === "object") {
      for (const [condition, target] of Object.entries(node)) {
        if (!BROWSER_CONDITIONS.includes(condition)) continue;
        const picked = pick(target);
        if (picked) return picked;
      }
    }
    return undefined;
  };
  const exported = manifest.exports;
  if (exported === undefined) {
    return subpath === "." ? (manifest.module ?? manifest.main ?? "./index.js") : undefined;
  }
  return pick((hasSubpaths(exported) ? exported : { ".": exported })[subpath]);
}

/**
 * The import map of a workspace.
 *
 * Every package gets a scope: its directory, mapped to where each of its dependencies
 * really is. Two packages can therefore get different versions of the same name, as
 * they do in Node. Every URL is the real path of the file, so a file has one URL and
 * the browser loads one copy of it.
 */
export function generateImportMap(root) {
  const realRoot = realpathSync(root);
  const urlOf = (path) => `/${relative(realRoot, path).split(sep).join("/")}`;

  const entriesFor = (name, directory) => {
    const manifest = readManifest(directory);
    const entries = {};
    const subpaths = hasSubpaths(manifest.exports)
      ? Object.keys(manifest.exports).filter((key) => !key.includes("*"))
      : ["."];
    for (const subpath of subpaths) {
      const file = resolveExport(manifest, subpath);
      if (file) entries[subpath === "." ? name : `${name}${subpath.slice(1)}`] = urlOf(join(directory, file));
    }
    // A package without `exports` lets its files be imported by path.
    if (manifest.exports === undefined) entries[`${name}/`] = `${urlOf(directory)}/`;
    return entries;
  };

  const scopes = {};
  const visited = new Set();
  const visit = (directory) => {
    if (visited.has(directory)) return;
    visited.add(directory);
    const manifest = readManifest(directory);
    const scope = {};
    const runtime = { ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies };
    for (const name of Object.keys(runtime)) {
      const target = findPackage(directory, name);
      if (!target) continue; // an optional dependency that is not installed
      Object.assign(scope, entriesFor(name, target));
      visit(target);
    }
    if (Object.keys(scope).length) scopes[`${urlOf(directory)}/`] = scope;
  };

  // The page itself may import what the workspace root depends on: the members.
  const imports = {};
  for (const name of Object.keys(readManifest(realRoot).dependencies ?? {})) {
    const target = findPackage(realRoot, name);
    Object.assign(imports, entriesFor(name, target));
    visit(target);
  }
  return { imports, scopes: Object.fromEntries(Object.entries(scopes).sort()) };
}

/**
 * Resolve a specifier the way a browser does with an import map. Returns a URL path,
 * `null` for a specifier that is a URL of its own (such as `node:fs`), and
 * `undefined` for a bare specifier that the map does not cover.
 */
export function resolveThroughImportMap(map, specifier, importerUrl) {
  if (/^(\.\.?\/|\/)/.test(specifier)) return new URL(specifier, `http://host${importerUrl}`).pathname;
  if (/^[a-z][a-z0-9+.-]*:/i.test(specifier)) return null;
  const longestFirst = (keys) => keys.sort((first, second) => second.length - first.length);
  const scopeKeys = longestFirst(Object.keys(map.scopes).filter((key) => importerUrl.startsWith(key)));
  for (const table of [...scopeKeys.map((key) => map.scopes[key]), map.imports]) {
    if (specifier in table) return table[specifier];
    const [prefix] = longestFirst(Object.keys(table).filter((key) => key.endsWith("/") && specifier.startsWith(key)));
    if (prefix) return table[prefix] + specifier.slice(prefix.length);
  }
  return undefined;
}

/** The specifiers a module imports or resolves, read from its text. */
export function specifiersIn(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const patterns = [
    /(?:^|[\s;])(?:import|export)\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\.meta\.resolve\(\s*["']([^"']+)["']\s*\)/g,
  ];
  return [...new Set(patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1])))];
}
