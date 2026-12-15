#!/usr/bin/env node
// Prototype: TypeScript members in every mix of source and package. Checks that the
// source members build with one incremental `tsc -b`, that building from source gives
// exactly the files of the package, and that a generated import map makes a browser
// resolve everything the way Node does.
//
//   node run.mjs [--work <dir>] [--source-pin link|workspace] [--paths relative|absolute]
//
// PNPM_CMD chooses the pnpm to drive. CHROME_BIN chooses the browser; without one the
// browser check is skipped and reported as skipped.
// Nothing outside --work is written. The only network use is the public npm registry,
// for the third-party packages listed in recorded-third-party.json.

import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLab, edgesOf, listFiles, parseArguments, sha512 } from "../lib/polyrepo.mjs";
import { generateImportMap, resolveThroughImportMap, specifiersIn } from "./import-map.mjs";

const USAGE = "Usage: node run.mjs [--work <dir>] [--source-pin link|workspace] [--paths relative|absolute]";
const options = parseArguments(process.argv.slice(2), USAGE);
const WORK = resolve(options.work ?? join(tmpdir(), "pgit-typescript-and-import-maps"));
const CHROME = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** The members of the polyrepo, in dependency order. `needs` are the members each depends on. */
const MEMBERS = [
  { name: "c", pkg: "@poly/c", stable: true, needs: [] },
  { name: "b", pkg: "@poly/b", stable: false, needs: ["c"] },
  { name: "a", pkg: "@poly/a", stable: false, needs: ["b", "c"] },
];

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
const lab = createLab({
  here: dirname(fileURLToPath(import.meta.url)),
  work: WORK,
  members: MEMBERS,
  sourcePin: options["source-pin"],
  paths: options.paths,
});

const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const tsc = (root, tscArguments) => lab.run(join(root, "node_modules", ".bin", "tsc"), tscArguments, { cwd: root });

// ---------------------------------------------------------------------------------------
// The build service, reduced to its essentials. A member is built from its recorded
// commit, against the packages of the members it depends on, with its own tsconfig.
// ---------------------------------------------------------------------------------------

function build(member, thirdParty) {
  const buildOnce = (label) => {
    const mix = { name: `${member.name}-${label}`, source: new Set([member.name]) };
    const root = lab.generateWorkspace(mix, thirdParty, { area: "builds", only: [member.name, ...member.needs] });
    lab.install(root);
    tsc(root, ["-p", join(member.name, "tsconfig.json")]);
    return join(root, member.name);
  };
  const directory = buildOnce("first");
  // The digest ignores the version, so it can be taken from a pack under the declared one.
  const digest = lab.digestOf(lab.pack(directory, member.declared));
  const version = lab.versionFor(member, digest);
  const first = lab.pack(directory, version);
  const second = lab.pack(buildOnce("again"), version); // a rebuild after eviction
  return {
    digest,
    version,
    integrity: sha512(first),
    tarball: lab.store(member, first, version),
    files: [...lab.filesOf(first).keys()],
    rebuildIsIdentical: sha512(first) === sha512(second),
  };
}

// ---------------------------------------------------------------------------------------
// Generated for TypeScript: one project per member held as source, outside the member.
// Each extends the member's own tsconfig and adds what only the workspace knows: which
// of the member's dependencies are also held as source.
// ---------------------------------------------------------------------------------------

function generateTypeScriptProjects(mix, root) {
  const directory = join(root, ".polygit", "typescript");
  const sources = MEMBERS.filter((member) => mix.source.has(member.name));
  for (const member of sources) {
    writeJson(join(directory, `${member.name}.json`), {
      extends: `../../${member.name}/tsconfig.json`,
      compilerOptions: { tsBuildInfoFile: `./${member.name}.tsbuildinfo` },
      references: member.needs.filter((name) => mix.source.has(name)).map((name) => ({ path: `./${name}.json` })),
    });
  }
  writeJson(join(directory, "tsconfig.json"), {
    files: [],
    references: sources.map((member) => ({ path: `./${member.name}.json` })),
  });
  return join(".polygit", "typescript", "tsconfig.json");
}

