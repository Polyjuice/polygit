// The browser side of a workspace: an import map made from what is installed, and a real
// browser to try it in. No bundler is involved: the workspace root is served as it lies.
//
// Every member has its own installed tree here, in its own package manager's layout, so
// the map cannot be read from one root. It starts at the internal packages and follows
// what each package declares, to where Node would find it.

import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, relative, sep } from "node:path";
import { findPackage, resolveExport, resolveThroughImportMap, specifiersIn } from "../typescript-and-import-maps/import-map.mjs";

const CHROME = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const readManifest = (directory) => JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
const hasSubpaths = (exported) => typeof exported === "object" && exported !== null && !Array.isArray(exported) && Object.keys(exported).some((key) => key.startsWith("."));

/**
 * The import map of a workspace.
 *
 * Every package gets a scope: its real directory, mapped to where each thing it declares
 * really is. Two packages can so get different versions of one name, as they do in Node,
 * and a file has one address, so the browser loads one copy of it.
 *
 * @param root    the workspace root, which is what is served
 * @param places  name of each internal package -> where it lies in this workspace
 */
export function generateImportMap(root, places) {
  const realRoot = realpathSync(root);
  const urlOf = (path) => `/${relative(realRoot, path).split(sep).join("/")}`;

  const entriesFor = (name, directory) => {
    const manifest = readManifest(directory);
    const entries = {};
    const subpaths = hasSubpaths(manifest.exports) ? Object.keys(manifest.exports).filter((key) => !key.includes("*")) : ["."];
    for (const subpath of subpaths) {
      const file = resolveExport(manifest, subpath);
      if (file) entries[subpath === "." ? name : `${name}${subpath.slice(1)}`] = urlOf(join(directory, file));
    }
    if (manifest.exports === undefined) entries[`${name}/`] = `${urlOf(directory)}/`; // its files can be imported by path
    return entries;
  };

  const scopes = {};
  const visited = new Set();
  const visit = (directory) => {
    if (visited.has(directory)) return;
    visited.add(directory);
    const manifest = readManifest(directory);
    const scope = {};
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
      const target = findPackage(directory, name);
      if (!target) continue; // an optional dependency that is not installed
      Object.assign(scope, entriesFor(name, target));
      visit(target);
    }
    if (Object.keys(scope).length) scopes[`${urlOf(directory)}/`] = scope;
  };

  // A page may import any internal package.
  const imports = {};
  for (const [name, place] of Object.entries(places)) {
    const directory = realpathSync(place);
    Object.assign(imports, entriesFor(name, directory));
    visit(directory);
  }
  return { imports, scopes: Object.fromEntries(Object.entries(scopes).sort()) };
}

/** The directory of the package a file belongs to. */
function packageDirectoryOf(file) {
  let directory = dirname(file);
  while (!existsSync(join(directory, "package.json")) || !readManifest(directory).name) directory = dirname(directory);
  return directory;
}

/**
 * Follow every import from a module, through the import map, without a browser.
 *
 * @returns  the modules reached, and what is wrong: an import the map does not cover, an
 *           address that goes through a link, or a package that is not the one Node finds
 */
export function walkImports(root, map, entry) {
  const realRoot = realpathSync(root);
  const fileOf = (url) => join(realRoot, url);
  const problems = [];
  const visited = new Set();
  const queue = [map.imports[entry]];
  if (!queue[0]) return { modules: [], problems: [`the map has no entry for ${entry}`] };
  while (queue.length) {
    const url = queue.pop();
    if (visited.has(url)) continue;
    visited.add(url);
    const file = fileOf(url);
    if (!existsSync(file)) {
      problems.push(`${url} does not exist`);
      continue;
    }
    if (realpathSync(file) !== file) problems.push(`${url} goes through a link`);
    for (const specifier of specifiersIn(readFileSync(file, "utf8"))) {
      const target = resolveThroughImportMap(map, specifier, url);
      if (target === null) continue; // an address of its own, such as node:fs
      if (target === undefined) {
        problems.push(`${url} imports ${specifier}, which the map does not cover`);
        continue;
      }
      if (!/^(\.\.?\/|\/)/.test(specifier)) {
        // A bare import: Node must find the same package from the same file.
        const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        const forNode = findPackage(dirname(file), name);
        const forBrowser = existsSync(fileOf(target)) ? packageDirectoryOf(fileOf(target)) : undefined;
        if (forNode !== forBrowser) problems.push(`${url} imports ${specifier}: the map leads to ${forBrowser}, Node to ${forNode}`);
      }
      queue.push(target);
    }
  }
  return { modules: [...visited].sort(), problems };
}

const CONTENT_TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8" };

/**
 * Load a program in a real browser, with nothing but static files and the import map.
 *
 * @param entry    the internal package whose `report()` is run
 * @param profile  an empty directory for the browser to keep its own files in
 * @returns        what `report()` gave, the address served from, and every file asked for
 */
export async function reportFromBrowser(root, map, entry, profile) {
  if (!existsSync(CHROME)) return { skipped: `no browser at ${CHROME}` };
  const realRoot = realpathSync(root);
  const page = [
    "<!doctype html>",
    '<meta charset="utf-8">',
    "<title>polygit prototype</title>",
    `<script type="importmap">${JSON.stringify(map).replaceAll("<", "\\u003c")}</script>`,
    '<script type="module">',
    "  let result;",
    "  try {",
    `    const { report } = await import(${JSON.stringify(entry)});`,
    "    result = await report();",
    "  } catch (error) {",
    "    result = { error: String(error?.stack ?? error) };",
    "  }",
    '  await fetch("/__result", { method: "POST", body: JSON.stringify(result) });',
    "</script>",
    "",
  ].join("\n");
  mkdirSync(join(realRoot, ".polygit"), { recursive: true });
  writeFileSync(join(realRoot, ".polygit", "browser-test.html"), page);

  const requested = [];
  let deliver;
  const delivered = new Promise((settle) => (deliver = settle));
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://host");
    if (request.method === "POST" && pathname === "/__result") {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        response.end();
        deliver(JSON.parse(body));
      });
      return;
    }
    const file = join(realRoot, decodeURIComponent(pathname));
    const servable = file.startsWith(realRoot + sep) && existsSync(file) && statSync(file).isFile();
    requested.push(`${servable ? 200 : 404} ${pathname}`);
    if (!servable) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = spawn(
    CHROME,
    [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      "--disable-background-networking", "--disable-component-update", "--disable-sync", `--user-data-dir=${profile}`,
      `${origin}/.polygit/browser-test.html`,
    ],
    { stdio: "ignore" },
  );
  const timeout = new Promise((settle) => setTimeout(() => settle({ error: "the page did not report within 30 s" }), 30_000));
  const result = await Promise.race([delivered, timeout]);
  browser.kill("SIGKILL");
  server.closeAllConnections();
  await new Promise((closed) => server.close(closed));
  return { ...result, origin, requested };
}