// ---------------------------------------------------------------------------------------
// Running the program: in Node, and in a browser through the generated import map
// ---------------------------------------------------------------------------------------

function reportFromNode(root) {
  const snippet = 'import { report } from "@poly/a"; console.log(JSON.stringify(await report()));';
  return JSON.parse(lab.run("node", ["--input-type=module", "--eval", snippet], { cwd: root }));
}

/** What Node resolves each bare import to, asked with the `browser` condition switched on. */
function resolveWithNode(edges, realRoot) {
  const snippet =
    "const edges = JSON.parse(process.env.EDGES);" +
    "console.log(JSON.stringify(edges.map(([from, specifier]) => import.meta.resolve(specifier, from))));";
  const asked = edges.map((edge) => [pathToFileURL(join(realRoot, edge.from)).href, edge.specifier]);
  const answers = JSON.parse(
    lab.run(
      "node",
      ["--experimental-import-meta-resolve", "--conditions=browser", "--no-warnings", "--input-type=module", "--eval", snippet],
      { cwd: realRoot, env: { EDGES: JSON.stringify(asked) } },
    ),
  );
  return answers.map((url) => fileURLToPath(url));
}

/** Follow every import from the entry through the import map, without running anything. */
function walkThroughImportMap(root, map, entry) {
  const realRoot = realpathSync(root);
  const problems = [];
  const edges = [];
  const visited = new Set();
  const queue = [resolveThroughImportMap(map, entry, "/.polygit/browser-test.html")];
  while (queue.length) {
    const url = queue.pop();
    if (visited.has(url)) continue;
    visited.add(url);
    const file = join(realRoot, url);
    if (!existsSync(file)) {
      problems.push(`${url} does not exist`);
      continue;
    }
    if (realpathSync(file) !== file) problems.push(`${url} is not the real path of its file`);
    for (const specifier of specifiersIn(readFileSync(file, "utf8"))) {
      const target = resolveThroughImportMap(map, specifier, url);
      if (target === null) problems.push(`${url} imports ${specifier}, which a browser cannot load`);
      else if (target === undefined) problems.push(`${url} imports ${specifier}, which the import map does not cover`);
      else {
        if (!/^(\.\.?\/|\/)/.test(specifier)) edges.push({ from: url, specifier, to: target });
        queue.push(target);
      }
    }
  }
  return { modules: [...visited].sort(), edges, problems };
}

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

/** Load the program in a real browser, with nothing but static files and the import map. */
async function reportFromBrowser(root, map) {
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
    '    const { report } = await import("@poly/a");',
    "    result = await report();",
    "  } catch (error) {",
    "    result = { error: String(error?.stack ?? error) };",
    "  }",
    '  await fetch("/__result", { method: "POST", body: JSON.stringify(result) });',
    "</script>",
    "",
  ].join("\n");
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
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      "--disable-extensions", "--disable-background-networking", "--disable-component-update",
      "--disable-sync", `--user-data-dir=${lab.temporary("browser-profile")}`,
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

// ---------------------------------------------------------------------------------------
// Checks for one mix
// ---------------------------------------------------------------------------------------

/** `name@version` read out of a URL into pnpm's store, e.g. .../.pnpm/nanoid@5.0.7/node_modules/... */
const versionIn = (url, name) => url.match(new RegExp(`/${name.replace("/", "\\+")}@([^/_]+)`))?.[1];

async function verify(mix, root, thirdParty) {
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  const realRoot = realpathSync(root);
  const isSource = (member) => mix.source.has(member.name);
  const timings = {};

  // One incremental build over all the members held as source.
  if (mix.source.size) {
    const project = generateTypeScriptProjects(mix, root);
    let started = Date.now();
    let failure = "";
    try {
      tsc(root, ["-b", project]);
      timings.buildMs = Date.now() - started;
      started = Date.now();
      tsc(root, ["-b", project]);
      timings.rebuildMs = Date.now() - started;
    } catch (error) {
      failure = error.message;
    }
    check("the members held as source build with one tsc -b", !failure, failure);
    if (failure) return { checks, timings };

    // Building from source must give exactly the files of the package.
    for (const member of MEMBERS.filter(isSource)) {
      const packaged = lab.filesOf(member.artifact.tarball);
      const differing = [...packaged.keys()].filter(
        (file) => file !== "package.json" &&
          !(existsSync(join(root, member.name, file)) && readFileSync(join(root, member.name, file)).equals(packaged.get(file))),
      );
      const built = listFiles(join(root, member.name, ".dist"), ".dist").filter((file) => /\.(js|d\.ts)$/.test(file));
      const extra = built.filter((file) => !packaged.has(file));
      check(
        `${member.pkg} built from source has the same files as its package`,
        !differing.length && !extra.length,
        [...differing.map((file) => `differs: ${file}`), ...extra.map((file) => `not in the package: ${file}`)].join("\n"),
      );
    }
  }

  const seen = reportFromNode(root);
  check(
    "one copy of @poly/c in Node",
    seen.oneCopyOfC && seen.where.cSeenByA === seen.where.cSeenByB,
    `${seen.where.cSeenByA} vs ${seen.where.cSeenByB}`,
  );
  const where = { a: seen.where.a, b: seen.where.b, c: seen.where.cSeenByA };
  for (const member of MEMBERS) {
    const file = fileURLToPath(where[member.name]);
    const expected = isSource(member)
      ? file === join(realRoot, member.name, ".dist", "index.js")
      : file.startsWith(join(realRoot, "node_modules", ".pnpm") + sep) && !existsSync(join(root, member.name));
    check(`${member.pkg} comes from ${isSource(member) ? "its checkout" : "its package, with no source on disk"}`, expected, file);
  }

  // Each member sees exactly the version recorded for it.
  const expectedVersions = Object.fromEntries(
    Object.entries(thirdParty.members).flatMap(([pkg, edges]) =>
      edgesOf(edges, false).map(([name, version]) => [`${pkg}>${name}`, version]),
    ),
  );
  const versionsSeen = (report) =>
    Object.fromEntries(Object.entries(report.thirdParty).map(([edge, url]) => [edge, versionIn(url, edge.split(">")[1])]));
  const sameVersions = (report) =>
    Object.entries(expectedVersions).every(([edge, version]) => versionsSeen(report)[edge] === version);
  check("each member sees the third-party versions recorded for it, in Node", sameVersions(seen), JSON.stringify(versionsSeen(seen)));

  const needed = lab.neededThirdParty(mix, thirdParty);
  const installed = lab.installedThirdParty(root);
  check(
    "installed third-party packages are exactly the needed part of the record",
    JSON.stringify(installed) === JSON.stringify(needed),
    `installed: ${installed.join(", ")}\nneeded:    ${needed.join(", ")}`,
  );
  const lock = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
  check(
    "the lockfile carries the recorded checksums",
    [...needed.map((id) => thirdParty.packages[id].integrity), ...MEMBERS.filter((member) => !isSource(member)).map((member) => member.artifact.integrity)]
      .every((integrity) => lock.includes(integrity)),
  );

  // The import map: generated from what is installed, then checked three ways.
  const map = generateImportMap(root);
  writeJson(join(root, ".polygit", "importmap.json"), map);
  const walked = walkThroughImportMap(root, map, "@poly/a");
  check("every import reachable from @poly/a resolves through the import map", !walked.problems.length, walked.problems.join("\n"));

  const nodeSays = resolveWithNode(walked.edges, realRoot);
  const disagreements = walked.edges
    .map((edge, index) => ({ ...edge, node: nodeSays[index] }))
    .filter((edge) => realpathSync(edge.node) !== join(realRoot, edge.to))
    .map((edge) => `${edge.specifier} from ${edge.from}: import map ${edge.to}, Node ${edge.node}`);
  check("the import map and Node agree on every bare import", !disagreements.length, disagreements.join("\n"));

  const browser = await reportFromBrowser(root, map);
  if (browser.skipped) {
    timings.browser = `skipped (${browser.skipped})`;
  } else {
    const missing = (browser.requested ?? []).filter((line) => line.startsWith("404") && !line.includes("favicon"));
    check("the program runs in the browser", !browser.error && !missing.length, [browser.error, ...missing].filter(Boolean).join("\n"));
    if (!browser.error) {
      check("one copy of @poly/c in the browser", browser.oneCopyOfC && browser.where.cSeenByA === browser.where.cSeenByB);
      check("each member sees the third-party versions recorded for it, in the browser", sameVersions(browser), JSON.stringify(versionsSeen(browser)));
      check(
        "the browser gets each file where Node has it",
        browser.where.a === `${browser.origin}/${fileURLToPath(seen.where.a).slice(realRoot.length + 1).split(sep).join("/")}`,
        `${browser.where.a} vs ${seen.where.a}`,
      );
      check(
        "the browser gets the packages' browser builds",
        Object.entries(browser.thirdParty).every(([edge, url]) => !edge.endsWith(">nanoid") || url.endsWith("/index.browser.js")),
        JSON.stringify(browser.thirdParty),
      );
      check("the browser prints what Node prints", browser.output === seen.output, `${browser.output} vs ${seen.output}`);
      timings.browserModules = browser.requested.filter((line) => /\.(js|mjs)$/.test(line)).length;
    }
  }

  return { checks, timings, output: seen.output, scopes: Object.keys(map.scopes).length, modules: walked.modules.length };
}

// ---------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------

console.log(
  `pnpm ${lab.pnpm(["--version"], WORK)}, node ${process.version}, ` +
    `source members pinned by "${lab.sourcePin}", ${lab.paths} paths`,
);
console.log(`work directory: ${WORK}\n`);

lab.createOrigins();
const thirdParty = lab.recordThirdParty();
const allSource = { name: "source-all", source: new Set(MEMBERS.map((member) => member.name)) };
console.log(`TypeScript ${thirdParty.tools.typescript}. Third-party packages a workspace with all source needs here:`);
console.log(`  ${lab.neededThirdParty(allSource, thirdParty).join(", ")}\n`);

console.log("Artifacts (each built from its recorded commit, against the packages it depends on):");
let failures = 0;
for (const member of MEMBERS) {
  member.artifact = build(member, thirdParty);
  const { version, digest, rebuildIsIdentical, files } = member.artifact;
  const leaks = files.filter((file) => /\.map$|\.ts$/.test(file) && !file.endsWith(".d.ts"));
  if (!rebuildIsIdentical || leaks.length) failures++;
  console.log(
    `  ${member.pkg}@${version}  digest ${digest.slice(0, 12)}  rebuild identical: ${rebuildIsIdentical ? "yes" : "NO"}  ` +
      `${files.length} files, source or maps inside: ${leaks.length ? leaks.join(", ") : "none"}`,
  );
}

const mixes = lab.mixes();
console.log("\nMixes:");
const results = [];
for (const mix of mixes) {
  const root = lab.generateWorkspace(mix, thirdParty);
  const result = { mix: mix.name, source: [...mix.source] };
  try {
    result.installMs = lab.install(root);
    Object.assign(result, await verify(mix, root, thirdParty));
  } catch (error) {
    result.error = error.message;
  }
  results.push(result);
  const failed = result.error ? ["unexpected error"] : result.checks.filter((entry) => !entry.ok).map((entry) => entry.name);
  failures += failed.length;
  const timings = result.timings ?? {};
  console.log(
    `  ${mix.name.padEnd(12)} ${failed.length ? "FAIL" : "ok  "}  ` +
      (result.error
        ? ""
        : `${String(result.checks.length).padStart(2)} checks  ` +
          `tsc -b ${timings.buildMs === undefined ? "    –" : `${String(timings.buildMs).padStart(4)} ms`}` +
          `${timings.rebuildMs === undefined ? "" : `, again ${String(timings.rebuildMs).padStart(3)} ms`}  ` +
          `import map: ${result.scopes} scopes, ${result.modules} modules` +
          `${timings.browser ? `  browser ${timings.browser}` : ""}`),
  );
  for (const name of failed) {
    const detail = result.error ?? result.checks.find((entry) => entry.name === name).detail;
    console.log(`      ✗ ${name}${detail ? `\n        ${detail.split("\n").join("\n        ")}` : ""}`);
  }
}

const outputs = new Set(results.map((result) => result.output));
const sameOutput = outputs.size === 1 && !outputs.has(undefined);
if (!sameOutput) failures++;
console.log(`\nSame program output in every mix: ${sameOutput ? "yes" : "NO"}  ${[...outputs].join(" | ")}`);

// Controls: a change in @poly/c that breaks @poly/a, seen from two workspaces.
console.log("\nControls:");
const breakC = (root) => {
  // Rename a field of an exported type. @poly/c stays correct in itself; @poly/a reads the field.
  const file = join(root, "c", "src", "index.ts");
  const before = readFileSync(file, "utf8");
  const after = before.replace("readonly text: string", "readonly message: string").replace("return { text:", "return { message:");
  if (after === before) throw new Error("the control could not make its change");
  writeFileSync(file, after);
};
for (const [label, mix] of [["all members held as source", mixes.at(-1)], ["only @poly/c held as source", mixes.find((entry) => entry.name === "source-c")]]) {
  try {
    const root = lab.generateWorkspace(mix, thirdParty, { directory: `control-breaking-change-${mix.name}` });
    lab.install(root);
    const project = generateTypeScriptProjects(mix, root);
    tsc(root, ["-b", project]);
    breakC(root);
    let compiler = "compiles";
    try {
      tsc(root, ["-b", project]);
    } catch (error) {
      const errors = [...error.message.matchAll(/\b([abc])\/src\/[\w.]+\(\d+,\d+\): error TS\d+/g)];
      compiler = `fails to compile (${errors.map((match) => match[0]).join("; ") || error.message})`;
    }
    // Where @poly/a is source, the compiler must stop the change, and only in @poly/a.
    // Where @poly/a is a package, nothing local can notice, and the program goes wrong.
    const output = compiler === "compiles" ? reportFromNode(root).output : "";
    const expected = mix.source.has("a")
      ? /^fails to compile \(a\/src\/[\w.]+\(\d+,\d+\): error TS\d+\)$/.test(compiler)
      : compiler === "compiles" && output.startsWith("undefined");
    if (!expected) failures++;
    console.log(
      `  a breaking change in @poly/c, ${label}: ${compiler}` +
        `${output ? `, and the program then prints "${output}"` : ""}${expected ? "" : "  UNEXPECTED"}`,
    );
  } catch (error) {
    failures++;
    console.log(`  a breaking change in @poly/c, ${label}: UNEXPECTED ERROR\n${error.message}`);
  }
}

try {
  const root = lab.generateWorkspace(mixes.at(-1), thirdParty, { directory: "control-no-third-party-pins", pinThirdParty: false });
  lab.install(root);
  const drifted = lab.installedThirdParty(root).filter((id) => !thirdParty.packages[id]);
  if (!drifted.length) failures++;
  console.log(`  without third-party pins: ${drifted.length ? `drifts, as expected (${drifted.join(", ")})` : "NO DRIFT, unexpected"}`);
} catch (error) {
  failures++;
  console.log(`  without third-party pins: UNEXPECTED ERROR\n${error.message}`);
}

writeJson(join(WORK, "result.json"), {
  pnpm: lab.pnpm(["--version"], WORK),
  typescript: thirdParty.tools.typescript,
  sourcePin: lab.sourcePin,
  paths: lab.paths,
  members: MEMBERS,
  results,
});
console.log(`\n${failures ? `${failures} FAILURE(S)` : "All checks passed"}. Details: ${join(WORK, "result.json")}`);
process.exitCode = failures ? 1 : 0;
