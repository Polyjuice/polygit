// Prototype: every member works on its own.
//
// Four fixture repositories become members of a polyrepo. Each has its own lockfile,
// written by npm, and its own `build` script. The stand-in for pgit in engine.mjs installs
// every member from its own lockfile, links the internal packages in, and decides when a
// member's own script runs. This file plays the situations and checks the results.
//
// The last part adds two more members: one that uses pnpm, and one that uses npm and
// depends on it.
//
//   node prototype/members/run.mjs [--work <dir>] [--only <part,part>]
//
// It needs node, npm, pnpm, git and tar, and the network for third-party packages.
// PNPM_CMD chooses the pnpm to use, e.g. PNPM_CMD="corepack pnpm@12.29.0".

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findPackage, resolveThroughImportMap } from "../typescript-and-import-maps/import-map.mjs";
import { startEditor } from "../editor/lsp.mjs";
import { generateImportMap, reportFromBrowser, walkImports } from "./browser.mjs";
import { createPolyrepo, hashOf, listFiles, planTree, readJson, resolveIn, run, satisfies } from "./engine.mjs";
import { folderNameOf, planPnpmTree } from "./pnpm.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const options = {};
for (let index = 2; index < process.argv.length; index += 2) options[process.argv[index].slice(2)] = process.argv[index + 1];
const work = options.work ?? join(tmpdir(), "polygit-members-prototype");
const only = options.only?.split(",");
const wanted = (part) => !only || only.includes(part);

// Everything is made anew, except the files of third-party packages already fetched.
mkdirSync(work, { recursive: true });
for (const entry of readdirSync(work)) if (entry !== "kept") rmSync(join(work, entry), { recursive: true, force: true });

let passed = 0;
const failures = [];
const short = (text) => String(text).replaceAll(realpathSync(work), "<work>").replaceAll(work, "<work>");
function check(label, ok, detail = "") {
  if (ok) passed++;
  else failures.push(label);
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail ? `\n          ${short(detail).split("\n").join("\n          ")}` : ""}`);
}
const part = (title) => console.log(`\n${title}`);

// ---------------------------------------------------------------------------------------
// The registry of internal packages, and the polyrepo
// ---------------------------------------------------------------------------------------

const registryDirectory = join(work, "registry");
mkdirSync(registryDirectory, { recursive: true });
// It answers every name: ours itself, and every other name from the public registry. The
// names of the fixtures are never sent there: where the registry would pass one on, it
// only writes that down.
const registryFile = (name) => join(registryDirectory, name);
writeFileSync(registryFile(".options.json"), JSON.stringify({ dry: ["@poly/*", "@outside/*", "plain-*"] }));
writeFileSync(registryFile(".names.json"), "[]");
writeFileSync(registryFile(".passed.log"), "");
const registryProcess = spawn(process.execPath, [join(here, "registry.mjs"), registryDirectory, "https://registry.npmjs.org"], { stdio: ["ignore", "pipe", "inherit"] });
const registry = await new Promise((resolve) => registryProcess.stdout.once("data", (chunk) => resolve(String(chunk).trim())));

function publish(manifest, tarball) {
  const folder = join(registryDirectory, manifest.name.replace("/", "+"));
  mkdirSync(folder, { recursive: true });
  cpSync(tarball, join(folder, `${manifest.version}.tgz`));
  writeFileSync(join(folder, `${manifest.version}.json`), JSON.stringify(manifest));
}

/** Tell the registry a name of ours. */
function announce(name) {
  const names = new Set(readJson(registryFile(".names.json")));
  writeFileSync(registryFile(".names.json"), JSON.stringify([...names.add(name)]));
}
/** Every name the registry passed on, or would have: one entry for each time it asked about a name, and one for each file. */
const passedOn = () => readFileSync(registryFile(".passed.log"), "utf8").split("\n").filter(Boolean);

const polyrepo = createPolyrepo({ here, work, registry, publish, announce });
const ORDER = ["c", "kit", "b", "a"];
const versionOf = (lock, name) => lock.packages[`node_modules/${name}`]?.version;
const edit = (file, change) => writeFileSync(file, change(readFileSync(file, "utf8")));
const editJson = (file, change) => {
  const value = readJson(file);
  change(value);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

/** Every installed package below a directory: where it lies, what it is, and a hash of its files. */
function listTree(directory, folders = [""]) {
  const found = new Map();
  const hashOfFiles = (path) => {
    const files = listFiles(path).filter((file) => !file.split("/").includes("node_modules")).sort();
    return hashOf(...files.flatMap((file) => [file, readFileSync(join(path, file)).toString("base64")]));
  };
  const visit = (path, key) => {
    if (lstatSync(path).isSymbolicLink()) return found.set(key, { link: realpathSync(path) });
    if (!existsSync(join(path, "package.json"))) return undefined;
    const manifest = readJson(join(path, "package.json"));
    found.set(key, { id: `${manifest.name}@${manifest.version}`, hash: hashOfFiles(path) });
    return scan(join(path, "node_modules"), `${key}/node_modules`);
  };
  const scan = (modules, prefix) => {
    if (!existsSync(modules)) return;
    for (const name of readdirSync(modules)) {
      if (name.startsWith(".")) continue;
      if (name.startsWith("@")) for (const inner of readdirSync(join(modules, name))) visit(join(modules, name, inner), `${prefix}/${name}/${inner}`);
      else visit(join(modules, name), `${prefix}/${name}`);
    }
  };
  for (const folder of folders) scan(join(directory, folder, "node_modules"), `${folder ? `${folder}/` : ""}node_modules`);
  return found;
}

/** Name and version of the package a file belongs to. */
function packageOfFile(file) {
  let directory = dirname(file);
  while (!existsSync(join(directory, "package.json")) || !readJson(join(directory, "package.json")).name) directory = dirname(directory);
  const manifest = readJson(join(directory, "package.json"));
  return { directory, id: `${manifest.name}@${manifest.version}` };
}

/** Run the program of @poly/a where @poly/a lies in a workspace, and say what it saw. */
function runProgram(workspace) {
  const entry = join(polyrepo.placeOf(workspace, "@poly/a"), ".dist", "index.js");
  const snippet = "const { report } = await import(process.argv[1]); console.log(JSON.stringify(await report()));";
  const report = JSON.parse(run(process.execPath, ["--input-type=module", "--eval", snippet, pathToFileURL(entry).href], { cwd: workspace.root }));
  const seen = Object.fromEntries(Object.entries(report.resolved).map(([edge, url]) => [edge, packageOfFile(fileURLToPath(url)).id]));
  // What p-limit itself gets, from where a and from where c find it.
  for (const edge of ["a > p-limit", "c > p-limit"]) {
    const from = packageOfFile(fileURLToPath(report.resolved[edge])).directory;
    seen[`${edge} > yocto-queue`] = `yocto-queue@${readJson(join(findPackage(from, "yocto-queue"), "package.json")).version}`;
  }
  const where = Object.fromEntries(Object.entries(report.where).map(([name, url]) => [name, realpathSync(fileURLToPath(url))]));
  return { output: report.output.replace(/\d+$/, "N"), seen, where };
}

/**
 * Everything installed for a member in pnpm's layout: each package below `node_modules/.pnpm`
 * with a hash of its files, each link with where it leads, and the names of the commands.
 * A link that stays inside the member is given from the member's root.
 */
function listPnpmTree(directory, folders) {
  const found = new Map();
  const base = realpathSync(directory);
  const inside = (path) => {
    const real = realpathSync(path);
    return real.startsWith(`${base}/`) ? real.slice(base.length + 1) : real;
  };
  const hashOfFiles = (path) => {
    const files = listFiles(path).filter((file) => !file.split("/").includes("node_modules")).sort();
    return hashOf(...files.flatMap((file) => [file, readFileSync(join(path, file)).toString("base64")]));
  };
  const scan = (modules, prefix) => {
    if (!existsSync(modules)) return;
    for (const name of readdirSync(modules)) {
      if (name === ".bin") found.set(`${prefix}/.bin`, { commands: readdirSync(join(modules, name)).sort() });
      if (name.startsWith(".")) continue;
      for (const inner of name.startsWith("@") ? readdirSync(join(modules, name)).map((entry) => `${name}/${entry}`) : [name]) {
        const path = join(modules, inner);
        const key = `${prefix}/${inner}`;
        if (lstatSync(path).isSymbolicLink()) found.set(key, { link: existsSync(path) ? inside(path) : `nowhere: ${readlinkSync(path)}` });
        else if (existsSync(join(path, "package.json"))) {
          const manifest = readJson(join(path, "package.json"));
          found.set(key, { id: `${manifest.name}@${manifest.version}`, hash: hashOfFiles(path) });
        }
      }
    }
  };
  for (const folder of folders) scan(join(directory, folder, "node_modules"), join(folder, "node_modules"));
  const virtual = join(directory, "node_modules", ".pnpm");
  for (const name of existsSync(virtual) ? readdirSync(virtual) : []) {
    if (name === "node_modules") scan(join(virtual, name), "node_modules/.pnpm/node_modules");
    else scan(join(virtual, name, "node_modules"), `node_modules/.pnpm/${name}/node_modules`);
  }
  return found;
}

/** Run the program of @poly/app where @poly/app lies in a workspace, and say what it saw. */
function runApp(workspace) {
  const entry = join(polyrepo.placeOf(workspace, "@poly/app"), ".dist", "index.js");
  const snippet = "const { report } = await import(process.argv[1]); console.log(JSON.stringify(await report()));";
  const report = JSON.parse(run(process.execPath, ["--input-type=module", "--eval", snippet, pathToFileURL(entry).href], { cwd: workspace.root }));
  const seen = Object.fromEntries(Object.entries(report.resolved).map(([edge, url]) => [edge, packageOfFile(fileURLToPath(url)).id]));
  for (const edge of ["numeric > p-limit", "c > p-limit"]) {
    const from = packageOfFile(fileURLToPath(report.resolved[edge])).directory;
    seen[`${edge} > yocto-queue`] = `yocto-queue@${readJson(join(findPackage(from, "yocto-queue"), "package.json")).version}`;
  }
  const where = Object.fromEntries(Object.entries(report.where).map(([name, url]) => [name, realpathSync(fileURLToPath(url))]));
  return { output: report.output.replace(/\d+$/, "N"), seen, where };
}

const scriptsSince = (mark) => polyrepo.scriptsRun.slice(mark).map((entry) => entry.member).sort().join(" ");
const actionsOf = (result) => [...result.states.values()].map((state) => `${state.member}:${state.action}`).sort().join(" ");

try {
  // -------------------------------------------------------------------------------------
  // Setting up: each member comes into the polyrepo after what it depends on is published
  // -------------------------------------------------------------------------------------

  part("Setting up: the members come into the polyrepo");
  const early = polyrepo.createOrigin("b");
  check("npm cannot write the lockfile of b before the packages it depends on are published", Boolean(early.refused) && /E404|404/.test(early.refused), early.refused);
  for (const name of ORDER) {
    const created = polyrepo.createOrigin(name);
    if (created.refused) throw new Error(`npm could not write the lockfile of ${name}:\n${created.refused}`);
    await polyrepo.buildAndPublish(name);
  }
  const members = Object.fromEntries(polyrepo.members.map((member) => [member.name, member]));
  check("npm wrote a lockfile for each of the four members", ORDER.every((name) => members[name].lock?.lockfileVersion === 3));
  check("the build service built every member alone and published its packages", ORDER.every((name) => polyrepo.service.byMember.has(name)) && polyrepo.service.packages.size === 6, [...polyrepo.service.packages.keys()].join(" "));
  const compilers = ORDER.map((name) => `${name}:${versionOf(members[name].lock, "typescript")?.split(".")[0]}`).join(" ");
  check("three compilers side by side: a and b on TypeScript 7, kit on 6, c on 5", compilers === "c:5 kit:6 b:7 a:7", compilers);
  check("the packages of kit name no compiler: its root holds it for them", members.kit.packages.filter((pkg) => pkg.dir !== ".").every((pkg) => !pkg.manifest.devDependencies?.typescript));
  check("a folder that kit does not list is not a package, although it is named like one", !members.kit.packages.some((pkg) => pkg.dir === "examples/demo"));
  const queueIn = (name) => members[name].lock.packages[resolveIn(members[name].lock.packages, "node_modules/p-limit", "yocto-queue")].version;
  check("two lockfiles give p-limit 4.0.0 different dependencies", versionOf(members.a.lock, "p-limit") === "4.0.0" && versionOf(members.c.lock, "p-limit") === "4.0.0" && queueIn("c") === "1.0.0" && queueIn("a") !== "1.0.0", `a: yocto-queue ${queueIn("a")}, c: yocto-queue ${queueIn("c")}`);
  check("two lockfiles hold different versions of nanoid", versionOf(members.a.lock, "nanoid") === "5.0.7" && versionOf(members.b.lock, "nanoid") === "5.0.9");

  // -------------------------------------------------------------------------------------
  if (wanted("alone") || wanted("install")) {
    part("Alone: each member is cloned by itself, and uses npm and nothing of pgit");
    for (const name of ORDER) {
      const directory = join(work, "alone", name);
      polyrepo.git(["clone", "--quiet", members[name].origin, directory], work);
      polyrepo.npm(["ci"], directory);
      if (members[name].build) polyrepo.npm(["run", "build"], directory);
      const { packed, problems } = polyrepo.packagesOf(members[name], directory);
      const same = polyrepo.published(members[name]).every((pkg) => packed[pkg.name].digest === polyrepo.service.packages.get(pkg.name).digest);
      check(`${name} installs with npm ci, builds with its own script, and gives the packages the build service made`, same && problems.length === 0, problems.join("\n"));
    }
  }

  // -------------------------------------------------------------------------------------
  if (wanted("install")) {
    part("Install: every member gets its own tree, from its own lockfile");
    const first = await polyrepo.createWorkspace({ name: "all-source", source: ORDER });
    const internal = new Set(polyrepo.members.flatMap((member) => member.packages.map((pkg) => pkg.name)));
    for (const name of ORDER) {
      const member = members[name];
      const folders = member.packages.map((pkg) => pkg.key);
      const mine = listTree(join(first.root, name), folders);
      const theirs = listTree(join(work, "alone", name), folders);
      const placed = [...mine].filter(([, entry]) => !entry.link);
      const different = placed.filter(([key, entry]) => theirs.get(key)?.id !== entry.id || theirs.get(key)?.hash !== entry.hash).map(([key]) => key);
      check(`${name}: the ${placed.length} third-party packages lie where npm ci puts them, with the same files`, placed.length > 0 && different.length === 0, different.join("\n"));

      // What npm installed in addition must be an internal package, or something the
      // lockfile lists only because an internal package needs it.
      const own = new Set(member.packages.map((pkg) => pkg.name));
      const forInternal = new Set();
      const follow = (key) => {
        const entry = member.lock.packages[key];
        for (const dependency of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies })) {
          const found = resolveIn(member.lock.packages, key, dependency);
          if (found && !forInternal.has(found)) {
            forInternal.add(found);
            follow(found);
          }
        }
      };
      const internalKeys = Object.keys(member.lock.packages).filter((key) => key.includes("node_modules/") && internal.has(key.slice(key.lastIndexOf("node_modules/") + 13)) && !member.lock.packages[key].link);
      for (const key of internalKeys) follow(key);
      const extra = [...theirs.keys()].filter((key) => !mine.has(key) || (mine.get(key).link && !theirs.get(key).link));
      const unexplained = extra.filter((key) => !internalKeys.includes(key) && !forInternal.has(key));
      check(`${name}: what npm ci holds in addition (${extra.length}) is internal packages and what only they need`, unexplained.length === 0, unexplained.join("\n"));

      const plan = planTree(member.lock, { internal, own, roots: folders, development: true });
      const links = plan.internalLinks.map((dependency) => [dependency, mine.get(`node_modules/${dependency}`)?.link]);
      check(`${name}: each internal package it declares (${plan.internalLinks.join(", ") || "none"}) is a link to that package's one place`, links.every(([dependency, link]) => link === realpathSync(polyrepo.placeOf(first, dependency))));
    }
    const idAt = (name, key) => listTree(join(first.root, name)).get(key)?.id;
    check("a and b hold different versions of nanoid, side by side", idAt("a", "node_modules/nanoid") === "nanoid@5.0.7" && idAt("b", "node_modules/nanoid") === "nanoid@5.0.9");
    check("p-limit 4.0.0 gets yocto-queue 1.0.0 in c and a newer one in a", idAt("c", "node_modules/yocto-queue") === "yocto-queue@1.0.0" && idAt("a", "node_modules/yocto-queue") !== "yocto-queue@1.0.0" && idAt("a", "node_modules/p-limit") === idAt("c", "node_modules/p-limit"), `${idAt("a", "node_modules/yocto-queue")} / ${idAt("c", "node_modules/yocto-queue")}`);
    const platforms = Object.keys(members.a.lock.packages).filter((key) => key.startsWith("node_modules/@typescript/"));
    const platformsPlaced = [...listTree(join(first.root, "a")).keys()].filter((key) => key.startsWith("node_modules/@typescript/"));
    check(`of the ${platforms.length} per-platform packages in the lockfile of a, the one for this machine is installed`, platforms.length > 1 && platformsPlaced.length === 1, platformsPlaced.join(" "));
    check("the workspace root holds no package.json and no node_modules", !existsSync(join(first.root, "package.json")) && !existsSync(join(first.root, "node_modules")), readdirSync(first.root).join(" "));
    // A tool of a has an install script. pgit ran it, and the comparison above found the
    // package as npm ci leaves it.
    const tool = "node_modules/esbuild";
    const ranFor = polyrepo.installed.scriptsRun.filter((entry) => entry.directory === join(first.root, "a")).map((entry) => `${entry.key}:${entry.event}`).join(" ");
    const says = run(join(first.root, "a", "node_modules", ".bin", "esbuild"), ["--version"]);
    check("the install script of esbuild was run in the tree of a, and its command works", ranFor === `${tool}:postinstall` && says === "0.25.0", `${ranFor} / ${says}`);
    const storedShim = readFileSync(join(polyrepo.storePathOf(members.a.lock.packages[tool]), "bin", "esbuild"));
    const placedShim = readFileSync(join(first.root, "a", tool, "bin", "esbuild"));
    check("that package is a copy of its own in the tree, and the stored one is as it was fetched", statSync(join(first.root, "a", tool, "package.json")).nlink === 1 && storedShim.subarray(0, 2).toString() === "#!", `stored starts with ${JSON.stringify(storedShim.subarray(0, 20).toString())}`);
    console.log(`        (the script ${storedShim.equals(placedShim) ? "left" : "replaced"} bin/esbuild in the tree)`);

    const fetchedByFirst = polyrepo.installed.fetched.length;
    const placedBefore = polyrepo.installed.filesPlaced;
    const started = Date.now();
    const second = await polyrepo.createWorkspace({ name: "all-source-again", source: ORDER });
    const took = Date.now() - started;
    const file = "node_modules/typescript/package.json";
    const one = statSync(join(first.root, "a", file));
    const two = statSync(join(second.root, "a", file));
    check(`a second workspace fetches nothing and shares its files with the first: ${polyrepo.installed.filesPlaced - placedBefore} files placed in ${took} ms`, polyrepo.installed.fetched.length === fetchedByFirst && one.ino === two.ino && one.nlink >= 3, `fetched ${polyrepo.installed.fetched.length - fetchedByFirst}, links ${one.nlink}`);
    console.log(`        (third-party packages fetched in this run: ${polyrepo.installed.fetched.length}, each once, when a build on the service first needed it)`);
  }

  // -------------------------------------------------------------------------------------
  if (wanted("mixes")) {
    part("Mixes: every choice of members held as source gives the same result");
    const mixes = [];
    for (let bits = 0; bits < 2 ** ORDER.length; bits++) mixes.push(ORDER.filter((_, index) => bits & (1 << index)));
    let reference;
    for (const source of mixes) {
      const label = `source ${source.join(" ") || "none"}`;
      const workspace = await polyrepo.createWorkspace({ name: `mix-${source.join("-") || "none"}`, source });
      const problems = [];
      const mark = polyrepo.scriptsRun.length;

      // A new workspace: everything that is held as source was built by the service already.
      const fetched = await polyrepo.bringUpToDate(workspace, { fetch: true });
      if ([...fetched.states.values()].some((state) => state.action !== "fetched")) problems.push(`not everything was fetched: ${actionsOf(fetched)}`);
      if (polyrepo.scriptsRun.length !== mark) problems.push(`build scripts ran in a new workspace: ${scriptsSince(mark)}`);
      for (const state of fetched.states.values()) {
        if (state.fingerprint !== polyrepo.service.byMember.get(state.member).fingerprint) problems.push(`${state.member} has another fingerprint than the build service gave it`);
      }
      const afterFetch = runProgram(workspace);
      reference ??= afterFetch;
      if (JSON.stringify([afterFetch.output, afterFetch.seen]) !== JSON.stringify([reference.output, reference.seen])) problems.push(`the program gives another result: ${JSON.stringify(afterFetch)}`);
      for (const [letter, file] of Object.entries(afterFetch.where)) {
        const expected = realpathSync(join(polyrepo.placeOf(workspace, `@poly/${letter}`), ".dist", "index.js"));
        if (file !== expected) problems.push(`@poly/${letter} was loaded from ${file}`);
      }

      // Built here, by each member's own script, the packages are the ones the service made.
      rmSync(join(workspace.root, ".polygit", "stamps"), { recursive: true, force: true });
      const built = await polyrepo.bringUpToDate(workspace);
      const expectedScripts = source.filter((name) => members[name].build).sort().join(" ");
      if (scriptsSince(mark) !== expectedScripts) problems.push(`build scripts run: ${scriptsSince(mark)}; expected: ${expectedScripts}`);
      for (const state of built.states.values()) {
        if (state.action !== "built") problems.push(`${state.member}: ${state.action} ${state.output ?? ""} ${(state.problems ?? []).join("; ")}`);
        for (const [name, digest] of Object.entries(state.digests ?? {})) {
          if (digest !== polyrepo.service.packages.get(name).digest) problems.push(`${name} built here differs from the package the service made`);
        }
      }
      const afterBuild = runProgram(workspace);
      if (JSON.stringify([afterBuild.output, afterBuild.seen]) !== JSON.stringify([reference.output, reference.seen])) problems.push("the program gives another result after building here");
      check(label, problems.length === 0, problems.join("\n"));
    }
    console.log(`        the program printed: ${reference.output}`);
    console.log(`        and saw: ${Object.entries(reference.seen).map(([edge, id]) => `${edge} = ${id.slice(id.lastIndexOf("@") + 1)}`).join(", ")}`);
  }

  // -------------------------------------------------------------------------------------
  if (wanted("need")) {
    part("Need: a member is built when what it is made from has changed, and only then");
    const workspace = await polyrepo.createWorkspace({ name: "need", source: ORDER });
    await polyrepo.bringUpToDate(workspace, { fetch: true });
    const step = async (label, expectedScripts, expectedActions, change, settings = {}) => {
      change?.();
      const mark = polyrepo.scriptsRun.length;
      const result = await polyrepo.bringUpToDate(workspace, settings);
      const actions = actionsOf(result);
      check(label, scriptsSince(mark) === expectedScripts && (!expectedActions || actions === expectedActions), `scripts run: ${scriptsSince(mark) || "none"}\n${actions}`);
      return result;
    };
    const source = join(workspace.root, "c", "src", "index.ts");
    await step("nothing changed: no script runs", "", "a:kept b:kept c:kept kit:kept");
    await step("a file is saved again unchanged: no script runs", "", undefined, () => writeFileSync(source, readFileSync(source)));
    await step("a file of c that is not in its package changes: the script of c runs, its package comes out the same, and nothing else is built", "c", "a:kept b:kept c:built kit:kept", () =>
      edit(join(workspace.root, "c", "CONTRIBUTING.md"), (text) => `${text}\nMore words.\n`),
    );
    await step("the README of c changes: npm packs it into the package, so every member that reads c is built once", "a b c", "a:built b:built c:built kit:kept", () =>
      edit(join(workspace.root, "c", "README.md"), (text) => `${text}\nMore words.\n`),
    );
    await step("the implementation of c changes: c is built, and every member that reads it is built once", "a b c", "a:built b:built c:built kit:kept", () =>
      edit(source, (text) => text.replace("text.toUpperCase()", "text.toLocaleUpperCase()")),
    );
    await step("asked again: no script runs", "");
    const stamped = statSync(source);
    await step("a change under an old timestamp is still noticed", "a b c", undefined, () => {
      edit(source, (text) => text.replace("toLocaleUpperCase()", "toUpperCase()   "));
      utimesSync(source, stamped.atime, stamped.mtime);
    });
    const back = await step("c is put back to its commit: no script runs", "", undefined, () => polyrepo.restore(workspace, "c"), { fetch: true });
    check("its build is fetched from the build service instead", back.states.get("c").action === "fetched", actionsOf(back));
    const both = await step("one package of kit changes: kit is built as a whole by its own script, then a; b and c are not", "a kit", "a:built b:kept c:kept kit:built", () =>
      edit(join(workspace.root, "kit", "d", "src", "index.ts"), (text) => text.replace("let total = 0;", "let total = 0; // counted from nothing")),
    );
    const order = both.log.map((entry) => entry.member).join(" ");
    check("kit was built before a, which reads its packages", order === "kit a", order);
    const together = await step("c and kit change: they are built at the same time, then what reads them", "a b c kit", undefined, () => {
      edit(source, (text) => text.replace("text.toUpperCase()", "text.toLocaleUpperCase()"));
      edit(join(workspace.root, "kit", "d", "src", "index.ts"), (text) => text.replace("// counted from nothing", "// counted from zero"));
    });
    const spans = Object.fromEntries(together.log.map((entry) => [entry.member, entry]));
    check("c and kit overlapped in time, and a started after both", spans.c.started < spans.kit.ended && spans.kit.started < spans.c.ended && spans.a.started >= Math.max(spans.b.ended, spans.kit.ended), JSON.stringify(together.log));
  }

  // -------------------------------------------------------------------------------------
  if (wanted("order")) {
    part("Order: a member is built after what it reads, also through a member held as a package");
    const workspace = await polyrepo.createWorkspace({ name: "order", source: ["a", "c"] });
    await polyrepo.bringUpToDate(workspace, { fetch: true });
    // c renames a field that a reads through the declarations of b, which is a package here.
    edit(join(workspace.root, "c", "src", "index.ts"), (text) => text.replace("readonly text: string;", "readonly words: string;").replace("return { text:", "return { words:"));
    const result = await polyrepo.bringUpToDate(workspace);
    const a = result.states.get("a");
    const order = result.log.map((entry) => entry.member).join(" ");
    check("with a and c as source and b as a package, c is built before a", order === "c a", order);
    check("so the build of a sees the change in c, and fails as it should", a.action === "failed" && /text/.test(a.output), a.output);
  }

  // -------------------------------------------------------------------------------------
  if (wanted("undeclared")) {
    part("Undeclared: what a member did not declare");
    const tryBoth = async (memberName, change, source = ORDER) => {
      const workspace = await polyrepo.createWorkspace({ name: `undeclared-${memberName}-${source.length}`, source });
      await polyrepo.bringUpToDate(workspace, { fetch: true });
      change(join(workspace.root, memberName));
      const here = (await polyrepo.bringUpToDate(workspace)).states.get(memberName);
      const variant = polyrepo.variantOf(memberName, change);
      const there = await polyrepo.buildOnService(memberName, { ...variant, label: `variant-${polyrepo.scriptsRun.length}`, keep: false });
      return { here, there };
    };
    const said = (state) => `${state.output ?? ""}\n${(state.problems ?? []).join("\n")}`;

    const reach = await tryBoth("a", (directory) => edit(join(directory, "src", "index.ts"), (text) => `import { sum } from "@poly/d";\nexport const six = sum([1, 2, 3]);\n${text}`));
    check("a imports @poly/d, which it reaches only through @poly/e: it fails in a workspace", reach.here.action === "failed" && /@poly\/d/.test(said(reach.here)), said(reach.here));
    check("and on the build service, in the same way", reach.there.failed && /@poly\/d/.test(said(reach.there)), said(reach.there));

    const neighbour = await tryBoth("kit", (directory) => edit(join(directory, "d", "src", "index.ts"), (text) => `import Queue from "yocto-queue";\nexport const queue = new Queue<number>();\n${text}`));
    check("@poly/d imports a package that only its neighbour @poly/e declares: its build passes, as it does alone", !/error/i.test(neighbour.here.output ?? ""), said(neighbour.here));
    check("but the package is refused when it is packed, in a workspace", neighbour.here.action === "failed" && /yocto-queue, which is not among its dependencies/.test(said(neighbour.here)), said(neighbour.here));
    check("and on the build service", neighbour.there.failed && /yocto-queue, which is not among its dependencies/.test(said(neighbour.there)), said(neighbour.there));

    const outside = (directory) => editJson(join(directory, "tsconfig.json"), (config) => (config.extends = "../kit/tsconfig.base.json"));
    const beside = await tryBoth("b", outside);
    check("b takes its configuration from the checkout of kit beside it: in a workspace that holds kit as source it builds", beside.here.action === "built", said(beside.here));
    check("on the build service it fails, because no other member's source is there", beside.there.failed && /tsconfig\.base\.json|kit/.test(said(beside.there)), said(beside.there));
    const without = await tryBoth("b", outside, ["b", "c", "a"]);
    check("and in a workspace that holds kit as a package it fails too", without.here.action === "failed", said(without.here));

    // A configuration in the folder above the member: the workspace root, which holds nothing.
    const above = (directory) => editJson(join(directory, "tsconfig.json"), (config) => (config.extends = "../tsconfig.base.json"));
    const fromRoot = await tryBoth("b", above, ["b", "c"]);
    check("b takes its configuration from a file in the folder above it: the workspace root holds nothing, so it fails in a workspace", fromRoot.here.action === "failed" && /tsconfig\.base\.json/.test(said(fromRoot.here)), said(fromRoot.here));
    check("and on the build service", fromRoot.there.failed && /tsconfig\.base\.json/.test(said(fromRoot.there)), said(fromRoot.there));
    {
      // A developer who has put such a file there by hand builds, as on our machines today.
      const workspace = await polyrepo.createWorkspace({ name: "undeclared-root-file", source: ["b", "c"] });
      await polyrepo.bringUpToDate(workspace, { fetch: true });
      cpSync(join(here, "repos", "kit", "tsconfig.base.json"), join(workspace.root, "tsconfig.base.json"));
      above(join(workspace.root, "b"));
      const built = (await polyrepo.bringUpToDate(workspace)).states.get("b");
      check("where a developer has put that file there by hand, b builds: only the build service shows that b does not work alone", built.action === "built", said(built));
    }

    const stray = await tryBoth("c", (directory) => editJson(join(directory, "package.json"), (manifest) => (manifest.scripts.build += ` && node -e "require('fs').writeFileSync('made.txt', 'x')"`)));
    check("a build that writes a file git does not ignore is refused, in a workspace", stray.here.action === "failed" && /does not ignore/.test(said(stray.here)), said(stray.here));
    check("and on the build service", stray.there.failed && /does not ignore/.test(said(stray.there)), said(stray.there));
  }

  // -------------------------------------------------------------------------------------
  if (wanted("outside")) {
    part("Outside: a package of ours from a repository that is not a member");
    // The repository outside publishes its package by its own means. It asks for @poly/d.
    const made = join(polyrepo.temporary("outside"), "h");
    mkdirSync(made, { recursive: true });
    const manifest = { name: "@outside/h", version: "1.0.0", type: "module", exports: { ".": { types: "./index.d.ts", default: "./index.js" } }, dependencies: { "@poly/d": "^0.3.0" } };
    writeFileSync(join(made, "package.json"), JSON.stringify(manifest, null, 2));
    writeFileSync(join(made, "index.js"), 'import { sum, where } from "@poly/d";\nexport const six = sum([1, 2, 3]);\nexport const dWhere = where;\n');
    writeFileSync(join(made, "index.d.ts"), "export declare const six: number;\nexport declare const dWhere: string;\n");
    polyrepo.npm(["pack", "--pack-destination", dirname(made)], made);
    publish(manifest, join(dirname(made), "outside-h-1.0.0.tgz"));

    // a starts to use it, the way any third-party package comes in: with npm.
    const variant = polyrepo.variantOf("a", (directory) => {
      appendFileSync(join(directory, ".npmrc"), `@outside:registry=${registry}/\n`);
      polyrepo.npm(["install", "--package-lock-only", "--ignore-scripts", "@outside/h@1.0.0"], directory);
      edit(join(directory, "src", "index.ts"), (text) => `import { dWhere, six } from "@outside/h";\nexport const outside = { dWhere, six };\n${text}`);
    });
    const refusals = await polyrepo.refusalsOf("a", variant.origin);
    check("a declares it and npm pins it in the lockfile of a: nothing is refused", refusals.length === 0, refusals.join("\n"));
    const there = await polyrepo.buildOnService("a", { ...variant, label: "outside", keep: false });
    check("the build service builds a with it", !there.failed, `${there.output ?? ""}\n${(there.problems ?? []).join("\n")}`);

    const workspace = await polyrepo.createWorkspace({ name: "outside", source: ["a", "kit"], clone: { a: variant } });
    const result = await polyrepo.bringUpToDate(workspace, { fetch: true });
    check("a workspace with a and kit as source builds a with it", result.states.get("a").action === "built", actionsOf(result));
    const tree = listTree(join(workspace.root, "a"));
    check("it lies in the tree of a as the third-party package it is", tree.get("node_modules/@outside/h")?.id === "@outside/h@1.0.0");
    check("@poly/d, which only that package asks for, is a link to the one place of @poly/d", tree.get("node_modules/@poly/d")?.link === realpathSync(polyrepo.placeOf(workspace, "@poly/d")));
    const snippet = "const { outside } = await import(process.argv[1]); console.log(JSON.stringify(outside));";
    const seen = JSON.parse(run(process.execPath, ["--input-type=module", "--eval", snippet, pathToFileURL(join(workspace.root, "a", ".dist", "index.js")).href]));
    check("so the outside package runs on the checkout of kit, not on the version its own range would pick", seen.six === 6 && realpathSync(fileURLToPath(seen.dWhere)) === realpathSync(join(workspace.root, "kit", "d", ".dist", "index.js")), JSON.stringify(seen));
    check("and a now reads @poly/d: it is built after kit", polyrepo.readsOf(polyrepo.readMember("a", join(workspace.root, "a"))).includes("@poly/d"));
  }

  // -------------------------------------------------------------------------------------
  if (wanted("rules")) {
    part("Rules: what is refused when a member is pushed");
    const checkout = (memberName, change) => {
      const directory = join(polyrepo.temporary("push"), memberName);
      polyrepo.git(["clone", "--quiet", members[memberName].origin, directory], work);
      change?.(directory);
      return polyrepo.refusalsOf(memberName, directory);
    };
    for (const name of ORDER) {
      const refusals = await checkout(name);
      check(`${name} as it is: nothing is refused`, refusals.length === 0, refusals.join("\n"));
    }
    const ahead = await checkout("a", (directory) => editJson(join(directory, "package.json"), (manifest) => (manifest.dependencies["@poly/b"] = "^0.5.0")));
    check("a asks for @poly/b ^0.5.0 while 0.4.0 is the newest published: refused", ahead.some((line) => /no published version meets/.test(line)), ahead.join("\n"));
    const behind = await checkout("a", (directory) => editJson(join(directory, "package.json"), (manifest) => (manifest.dependencies["yocto-queue"] = "^1.0.0")));
    check("a declares a new dependency and its lockfile is not brought up to date: refused", behind.length === 1 && /lockfile of a is behind/.test(behind[0]), behind.join("\n"));
    const circle = await checkout("c", (directory) => editJson(join(directory, "package.json"), (manifest) => (manifest.dependencies["@poly/a"] = "^2.0.0")));
    check("c starts to depend on @poly/a, which reads c: refused as a circle between members", circle.some((line) => /circle/.test(line)), circle.join("\n"));
    const twice = await checkout("b", (directory) => editJson(join(directory, "package.json"), (manifest) => (manifest.name = "@poly/c")));
    check("b takes the name of a package of another member: refused", twice.length === 1 && /also the name of a package of c/.test(twice[0]), twice.join("\n"));

    // The way that is not refused: the lockfile is brought up to date with npm itself.
    const proper = await checkout("a", (directory) => polyrepo.npm(["install", "--package-lock-only", "--ignore-scripts", "yocto-queue@1.2.1"], directory));
    check("a adds a dependency with npm, which also writes the lockfile: nothing is refused", proper.length === 0, proper.join("\n"));
  }

  // -------------------------------------------------------------------------------------
  // The last parts need two more members: one that uses pnpm, and an npm member that
  // depends on it. They come in when a part first asks for them, so that the parts above
  // see the four members they were written for.
  const THREE = ["c", "mem", "app"];
  let added = false;
  const addPnpmMembers = async () => {
    if (added) return;
    added = true;
    for (const name of ["mem", "app"]) {
      const created = polyrepo.createOrigin(name);
      if (created.refused) throw new Error(`the lockfile of ${name} could not be written:\n${created.refused}`);
      await polyrepo.buildAndPublish(name);
    }
  };

  if (wanted("pnpm")) {
    const version = polyrepo.pnpmVersion();
    part(`Pnpm: a member that uses pnpm, beside members that use npm (pnpm ${version})`);
    await addPnpmMembers();
    const mem = polyrepo.memberNamed("mem");
    const app = polyrepo.memberNamed("app");
    const folders = mem.packages.map((pkg) => pkg.dir);
    const said = (state) => `${state.output ?? ""}\n${(state.problems ?? []).join("\n")}`;
    check("pnpm wrote the lockfile of mem, and pgit reads it", mem.manager === "pnpm" && mem.lock.lockfileVersion === "9.0" && Object.keys(mem.lock.snapshots).length > 20, `${Object.keys(mem.lock.snapshots).length} entries`);
    check("the list in pnpm-workspace.yaml gives the packages of mem, a pattern among it; a folder it does not name is not a package", folders.join(" ") === ". core shared/bench shared/numeric shared/text", folders.join(" "));
    const publishedNames = polyrepo.published(mem).map((pkg) => pkg.name).sort().join(" ");
    check("the build service built mem alone, in a tree that pgit laid out as pnpm does, and published three packages; the private one is not published", publishedNames === "@poly/mem @poly/numeric @poly/text" && polyrepo.service.packages.has("@poly/mem") && !polyrepo.service.packages.has("@poly/bench"), publishedNames);
    const packed = readJson(join(registryDirectory, "@poly+mem", "1.0.0.json")).dependencies;
    check("where the source says workspace:, the published package says a version", packed["@poly/numeric"] === "1.0.0" && packed["@poly/text"] === "^0.1.0" && mem.packages.find((pkg) => pkg.name === "@poly/mem").manifest.dependencies["@poly/numeric"] === "workspace:*", JSON.stringify(packed));
    {
      // pnpm 10 lists the dependencies of a packed package in an order that changes from run to run.
      const manifest = readJson(join(registryDirectory, "@poly+mem", "1.0.0.json"));
      const turned = { ...manifest, dependencies: Object.fromEntries(Object.entries(manifest.dependencies).reverse()) };
      const digestWith = (value) => polyrepo.digestOfFiles(new Map([["package.json", Buffer.from(JSON.stringify(value))]]));
      check("the digest of a package does not depend on the order in which its manifest lists dependencies", JSON.stringify(turned) !== JSON.stringify(manifest) && digestWith(turned) === digestWith(manifest));
    }
    check("npm wrote the lockfile of app, which depends on a package of mem, from what was published", app.manager === "npm" && versionOf(app.lock, "@poly/mem") === "1.0.0" && versionOf(app.lock, "@poly/numeric") === "1.0.0");
    const kinds = THREE.map((name) => `${name}:${polyrepo.memberNamed(name).manager}`).join(" ");
    check("two package managers side by side: c and app use npm, mem uses pnpm", kinds === "c:npm mem:pnpm app:npm", kinds);

    // Alone: with the member's own package manager and nothing of pgit.
    const alone = join(work, "alone", "mem");
    polyrepo.git(["clone", "--quiet", mem.origin, alone], work);
    polyrepo.pnpm(["install", "--frozen-lockfile"], alone);
    polyrepo.pnpm(["run", "build"], alone);
    {
      const { packed: packages, problems } = polyrepo.packagesOf(mem, alone);
      const same = polyrepo.published(mem).every((pkg) => packages[pkg.name].digest === polyrepo.service.packages.get(pkg.name).digest);
      check("mem, cloned by itself, installs with pnpm install --frozen-lockfile, builds with its own script, and gives the packages the build service made", same && problems.length === 0, problems.join("\n"));
    }
    {
      const directory = join(work, "alone", "app");
      polyrepo.git(["clone", "--quiet", app.origin, directory], work);
      polyrepo.npm(["ci"], directory);
      polyrepo.npm(["run", "build"], directory);
      const { packed: packages, problems } = polyrepo.packagesOf(app, directory);
      check("app, cloned by itself, installs with npm ci, with the packages of mem taken from the registry, and gives the package the build service made", packages["@poly/app"].digest === polyrepo.service.packages.get("@poly/app").digest && problems.length === 0, problems.join("\n"));
    }

    // Install: the tree pgit makes for mem, beside the tree pnpm made for it alone.
    const first = await polyrepo.createWorkspace({ name: "pnpm-all-source", source: THREE, present: THREE });
    const mine = listPnpmTree(join(first.root, "mem"), folders);
    const theirs = listPnpmTree(alone, folders);
    const placed = [...mine].filter(([, entry]) => entry.id);
    const differentFiles = placed.filter(([key, entry]) => theirs.get(key)?.id !== entry.id || theirs.get(key)?.hash !== entry.hash).map(([key]) => key);
    check(`mem: the ${placed.length} third-party packages lie where pnpm puts them, with the same files`, placed.length >= 5 && differentFiles.length === 0, differentFiles.join("\n"));
    const links = [...mine].filter(([, entry]) => entry.link !== undefined);
    const within = links.filter(([, entry]) => !entry.link.startsWith("/"));
    const differentLinks = within.filter(([key, entry]) => theirs.get(key)?.link !== entry.link).map(([key, entry]) => `${key} -> ${entry.link} (pnpm: ${theirs.get(key)?.link})`);
    check(`mem: the ${within.length} links that stay inside it are the links pnpm makes: beside each package, in each own package, and hoisted`, within.length >= 15 && differentLinks.length === 0, differentLinks.join("\n"));
    const outward = links.filter(([, entry]) => entry.link.startsWith("/"));
    const nameAt = (key) => key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    const astray = outward.filter(([key, entry]) => entry.link !== realpathSync(polyrepo.placeOf(first, nameAt(key)))).map(([key, entry]) => `${key} -> ${entry.link}`);
    check(`mem: the ${outward.length} links that leave it lead to the one place of @poly/c, where pnpm holds a copy from the registry`, outward.length >= 2 && astray.length === 0 && outward.every(([key]) => nameAt(key) === "@poly/c"), [...astray, ...outward.map(([key]) => key)].join("\n"));

    // What pnpm holds in addition must be the internal package, and what only it needs.
    const internal = new Set(polyrepo.members.flatMap((member) => member.packages.map((pkg) => pkg.name)));
    const own = new Set(mem.packages.map((pkg) => pkg.name));
    const withOurs = planPnpmTree(mem.lock, { internal, own, importers: folders, development: true });
    const asPnpm = planPnpmTree(mem.lock, { internal: new Set(), own, importers: folders, development: true });
    const extraFolders = asPnpm.place.filter((key) => !withOurs.place.includes(key)).map((key) => `node_modules/.pnpm/${folderNameOf(key)}/`);
    const forExtra = (text) => extraFolders.some((folder) => text.startsWith(folder));
    const more = [...theirs].filter(([key, entry]) => entry.commands === undefined && (!mine.has(key) || mine.get(key).link !== entry.link));
    const unexplained = more.filter(([key, entry]) => !forExtra(key) && !forExtra(`${entry.link ?? ""}/`)).map(([key]) => key);
    check(`mem: what pnpm holds in addition (${extraFolders.length} packages, ${more.length} places) is the internal package and what only it needs`, extraFolders.length >= 1 && unexplained.length === 0, unexplained.join("\n"));
    const commandsAt = (tree, modules) => (tree.get(join(modules, ".bin"))?.commands ?? []).join(" ");
    const commandPlaces = [...folders.map((folder) => join(folder, "node_modules")), "node_modules/.pnpm/node_modules"];
    check("mem: each own package is offered the commands pnpm offers it, and the same commands are hoisted", commandPlaces.every((modules) => commandsAt(mine, modules) === commandsAt(theirs, modules)) && commandsAt(mine, "node_modules") === "esbuild tsc tsserver", commandPlaces.map((modules) => `${modules}: ${commandsAt(mine, modules)} / ${commandsAt(theirs, modules)}`).join("\n"));
    const ranFor = polyrepo.installed.scriptsRun.filter((entry) => entry.directory === join(first.root, "mem")).map((entry) => `${entry.key}:${entry.event}`).join(" ");
    const says = run(join(first.root, "mem", "node_modules", ".bin", "esbuild"), ["--version"]);
    check("mem allows esbuild to run its install script, as pnpm asks a member to: pgit ran it, and the command works", ranFor === "esbuild@0.25.0:postinstall" && says === "0.25.0", `${ranFor} / ${says}`);
    const compiler = "node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/package.json";
    const inTree = statSync(join(first.root, "mem", compiler));
    const stored = statSync(join(polyrepo.storePathOf(mem.lock.packages["typescript@6.0.3"]), "package.json"));
    check("the files of a package are kept once on the machine, whichever layout they are placed into", inTree.ino === stored.ino && inTree.nlink >= 2, `links ${inTree.nlink}`);
    check("pgit wrote none of pnpm's own notes into the tree, and the workspace root holds nothing", !existsSync(join(first.root, "mem", "node_modules", ".modules.yaml")) && !existsSync(join(first.root, "node_modules")) && !existsSync(join(first.root, "package.json")));

    // Mixes: every choice of the three held as source.
    let reference;
    for (let bits = 0; bits < 2 ** THREE.length; bits++) {
      const source = THREE.filter((_, index) => bits & (1 << index));
      const workspace = await polyrepo.createWorkspace({ name: `pnpm-mix-${source.join("-") || "none"}`, source, present: THREE });
      const problems = [];
      const mark = polyrepo.scriptsRun.length;
      const fetched = await polyrepo.bringUpToDate(workspace, { fetch: true });
      if ([...fetched.states.values()].some((state) => state.action !== "fetched")) problems.push(`not everything was fetched: ${actionsOf(fetched)}`);
      if (polyrepo.scriptsRun.length !== mark) problems.push(`build scripts ran in a new workspace: ${scriptsSince(mark)}`);
      for (const state of fetched.states.values()) {
        if (state.fingerprint !== polyrepo.service.byMember.get(state.member).fingerprint) problems.push(`${state.member} has another fingerprint than the build service gave it`);
      }
      const afterFetch = runApp(workspace);
      reference ??= afterFetch;
      if (JSON.stringify([afterFetch.output, afterFetch.seen]) !== JSON.stringify([reference.output, reference.seen])) problems.push(`the program gives another result: ${JSON.stringify(afterFetch)}`);
      for (const [short, file] of Object.entries(afterFetch.where)) {
        const expected = realpathSync(join(polyrepo.placeOf(workspace, `@poly/${short}`), ".dist", "index.js"));
        if (file !== expected) problems.push(`@poly/${short} was loaded from ${file}`);
      }
      if (!source.includes("mem")) {
        // As a package, mem is laid out like its checkout, with what its packages run with.
        const place = polyrepo.directoryOf(workspace, mem);
        const tree = listPnpmTree(place, polyrepo.published(mem).map((pkg) => pkg.dir));
        const ids = [...tree.values()].filter((entry) => entry.id).map((entry) => entry.id.slice(0, entry.id.lastIndexOf("@")));
        if (!ids.includes("nanoid") || !ids.includes("p-limit")) problems.push(`mem as a package lacks what it runs with: ${ids.join(" ")}`);
        if (ids.includes("typescript") || ids.includes("esbuild")) problems.push("mem as a package holds a tool it only builds with");
        if (existsSync(join(place, "shared", "bench")) || existsSync(join(place, "core", "src"))) problems.push("mem as a package holds what is not published");
      }
      rmSync(join(workspace.root, ".polygit", "stamps"), { recursive: true, force: true });
      const built = await polyrepo.bringUpToDate(workspace);
      if (scriptsSince(mark) !== [...source].sort().join(" ")) problems.push(`build scripts run: ${scriptsSince(mark)}; expected: ${[...source].sort().join(" ")}`);
      for (const state of built.states.values()) {
        if (state.action !== "built") problems.push(`${state.member}: ${state.action} ${said(state)}`);
        for (const [name, digest] of Object.entries(state.digests ?? {})) {
          if (digest !== polyrepo.service.packages.get(name).digest) problems.push(`${name} built here differs from the package the service made`);
        }
      }
      const afterBuild = runApp(workspace);
      if (JSON.stringify([afterBuild.output, afterBuild.seen]) !== JSON.stringify([reference.output, reference.seen])) problems.push("the program gives another result after building here");
      check(`source ${source.join(" ") || "none"}: everything is fetched and no script runs; built here, the packages are the service's; the program gives the same result`, problems.length === 0, problems.join("\n"));
    }
    console.log(`        the program printed: ${reference.output}`);
    console.log(`        and saw: ${Object.entries(reference.seen).map(([edge, id]) => `${edge} = ${id.slice(id.lastIndexOf("@") + 1)}`).join(", ")}`);

    // Need: which scripts run after which change.
    const workspace = await polyrepo.createWorkspace({ name: "pnpm-need", source: THREE, present: THREE });
    await polyrepo.bringUpToDate(workspace, { fetch: true });
    const step = async (label, expectedScripts, expectedActions, change) => {
      change?.();
      const mark = polyrepo.scriptsRun.length;
      const result = await polyrepo.bringUpToDate(workspace);
      check(label, scriptsSince(mark) === expectedScripts && actionsOf(result) === expectedActions, `scripts run: ${scriptsSince(mark) || "none"}\n${actionsOf(result)}`);
      return result;
    };
    await step("nothing changed: no script runs", "", "app:kept c:kept mem:kept");
    const numeric = join(workspace.root, "mem", "shared", "numeric", "src", "index.ts");
    const both = await step("one package of mem changes: mem is built as a whole by its own script, then app, which reads it", "app mem", "app:built c:kept mem:built", () => edit(numeric, (text) => text.replace("let total = 0;", "let total = 0; // counted from nothing")));
    check("mem was built before app", both.log.map((entry) => entry.member).join(" ") === "mem app", both.log.map((entry) => entry.member).join(" "));
    await step("a package of mem that is not published changes: the script of mem runs, its packages come out the same, and app is not built", "mem", "app:kept c:kept mem:built", () =>
      appendFileSync(join(workspace.root, "mem", "shared", "bench", "run.mjs"), "// more\n"),
    );
    await step("c changes: mem, which uses pnpm, is built after it, and then app", "app c mem", "app:built c:built mem:built", () =>
      edit(join(workspace.root, "c", "src", "index.ts"), (text) => text.replace("text.toUpperCase()", "text.toLocaleUpperCase()")),
    );
    const link = join(workspace.root, "mem", "core", "node_modules", "@poly", "c");
    check("pnpm ran those scripts and left the tree as pgit made it: the link to @poly/c still leads to its one place", realpathSync(link) === realpathSync(polyrepo.placeOf(workspace, "@poly/c")) && !existsSync(join(workspace.root, "mem", "node_modules", ".modules.yaml")), realpathSync(link));
    // The same script, run the way a developer runs it, is in the part `hand`.

    // Undeclared: pnpm's layout gives a package only what it declares.
    {
      const change = (directory) => edit(join(directory, "shared", "text", "src", "index.ts"), (text) => `import { nanoid } from "nanoid";\nexport const id = nanoid();\n${text}`);
      const strict = await polyrepo.createWorkspace({ name: "pnpm-undeclared", source: THREE, present: THREE });
      await polyrepo.bringUpToDate(strict, { fetch: true });
      change(join(strict.root, "mem"));
      const here = (await polyrepo.bringUpToDate(strict)).states.get("mem");
      check("@poly/text imports a package that only its neighbour @poly/mem declares: with pnpm's layout the build itself fails, in a workspace", here.action === "failed" && /nanoid/.test(here.output ?? ""), said(here));
      const there = await polyrepo.buildOnService("mem", { ...polyrepo.variantOf("mem", change), label: "pnpm-undeclared", keep: false });
      check("and on the build service, in the same way", there.failed && /nanoid/.test(there.output ?? ""), said(there));
    }

    // Settings of the member that pgit has to respect, or that act where pgit does not.
    {
      const variant = polyrepo.variantOf("mem", (directory) => edit(join(directory, "pnpm-workspace.yaml"), (text) => text.replace("esbuild: true", "esbuild: false")));
      const denied = await polyrepo.createWorkspace({ name: "pnpm-no-script", source: ["mem"], present: ["c", "mem"], clone: { mem: variant } });
      const ran = polyrepo.installed.scriptsRun.filter((entry) => entry.directory === join(denied.root, "mem")).length;
      const reference = join(work, "alone", "mem-no-script");
      polyrepo.git(["clone", "--quiet", variant.origin, reference], work);
      polyrepo.pnpm(["install", "--frozen-lockfile"], reference);
      const tool = "node_modules/.pnpm/esbuild@0.25.0/node_modules/esbuild";
      const here = listPnpmTree(join(denied.root, "mem"), folders).get(tool);
      const there = listPnpmTree(reference, folders).get(tool);
      const allowed = listPnpmTree(join(first.root, "mem"), folders).get(tool);
      check("mem says that esbuild may not run its install script: pgit does not run it, and the package is as pnpm leaves it", ran === 0 && here.hash === there.hash, `scripts run: ${ran}`);
      console.log(`        (where it is allowed, the script ${allowed.hash === here.hash ? "leaves the package as it was fetched" : "changes a file of the package"})`);
    }
    {
      const directory = join(polyrepo.temporary("cooldown"), "mem");
      polyrepo.git(["clone", "--quiet", mem.origin, directory], work);
      edit(join(directory, "pnpm-workspace.yaml"), (text) => text.replace(/minimumReleaseAgeExclude:\n\s+- "@poly\/\*"\n/, ""));
      rmSync(join(directory, "pnpm-lock.yaml"));
      let refused = "";
      try {
        polyrepo.pnpm(["install", "--lockfile-only", "--no-frozen-lockfile"], directory);
      } catch (error) {
        refused = String(error.message);
      }
      check("mem takes no version that is younger than seven days. Without its line that exempts our own packages, pnpm cannot write its lockfile: @poly/c was published a moment ago", /@poly\/c/.test(refused), refused || "pnpm wrote the lockfile");
      const reason = refused.split("\n").find((line) => /ERR_PNPM/.test(line)) ?? "";
      console.log(`        (pnpm said: ${short(reason.trim()).slice(0, 200)})`);
    }

    // Rules at a push.
    const checkout = (memberName, change) => {
      const directory = join(polyrepo.temporary("push"), memberName);
      polyrepo.git(["clone", "--quiet", polyrepo.memberNamed(memberName).origin, directory], work);
      change?.(directory);
      return polyrepo.refusalsOf(memberName, directory);
    };
    for (const name of ["mem", "app"]) {
      const refusals = await checkout(name);
      check(`${name} as it is: nothing is refused at a push`, refusals.length === 0, refusals.join("\n"));
    }
    const declare = (directory) => editJson(join(directory, "shared", "text", "package.json"), (manifest) => (manifest.dependencies.nanoid = "5.0.8"));
    const behind = await checkout("mem", declare);
    check("a package of mem declares a new dependency and pnpm's lockfile is not brought up to date: refused", behind.length === 1 && /lockfile of mem is behind/.test(behind[0]), behind.join("\n"));
    const proper = await checkout("mem", (directory) => {
      declare(directory);
      polyrepo.pnpm(["install", "--lockfile-only", "--no-frozen-lockfile"], directory);
    });
    check("the lockfile is brought up to date with pnpm itself: nothing is refused", proper.length === 0, proper.join("\n"));

    console.log(`        (digests of the packages of mem, to compare between versions of pnpm: ${polyrepo.published(mem).map((pkg) => `${pkg.name} ${polyrepo.service.packages.get(pkg.name).digest.slice(0, 12)}`).join(", ")})`);
  }

  // -------------------------------------------------------------------------------------
  if (wanted("browser")) {
    part("Browser: an import map made from what is installed, tried in a real browser");
    await addPnpmMembers();
    const placesIn = (workspace, names) =>
      Object.fromEntries(
        polyrepo.members
          .filter((member) => names.includes(member.name))
          .flatMap((member) => polyrepo.published(member))
          .map((pkg) => [pkg.name, polyrepo.placeOf(workspace, pkg.name)]),
      );
    const tries = [
      { entry: "@poly/a", layout: "npm's layout", present: ORDER, node: runProgram, sources: [[], ORDER, ["a", "c"], ["b", "kit"]] },
      { entry: "@poly/app", layout: "npm's and pnpm's layouts", present: THREE, node: runApp, sources: [[], THREE, ["mem"], ["c", "app"]] },
    ];
    let skipped;
    let example;
    for (const { entry, layout, present, node, sources } of tries) {
      for (const source of sources) {
        const workspace = await polyrepo.createWorkspace({ name: `browser-${present.length}-${source.join("-") || "none"}`, source, present });
        await polyrepo.bringUpToDate(workspace, { fetch: true });
        const realRoot = realpathSync(workspace.root);
        const map = generateImportMap(workspace.root, placesIn(workspace, present));
        if (entry === "@poly/app" && source.length === 1) example = map;
        const walked = walkImports(workspace.root, map, entry);
        const problems = [...walked.problems];
        const expected = node(workspace);
        const page = await reportFromBrowser(workspace.root, map, entry, polyrepo.temporary("browser-profile"));
        if (page.skipped) skipped = page.skipped;
        else if (page.error) problems.push(`the page failed: ${page.error}`);
        else {
          const fileOf = (url) => join(realRoot, decodeURIComponent(new URL(url).pathname));
          const seen = Object.fromEntries(Object.entries(page.resolved).map(([edge, url]) => [edge, packageOfFile(fileOf(url)).id]));
          for (const edge of Object.keys(expected.seen).filter((key) => !(key in page.resolved))) {
            // What p-limit itself gets: asked of the map, from where the browser found p-limit.
            const parent = edge.slice(0, edge.lastIndexOf(" > "));
            const target = resolveThroughImportMap(map, "yocto-queue", new URL(page.resolved[parent]).pathname);
            seen[edge] = target ? packageOfFile(join(realRoot, target)).id : "not in the map";
          }
          const where = Object.fromEntries(Object.entries(page.where).map(([name, url]) => [name, fileOf(url)]));
          const output = page.output.replace(/\d+$/, "N");
          if (output !== expected.output) problems.push(`the page printed ${output}; Node printed ${expected.output}`);
          if (JSON.stringify(seen) !== JSON.stringify(expected.seen)) problems.push(`the page saw ${JSON.stringify(seen)}\nNode saw ${JSON.stringify(expected.seen)}`);
          if (JSON.stringify(where) !== JSON.stringify(expected.where)) problems.push(`the page loaded ${JSON.stringify(where)}\nNode loaded ${JSON.stringify(expected.where)}`);
          const files = page.requested.filter((line) => !line.endsWith("/favicon.ico") && !line.endsWith("/browser-test.html"));
          const missing = files.filter((line) => line.startsWith("404"));
          if (missing.length) problems.push(`not found: ${missing.join(", ")}`);
          const twice = files.filter((line, index) => files.indexOf(line) !== index);
          if (twice.length) problems.push(`asked for twice: ${twice.join(", ")}`);
          const unforeseen = files.map((line) => line.slice(4)).filter((url) => !walked.modules.includes(url));
          if (unforeseen.length) problems.push(`the page loaded what the map did not lead to: ${unforeseen.join(", ")}`);
        }
        check(
          `${entry} in ${layout}, source ${source.join(" ") || "none"}: every import leads, through ${Object.keys(map.scopes).length} scopes, to the package Node finds; no address goes through a link; in the browser the program gives what it gives in Node`,
          problems.length === 0,
          problems.join("\n"),
        );
      }
    }
    if (skipped) console.log(`        (no browser was run: ${skipped}; the checks above are those made without one)`);
    else {
      console.log("        (each mix was loaded in a headless Chrome, from static files and the map alone)");
      const pnpmScope = Object.keys(example.scopes).find((scope) => scope.includes("/.pnpm/p-limit@"));
      console.log(`        (a scope in pnpm's layout: ${pnpmScope} ${JSON.stringify(example.scopes[pnpmScope])})`);
    }
  }

  // -------------------------------------------------------------------------------------
  if (wanted("editor")) {
    part("Editor: what TypeScript's language server shows, with nothing made for it");
    await addPnpmMembers();
    const ALL = [...ORDER, "mem", "app"];
    // One language server for the whole workspace, as an editor has: the one of a.
    const editorFor = (workspace) => startEditor(join(workspace.root, "a", "node_modules", ".bin", "tsc"), ["--lsp", "--stdio"], workspace.root);
    const within = (workspace, file) => (file ? relative(realpathSync(workspace.root), file) : "nowhere");
    const sourceOf = (workspace, path) => join(workspace.root, path);
    const OPENED = ["a/src/index.ts", "b/src/index.ts", "c/src/index.ts", "kit/e/src/index.ts", "mem/core/src/index.ts", "mem/shared/text/src/index.ts", "app/src/index.ts"];
    const errorsOf = async (workspace, paths) => {
      const editor = await editorFor(workspace);
      const found = {};
      for (const path of paths) {
        editor.open(sourceOf(workspace, path));
        found[path] = await editor.errorsIn(sourceOf(workspace, path));
      }
      await editor.close();
      return found;
    };
    const listed = (found) => Object.entries(found).filter(([, errors]) => errors.length).map(([path, errors]) => `${path}: ${errors.join("; ")}`).join("\n");

    // A workspace with every member as source, before and after its builds are fetched.
    const all = await polyrepo.createWorkspace({ name: "editor-all", source: ALL });
    const before = await errorsOf(all, ["a/src/index.ts", "app/src/index.ts"]);
    check("with nothing fetched or built, the editor cannot see another member's package: it reads built declarations, and none are there", before["a/src/index.ts"].some((error) => error.startsWith("TS2307")) && before["app/src/index.ts"].some((error) => error.startsWith("TS2307")), listed(before) || "no errors");
    const mark = polyrepo.scriptsRun.length;
    await polyrepo.bringUpToDate(all, { fetch: true });
    const after = await errorsOf(all, OPENED);
    check(`once the builds are fetched, with no script run, none of ${OPENED.length} files in six members shows an error, across three compilers and two package managers`, listed(after) === "" && polyrepo.scriptsRun.length === mark, listed(after));
    const untouched = ALL.filter((name) => polyrepo.git(["status", "--porcelain"], join(all.root, name)) !== "");
    check("pgit made nothing for the editor: no tsconfig.json in the workspace root, and no file in a member that git does not ignore", untouched.length === 0 && !existsSync(join(all.root, "tsconfig.json")), untouched.join(" "));
    {
      const editor = await editorFor(all);
      editor.open(sourceOf(all, "a/src/index.ts"));
      editor.open(sourceOf(all, "app/src/index.ts"));
      const intoB = within(all, await editor.definitionOf(sourceOf(all, "a/src/index.ts"), "b.greet", 2));
      const intoMem = within(all, await editor.definitionOf(sourceOf(all, "app/src/index.ts"), 'remember("hello', 0));
      await editor.close();
      check("go to definition into @poly/mem leads to its source, because the build of mem writes declaration maps", intoMem === "mem/core/src/index.ts", intoMem);
      check("into @poly/b it leads to the built declarations, because the build of b writes none: that is the member's choice", intoB === "b/.dist/index.d.ts", intoB);
    }

    // A workspace where some members are packages.
    const mixed = await polyrepo.createWorkspace({ name: "editor-mixed", source: ["a", "c", "app"] });
    await polyrepo.bringUpToDate(mixed, { fetch: true });
    const mixedErrors = await errorsOf(mixed, ["a/src/index.ts", "c/src/index.ts", "app/src/index.ts"]);
    check("with b, kit and mem held as packages, the files of a, c and app show no error either", listed(mixedErrors) === "", listed(mixedErrors));
    {
      const editor = await editorFor(mixed);
      editor.open(sourceOf(mixed, "app/src/index.ts"));
      const intoMem = within(mixed, await editor.definitionOf(sourceOf(mixed, "app/src/index.ts"), 'remember("hello', 0));
      await editor.close();
      const packed = execFileSync("tar", ["-tzf", polyrepo.service.packages.get("@poly/mem").tarball], { encoding: "utf8" });
      check("go to definition into @poly/mem now leads to the declarations in its package: the package holds no declaration map and no source", intoMem === ".polygit/packages/mem/core/.dist/index.d.ts" && !/\.map|src\//.test(packed), `${intoMem}\n${packed}`);
    }

    // A change in c, which a reads through the declarations of b.
    const a = sourceOf(mixed, "a/src/index.ts");
    const c = sourceOf(mixed, "c/src/index.ts");
    const changed = readFileSync(c, "utf8").replace("readonly text: string;", "readonly words: string;").replace("return { text:", "return { words:");
    const noticed = (errors) => errors.some((error) => error.startsWith("TS2339"));
    {
      const editor = await editorFor(mixed);
      editor.open(a);
      editor.open(c);
      editor.edit(c, changed); // typed, not saved
      const whileTyping = noticed(await editor.errorsIn(a));
      await editor.close();
      writeFileSync(c, changed); // saved, not built
      const whenSaved = noticed((await errorsOf(mixed, ["a/src/index.ts"]))["a/src/index.ts"]);
      check("c renames a field that a reads: a shows nothing while it is typed, and nothing when it is saved", !whileTyping && !whenSaved, `while typed: ${whileTyping}, when saved: ${whenSaved}`);
      const result = await polyrepo.bringUpToDate(mixed);
      const whenBuilt = await errorsOf(mixed, ["a/src/index.ts"]);
      check("once c is built, the editor shows the mistake in a", result.states.get("c").action === "built" && noticed(whenBuilt["a/src/index.ts"]), `${actionsOf(result)}\n${listed(whenBuilt)}`);
    }
  }

  // -------------------------------------------------------------------------------------
  // This part goes last: its pushes move the polyrepo on.
  if (wanted("hand")) {
    const version = polyrepo.pnpmVersion();
    part(`By hand: a developer runs a member's own package manager in a workspace (pnpm ${version})`);
    await addPnpmMembers();
    const workspace = await polyrepo.createWorkspace({ name: "hand", source: ["mem", "app"], present: ["c", "mem", "app"] });
    await polyrepo.bringUpToDate(workspace, { fetch: true });
    const leads = (link, name) => existsSync(link) && realpathSync(link) === realpathSync(polyrepo.placeOf(workspace, name));
    const changedIn = (directory) => polyrepo.git(["status", "--porcelain"], directory).split("\n").filter(Boolean).map((line) => line.trim().split(/\s+/).pop()).sort().join(" ");
    const treesOf = (result) => [...result.trees].map(([member, why]) => `${member}: ${why}`).sort().join("; ") || "no tree was made again";
    const actionOf = (result, member) => result.states.get(member).action;

    // A member that uses pnpm.
    const memDirectory = join(workspace.root, "mem");
    const lockOfMem = () => readFileSync(join(memDirectory, "pnpm-lock.yaml"), "utf8");
    const toC = join(memDirectory, "core", "node_modules", "@poly", "c");
    check("at the start the tree of mem is the one pgit made: its link to @poly/c leads to the one place of @poly/c", polyrepo.treeProblemOf(workspace, "mem") === undefined && leads(toC, "@poly/c"), polyrepo.treeProblemOf(workspace, "mem"));

    polyrepo.pnpm(["add", "ms@2.1.3"], join(memDirectory, "shared", "text"));
    const toMs = join(memDirectory, "shared", "text", "node_modules", "ms");
    const asPnpmLinked = readlinkSync(toMs);
    const lockAsPnpmWrote = lockOfMem();
    const copied = !leads(toC, "@poly/c");
    check(
      `a developer adds a third-party package to a package of mem with pnpm add. pnpm changes that package.json and the lockfile. pnpm ${version.split(".")[0]} ${copied ? "also puts a copy of @poly/c from the registry where pgit's link was" : "leaves pgit's link to @poly/c where it was"}`,
      changedIn(memDirectory) === "pnpm-lock.yaml shared/text/package.json" && (!copied || realpathSync(toC).startsWith(join(realpathSync(memDirectory), "node_modules", ".pnpm"))),
      `${changedIn(memDirectory)}\n${realpathSync(toC)}`,
    );
    const afterAdd = await polyrepo.bringUpToDate(workspace);
    check(
      "the next time pgit brings the workspace up to date it makes the tree of mem again, from the lockfile as pnpm wrote it, and builds mem: the link is back, and the new package is linked as pnpm linked it",
      /mem: its lockfile has changed/.test(treesOf(afterAdd)) && actionOf(afterAdd, "mem") === "built" && leads(toC, "@poly/c") && readlinkSync(toMs) === asPnpmLinked,
      `${treesOf(afterAdd)}\n${actionsOf(afterAdd)}\n${readlinkSync(toMs)} (pnpm: ${asPnpmLinked})`,
    );
    check("pgit wrote nothing into mem: the lockfile is the one pnpm wrote, and git sees the same two files changed", lockOfMem() === lockAsPnpmWrote && changedIn(memDirectory) === "pnpm-lock.yaml shared/text/package.json", changedIn(memDirectory));

    polyrepo.pnpm(["install", "--frozen-lockfile"], memDirectory);
    const copyIsBack = !leads(toC, "@poly/c");
    const afterInstall = await polyrepo.bringUpToDate(workspace);
    check(
      "pnpm install by hand, with nothing changed, puts the copy back. No input of mem changed, so only pgit's check of its own links can notice. It does: the tree is made again, and nothing is built",
      copyIsBack && /mem: .* no longer leads to /.test(treesOf(afterInstall)) && actionOf(afterInstall, "mem") === "kept" && leads(toC, "@poly/c"),
      `copy back: ${copyIsBack}\n${treesOf(afterInstall)}\n${actionsOf(afterInstall)}`,
    );

    polyrepo.pnpm(["run", "build"], memDirectory);
    const afterScript = await polyrepo.bringUpToDate(workspace);
    check(
      "pnpm run build by hand, without what pgit sets for a script, leaves the tree alone: mem says in its own pnpm-workspace.yaml that pnpm is not to install before a script. pgit has nothing to do, and nothing to say about mem",
      leads(toC, "@poly/c") && afterScript.trees.size === 0 && actionOf(afterScript, "mem") === "kept" && polyrepo.scriptProblemOf(workspace, "mem") === undefined,
      `${treesOf(afterScript)}\n${actionsOf(afterScript)}\n${polyrepo.scriptProblemOf(workspace, "mem")}`,
    );

    // The same where the member says `warn`.
    const settingsOfMem = join(memDirectory, "pnpm-workspace.yaml");
    const asCommitted = readFileSync(settingsOfMem, "utf8");
    writeFileSync(settingsOfMem, asCommitted.replace("verifyDepsBeforeRun: false", "verifyDepsBeforeRun: warn"));
    polyrepo.pnpm(["run", "build"], memDirectory);
    check(
      "where mem says warn in place of false, pnpm run build by hand leaves the tree alone too, and pgit has nothing to say about mem",
      asCommitted.includes("verifyDepsBeforeRun: false") && leads(toC, "@poly/c") && polyrepo.treeProblemOf(workspace, "mem") === undefined && polyrepo.scriptProblemOf(workspace, "mem") === undefined,
      `${polyrepo.treeProblemOf(workspace, "mem")}\n${polyrepo.scriptProblemOf(workspace, "mem")}`,
    );

    // A member that does not say it.
    writeFileSync(settingsOfMem, asCommitted.replace(/^verifyDepsBeforeRun:.*\n/m, ""));
    const said = polyrepo.scriptProblemOf(workspace, "mem");
    polyrepo.pnpm(["run", "build"], memDirectory);
    const installedAgain = !leads(toC, "@poly/c");
    writeFileSync(settingsOfMem, asCommitted);
    const afterPlain = await polyrepo.bringUpToDate(workspace);
    check(
      `where mem does not say it, pgit names mem. pnpm run build by hand: pnpm ${version.split(".")[0]} ${installedAgain ? "installs the tree again first, with a copy of @poly/c, and pgit makes the tree again afterwards" : "leaves the tree alone all the same, and pgit has nothing to do"}`,
      /does not say verifyDepsBeforeRun: false/.test(said ?? "") && leads(toC, "@poly/c") && (installedAgain ? /mem: .* no longer leads to /.test(treesOf(afterPlain)) : afterPlain.trees.size === 0) && actionOf(afterPlain, "mem") === "kept",
      `${said}\n${treesOf(afterPlain)}\n${actionsOf(afterPlain)}`,
    );

    // A member that uses npm.
    const appDirectory = join(workspace.root, "app");
    const toMem = join(appDirectory, "node_modules", "@poly", "mem");
    check("at the start the tree of app is the one pgit made: its link to @poly/mem leads to the checkout of mem", polyrepo.treeProblemOf(workspace, "app") === undefined && leads(toMem, "@poly/mem"), polyrepo.treeProblemOf(workspace, "app"));
    polyrepo.npm(["install", "ms@2.1.3"], appDirectory);
    const lockAsNpmWrote = readFileSync(join(appDirectory, "package-lock.json"), "utf8");
    check(
      "a developer adds a third-party package to app with npm install. npm changes the package.json and the lockfile, and puts a copy of @poly/mem from the registry where the link was",
      changedIn(appDirectory) === "package-lock.json package.json" && !leads(toMem, "@poly/mem") && !lstatSync(toMem).isSymbolicLink(),
      `${changedIn(appDirectory)}\n${realpathSync(toMem)}`,
    );
    const afterNpm = await polyrepo.bringUpToDate(workspace);
    check(
      "pgit makes the tree of app again from the lockfile as npm wrote it, and builds app: the link is back, and the new package lies where npm put it",
      /app: its lockfile has changed/.test(treesOf(afterNpm)) && actionOf(afterNpm, "app") === "built" && leads(toMem, "@poly/mem") && readJson(join(appDirectory, "node_modules", "ms", "package.json")).version === "2.1.3" && readFileSync(join(appDirectory, "package-lock.json"), "utf8") === lockAsNpmWrote,
      `${treesOf(afterNpm)}\n${actionsOf(afterNpm)}`,
    );
    polyrepo.npm(["ci"], appDirectory);
    const copyOfMem = !leads(toMem, "@poly/mem");
    const afterCi = await polyrepo.bringUpToDate(workspace);
    check(
      "npm ci by hand, with nothing changed, puts the copy back, and pgit notices by its link: the tree is made again, and nothing is built",
      copyOfMem && /app: .* no longer leads to /.test(treesOf(afterCi)) && actionOf(afterCi, "app") === "kept" && leads(toMem, "@poly/mem"),
      `copy back: ${copyOfMem}\n${treesOf(afterCi)}\n${actionsOf(afterCi)}`,
    );

    polyrepo.npm(["run", "build"], appDirectory);
    check("npm run build by hand leaves the tree alone: npm does not look at the tree before it runs a script", leads(toMem, "@poly/mem") && polyrepo.treeProblemOf(workspace, "app") === undefined, polyrepo.treeProblemOf(workspace, "app"));

    const ofMem = await polyrepo.testIn(workspace, "mem");
    const ofApp = await polyrepo.testIn(workspace, "app");
    check("after all of it, the tests of mem and of app pass, each run by its own script in the tree pgit made", ofMem.ok && ofApp.ok, `${ofMem.output}\n${ofApp.output}`);
    const quiet = await polyrepo.bringUpToDate(workspace);
    check("and with nothing done by hand, no tree is made again and nothing is built", quiet.trees.size === 0 && actionsOf(quiet) === "app:kept mem:kept", `${treesOf(quiet)}\n${actionsOf(quiet)}`);
  }

  if (wanted("ci")) {
    part("Tests and CI: each member's own test script, run for the members whose inputs changed");
    await addPnpmMembers();
    const ALL = [...ORDER, "mem", "app"];
    const sorted = (names) => [...names].sort().join(" ");
    const summary = (result) =>
      `built: ${result.built.join(" ") || "none"}; tested: ${result.tested.join(" ") || "none"}; failed: ${result.failed.map((failure) => `${failure.member} (${failure.step})`).join(" ") || "none"}`;

    // In a workspace: the member's own script, the way its package manager runs it.
    const workspace = await polyrepo.createWorkspace({ name: "tests", source: ["kit", "mem"] });
    await polyrepo.bringUpToDate(workspace, { fetch: true });
    const ofKit = await polyrepo.testIn(workspace, "kit");
    const ofMem = await polyrepo.testIn(workspace, "mem");
    check("in a workspace a member is tested by its own test script: kit through npm's workspaces, mem through pnpm -r", ofKit.ok && /d: ok/.test(ofKit.output) && /e: ok/.test(ofKit.output) && ofMem.ok && /numeric: ok/.test(ofMem.output) && /mem: ok/.test(ofMem.output), `${ofKit.output}\n${ofMem.output}`);
    const link = join(workspace.root, "mem", "core", "node_modules", "@poly", "c");
    check("pnpm ran the tests of mem, pnpm inside pnpm, and left the tree as pgit made it", realpathSync(link) === realpathSync(polyrepo.placeOf(workspace, "@poly/c")) && !existsSync(join(workspace.root, "mem", "node_modules", ".modules.yaml")), realpathSync(link));

    // CI: an ordinary requester of builds, which also runs the tests.
    const first = await polyrepo.ci();
    check("CI on the polycommit as it is: everything is built already, so no build runs; each of the six members is tested once, alone, against the packages of the others", first.built.length === 0 && sorted(first.tested) === sorted(ALL) && first.passed, summary(first));
    const again = await polyrepo.ci();
    check("CI again on the same polycommit: nothing is built and nothing is tested", again.built.length + again.tested.length === 0 && again.passed, summary(again));

    polyrepo.push("c", polyrepo.variantOf("c", (directory) => appendFileSync(join(directory, "test.mjs"), "\n// one more line\n")));
    const onlyTest = await polyrepo.ci();
    check("a push changes a test of c: c is built and tested, its package comes out the same, and no other member is built or tested", sorted(onlyTest.built) === "c" && sorted(onlyTest.tested) === "c" && onlyTest.passed, summary(onlyTest));

    polyrepo.push("kit", polyrepo.variantOf("kit", (directory) => edit(join(directory, "d", "src", "index.ts"), (text) => text.replace("let total = 0;", "let total = 0; // counted from nothing"))));
    const inKit = await polyrepo.ci();
    check("a push changes one package of kit: kit, and a, which reads it, are built and tested in that order; b reads another package of kit, which came out the same, and is left alone", inKit.built.join(" ") === "kit a" && inKit.tested.join(" ") === "kit a" && inKit.passed, summary(inKit));

    const good = { origin: polyrepo.memberNamed("c").origin, commit: polyrepo.memberNamed("c").commit };
    polyrepo.push("c", polyrepo.variantOf("c", (directory) => edit(join(directory, "src", "index.ts"), (text) => text.replace("text.toUpperCase()}!`", "text.toUpperCase()}!!`"))));
    const broken = await polyrepo.ci();
    const failures = broken.failed.map((failure) => `${failure.member}:${failure.step}`).join(" ");
    check("a push changes how c shouts, and c passes its own tests. CI builds every member that reads c and runs its tests", sorted(broken.built) === "a app b c mem" && sorted(broken.tested) === "a app b c mem", summary(broken));
    check("the test of mem fails: a member that the author of the push did not touch, and may not hold as source", failures === "mem:test" && /HELLO WORLD!!/.test(broken.failed[0]?.output ?? ""), `${failures}\n${broken.failed[0]?.output ?? ""}`);
    check("so the polycommit is not tested, and the cold tip would stay where it was", !broken.passed);

    polyrepo.push("c", good);
    const takenBack = await polyrepo.ci();
    check("the push is taken back: every member is at inputs that CI has built and tested before, so nothing is built, nothing is tested, and the polycommit passes", takenBack.built.length + takenBack.tested.length === 0 && takenBack.passed, summary(takenBack));
    console.log(`        (test scripts run in this part: ${polyrepo.testsRun.length})`);
  }

  // -------------------------------------------------------------------------------------
  // This part pushes to mem and publishes it several times, so it comes after the parts
  // that take mem as it first was.
  if (wanted("lockstep")) {
    const version = polyrepo.pnpmVersion();
    part(`Lockstep: packages of one member that name each other with workspace:* share one number (pnpm ${version})`);
    await addPnpmMembers();
    const GROUP = ["@poly/mem", "@poly/numeric"];
    const OF_MEM = [...GROUP, "@poly/text"];
    const memNow = () => polyrepo.memberNamed("mem");
    const sourceOf = (name, member = memNow()) => member.packages.find((pkg) => pkg.name === name).manifest;
    const entryOf = (name) => polyrepo.service.packages.get(name);
    const stable = (name, number) => polyrepo.service.stable.get(name).get(number);
    const folderOf = (name) => join(registryDirectory, name.replace("/", "+"));
    const inRegistry = (name) => readdirSync(folderOf(name)).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5)).sort().join(" ");
    const publishedManifest = (name, number) => readJson(join(folderOf(name), `${number}.json`));
    const listed = (entries) => entries.map((entry) => `${entry.name} ${entry.version}`).sort().join(", ") || "nothing";
    const said = (result) => `published: ${listed(result.published)}\nkept: ${listed(result.kept)}\nrefused: ${result.refused.join("; ") || "nothing"}`;
    const cloneOfMem = () => {
      const directory = join(polyrepo.temporary("push"), "mem");
      polyrepo.git(["clone", "--quiet", memNow().origin, directory], work);
      return directory;
    };
    /** A push to mem, a build of it on the service, and then `pgit publish` for it. */
    const pushAndPublish = async (change, label) => {
      polyrepo.push("mem", polyrepo.variantOf("mem", change));
      const record = await polyrepo.buildOnService("mem", { label });
      if (record.failed) throw new Error(`mem does not build:\n${record.output}\n${(record.problems ?? []).join("\n")}`);
      return polyrepo.publishMember("mem");
    };

    // Which packages are a group.
    const groups = polyrepo.groupsOf(memNow());
    check("mem holds one lockstep group, of two packages: @poly/mem names @poly/numeric with workspace:*", groups.length === 1 && groups[0].join(" ") === GROUP.join(" ") && sourceOf("@poly/mem").dependencies["@poly/numeric"] === "workspace:*", JSON.stringify(groups));
    check(
      "@poly/text is in no group and keeps a number of its own: @poly/mem names it with workspace:^, and it names @poly/numeric with workspace:^",
      sourceOf("@poly/mem").dependencies["@poly/text"] === "workspace:^" && sourceOf("@poly/text").dependencies["@poly/numeric"] === "workspace:^" && !groups.flat().includes("@poly/text") && sourceOf("@poly/text").version === "0.1.0",
    );
    check(
      "@poly/bench names @poly/numeric with workspace:* and is not published: it is in no group, and declares another version",
      sourceOf("@poly/bench").dependencies["@poly/numeric"] === "workspace:*" && sourceOf("@poly/bench").private === true && !groups.flat().includes("@poly/bench") && sourceOf("@poly/bench").version !== sourceOf("@poly/numeric").version,
    );
    const asItIs = await polyrepo.refusalsOf("mem", cloneOfMem());
    check("the two packages of the group declare one version, 1.0.0: nothing is refused at a push", GROUP.every((name) => sourceOf(name).version === "1.0.0") && asItIs.length === 0, asItIs.join("\n"));

    // What is refused at a push.
    {
      const directory = cloneOfMem();
      editJson(join(directory, "shared", "numeric", "package.json"), (manifest) => (manifest.version = "0.2.0"));
      const refusals = await polyrepo.refusalsOf("mem", directory);
      check("@poly/numeric declares 0.2.0 while @poly/mem declares 1.0.0: the push is refused, and names both", refusals.length === 1 && /one lockstep group/.test(refusals[0]) && /@poly\/mem 1\.0\.0, @poly\/numeric 0\.2\.0/.test(refusals[0]), refusals.join("\n"));
    }
    {
      const directory = cloneOfMem();
      editJson(join(directory, "shared", "text", "package.json"), (manifest) => (manifest.dependencies["@poly/numeric"] = "workspace:*"));
      polyrepo.pnpm(["install", "--lockfile-only", "--no-frozen-lockfile"], directory);
      const joined = polyrepo.groupsOf(polyrepo.readMember("mem", directory));
      const refusals = await polyrepo.refusalsOf("mem", directory);
      check(
        "@poly/text starts to name @poly/numeric with workspace:*. It is in the group now, together with @poly/mem, which it does not name. The three declare two versions: refused",
        joined.length === 1 && joined[0].join(" ") === OF_MEM.join(" ") && refusals.length === 1 && /@poly\/text 0\.1\.0/.test(refusals[0]),
        `${JSON.stringify(joined)}\n${refusals.join("\n")}`,
      );
      let noLine = "";
      try {
        polyrepo.raiseVersion("mem", directory, "@poly/text", "minor");
      } catch (error) {
        noLine = String(error.message);
      }
      check("asked to raise that group by minor, pgit version does nothing: the group has no one number to raise from", /no one number to raise from/.test(noLine) && polyrepo.git(["diff", "--name-only"], directory).split("\n").every((file) => !file.endsWith("core/package.json")), noLine);
      const raised = polyrepo.raiseVersion("mem", directory, "@poly/text", "1.0.0");
      const after = await polyrepo.refusalsOf("mem", directory);
      const declared = OF_MEM.map((name) => sourceOf(name, polyrepo.readMember("mem", directory)).version).join(" ");
      check("given @poly/text and the exact number 1.0.0, pgit version writes that number into every package of the group, and nothing is refused", raised.names.join(" ") === OF_MEM.join(" ") && declared === "1.0.0 1.0.0 1.0.0" && after.length === 0, `${declared}\n${after.join("\n")}`);
    }

    // The first publish, made when mem came in.
    check(
      "the first publish gave the group the number it declares. @poly/mem 1.0.0 names @poly/numeric 1.0.0, as pnpm packed it, and pgit changed no byte of either package",
      GROUP.every((name) => inRegistry(name) === "1.0.0" && entryOf(name).version === "1.0.0" && readFileSync(entryOf(name).tarball).equals(readFileSync(entryOf(name).packed))) && publishedManifest("@poly/mem", "1.0.0").dependencies["@poly/numeric"] === "1.0.0",
      OF_MEM.map((name) => `${name}: ${inRegistry(name)}`).join("\n"),
    );

    // A change in one package of the group.
    const one = await pushAndPublish((directory) => edit(join(directory, "shared", "numeric", "src", "index.ts"), (text) => text.replace("let total = 0;", "let total = 0; // counted from nothing")), "lockstep-1");
    check(
      "a push changes @poly/numeric and nothing else. No number names the content of the group now, and 1.0.0 is taken: both packages are published at 1.0.1. @poly/text is not in the group and is not published",
      listed(one.published) === "@poly/mem 1.0.1, @poly/numeric 1.0.1" && listed(one.kept) === "@poly/text 0.1.0" && GROUP.every((name) => inRegistry(name) === "1.0.0 1.0.1") && inRegistry("@poly/text") === "0.1.0",
      said(one),
    );
    check(
      "@poly/mem has the content it had at 1.0.0, and a new number all the same. Its file is another one, with another checksum",
      stable("@poly/mem", "1.0.0").digest === stable("@poly/mem", "1.0.1").digest && stable("@poly/numeric", "1.0.0").digest !== stable("@poly/numeric", "1.0.1").digest && !readFileSync(stable("@poly/mem", "1.0.0").tarball).equals(readFileSync(stable("@poly/mem", "1.0.1").tarball)),
    );
    const packedMem = polyrepo.manifestIn(entryOf("@poly/mem").packed);
    const stampedMem = publishedManifest("@poly/mem", "1.0.1");
    check(
      "pnpm packed @poly/mem as 1.0.0, naming @poly/numeric 1.0.0: the number the source declares, which is behind now. The published package is 1.0.1 and names @poly/numeric 1.0.1, because pgit wrote the number in. The range for @poly/text is as pnpm wrote it",
      packedMem.version === "1.0.0" && packedMem.dependencies["@poly/numeric"] === "1.0.0" && stampedMem.version === "1.0.1" && stampedMem.dependencies["@poly/numeric"] === "1.0.1" && packedMem.dependencies["@poly/text"] === "^0.1.0" && stampedMem.dependencies["@poly/text"] === "^0.1.0",
      `packed: ${JSON.stringify(packedMem.dependencies)}\npublished: ${JSON.stringify(stampedMem.dependencies)}`,
    );
    {
      const changed = GROUP.flatMap((name) => {
        const before = polyrepo.filesOf(entryOf(name).packed);
        const after = polyrepo.filesOf(entryOf(name).tarball);
        return [...new Set([...before.keys(), ...after.keys()])].filter((file) => !before.has(file) || !after.has(file) || !before.get(file).equals(after.get(file))).map((file) => `${name}: ${file}`);
      });
      const expected = { ...packedMem, version: "1.0.1", dependencies: { ...packedMem.dependencies, "@poly/numeric": "1.0.1" } };
      check(
        "in both packages every file but package.json is byte for byte what pnpm packed, and in package.json nothing but those numbers differs",
        changed.join(", ") === "@poly/mem: package.json, @poly/numeric: package.json" && JSON.stringify(expected) === JSON.stringify(polyrepo.manifestIn(entryOf("@poly/mem").tarball)),
        changed.join("\n"),
      );
      const digestOf = (tarball, pinned) => polyrepo.digestOfFiles(polyrepo.filesOf(tarball), pinned);
      const { tarball, packed, pinned, digest } = entryOf("@poly/mem");
      check(
        "the digest leaves the numbers of the group out, like the package's own number: the published package has the digest of the packed one. With those numbers counted in, the two would differ",
        pinned.join(" ") === "@poly/numeric" && digestOf(tarball, pinned) === digest && digestOf(packed, pinned) === digest && digestOf(tarball, []) !== digestOf(packed, []),
      );
    }
    const again = polyrepo.publishMember("mem");
    check("publishing again publishes nothing: one number names the content of both packages", again.published.length === 0 && listed(again.kept) === "@poly/mem 1.0.1, @poly/numeric 1.0.1, @poly/text 0.1.0", said(again));

    // Installed from the registry, by a member that is cloned alone.
    {
      const directory = join(work, "alone", "app-lockstep");
      polyrepo.git(["clone", "--quiet", polyrepo.memberNamed("app").origin, directory], work);
      polyrepo.npm(["update", "@poly/mem", "--package-lock-only", "--ignore-scripts"], directory);
      const lock = readJson(join(directory, "package-lock.json"));
      polyrepo.npm(["ci"], directory);
      polyrepo.npm(["run", "build"], directory);
      const says = polyrepo.npm(["test"], directory);
      const got = OF_MEM.map((name) => `${name} ${versionOf(lock, name)}`).join(", ");
      const copies = Object.keys(lock.packages).filter((key) => key.endsWith("node_modules/@poly/numeric"));
      check(
        "app, cloned alone, has npm bring @poly/mem up to date. It gets @poly/mem 1.0.1 and with it @poly/numeric 1.0.1, once: the two that were built together. npm ci takes the published files by their checksums, and app passes its test. As pnpm packed it, @poly/mem 1.0.1 would have brought @poly/numeric 1.0.0",
        got === "@poly/mem 1.0.1, @poly/numeric 1.0.1, @poly/text 0.1.0" && copies.length === 1 && /app: ok/.test(says),
        `${got}\n${copies.join(" ")}\n${says}`,
      );
    }

    // In a workspace.
    {
      const built = await polyrepo.buildOnService("app", { label: "lockstep-app" });
      if (built.failed) throw new Error(`app does not build against the new packages of mem:\n${built.output}`);
      const workspace = await polyrepo.createWorkspace({ name: "lockstep-packaged", source: ["app"], present: THREE });
      await polyrepo.bringUpToDate(workspace, { fetch: true });
      const place = polyrepo.directoryOf(workspace, memNow());
      const there = (folder) => readJson(join(place, folder, "package.json"));
      const says = runApp(workspace).output;
      check(
        "a workspace that holds mem as a package is given the published packages: @poly/mem 1.0.1, which names @poly/numeric 1.0.1, and @poly/text 0.1.0. The program of app runs on them",
        there("core").version === "1.0.1" && there("core").dependencies["@poly/numeric"] === "1.0.1" && there("shared/numeric").version === "1.0.1" && there("shared/text").version === "0.1.0" && /letters 42/.test(says),
        `${there("core").version} ${there("shared/numeric").version} ${there("shared/text").version}\n${says}`,
      );
      const source = await polyrepo.createWorkspace({ name: "lockstep-source", source: ["mem"], present: ["c", "mem"] });
      const here = (await polyrepo.bringUpToDate(source)).states.get("mem");
      const declares = readJson(join(source.root, "mem", "core", "package.json")).version;
      check(
        "a workspace that holds mem as source builds it with its own script. The source says 1.0.0 there, and the digests of the three packages are those of the published ones",
        here.action === "built" && declares === "1.0.0" && OF_MEM.every((name) => here.digests[name] === entryOf(name).digest),
        `${here.action}\n${(here.problems ?? []).join("\n")}`,
      );
    }

    // A package that the group names by a range.
    const two = await pushAndPublish((directory) => edit(join(directory, "shared", "text", "src", "index.ts"), (text) => text.replace("export async function count", "/** Counts the letters of some words. */\nexport async function count")), "lockstep-2");
    check(
      "a push changes @poly/text, which the group names with workspace:^. @poly/text alone is published, at 0.1.1. The group keeps 1.0.1, and the range ^0.1.0 that @poly/mem was published with admits the new number",
      listed(two.published) === "@poly/text 0.1.1" && listed(two.kept) === "@poly/mem 1.0.1, @poly/numeric 1.0.1" && satisfies("0.1.1", stampedMem.dependencies["@poly/text"]) && publishedManifest("@poly/text", "0.1.1").dependencies["@poly/numeric"] === "^1.0.0",
      said(two),
    );

    // pgit version.
    let raised;
    const raise = (directory) => (raised = polyrepo.raiseVersion("mem", directory, "@poly/numeric", "minor"));
    {
      const directory = cloneOfMem();
      raise(directory);
      const files = polyrepo.git(["diff", "--name-only"], directory).split("\n").sort().join(" ");
      const refusals = await polyrepo.refusalsOf("mem", directory);
      check(
        "pgit version, given @poly/numeric and minor, raises @poly/mem with it: both declare 1.1.0, and @poly/text is left at 0.1.0. Two package.json files change and nothing else. pnpm's lockfile holds no number of the member's own packages, so nothing is refused at a push",
        raised.names.join(" ") === GROUP.join(" ") && raised.number === "1.1.0" && files === "core/package.json shared/numeric/package.json" && sourceOf("@poly/text", polyrepo.readMember("mem", directory)).version === "0.1.0" && refusals.length === 0,
        `${files}\n${refusals.join("\n")}`,
      );
    }
    const before = Object.fromEntries(OF_MEM.map((name) => [name, entryOf(name).digest]));
    const alone = await pushAndPublish(raise, "lockstep-3");
    const packedRaised = polyrepo.manifestIn(entryOf("@poly/mem").packed);
    check(
      "the raise is pushed with nothing else. pnpm now packs @poly/mem as 1.1.0, naming @poly/numeric 1.1.0, and the digests of both packages are what they were. Their content has a number, 1.0.1, so by the rules nothing is published for the group",
      packedRaised.version === "1.1.0" && packedRaised.dependencies["@poly/numeric"] === "1.1.0" && GROUP.every((name) => entryOf(name).digest === before[name] && inRegistry(name) === "1.0.0 1.0.1"),
      said(alone),
    );
    const packedText = polyrepo.manifestIn(entryOf("@poly/text").packed);
    check(
      "but pnpm now writes ^1.1.0 into @poly/text, from the number that @poly/numeric declares. That is new content for @poly/text, no published @poly/numeric meets the range, and publishing is refused. The rule for a raise and workspace:^ do not fit together here",
      packedText.dependencies["@poly/numeric"] === "^1.1.0" && entryOf("@poly/text").digest !== before["@poly/text"] && alone.published.length === 0 && alone.refused.length === 1 && /@poly\/text asks for @poly\/numeric \^1\.1\.0, and @poly\/numeric is at 1\.0\.1/.test(alone.refused[0]) && inRegistry("@poly/text") === "0.1.0 0.1.1",
      said(alone),
    );
    const further = await pushAndPublish((directory) => appendFileSync(join(directory, "shared", "numeric", "src", "index.ts"), "\nexport const mean = async (values: readonly number[]): Promise<number> => (await sum(values)) / values.length;\n"), "lockstep-4");
    check(
      "a further push adds an export to @poly/numeric. The group gets the number it declares, 1.1.0, both packages at once and with nothing to write in. @poly/text is published at 0.1.2, with a range that @poly/numeric 1.1.0 meets. app asks for @poly/mem ^1.0.0, which admits 1.1.0",
      listed(further.published) === "@poly/mem 1.1.0, @poly/numeric 1.1.0, @poly/text 0.1.2" && publishedManifest("@poly/mem", "1.1.0").dependencies["@poly/numeric"] === "1.1.0" && GROUP.every((name) => readFileSync(entryOf(name).tarball).equals(readFileSync(entryOf(name).packed))) &&
        publishedManifest("@poly/text", "0.1.2").dependencies["@poly/numeric"] === "^1.1.0" && satisfies("1.1.0", polyrepo.memberNamed("app").packages[0].manifest.dependencies["@poly/mem"]),
      said(further),
    );
    console.log(`        (in the registry at the end: ${OF_MEM.map((name) => `${name} ${inRegistry(name)}`).join("; ")})`);
  }

  // -------------------------------------------------------------------------------------
  // This part brings members of its own, so it comes after the others.
  if (wanted("names")) {
    const version = polyrepo.pnpmVersion();
    part(`Names: packages without a scope, and a registry that answers every name (pnpm ${version})`);
    const since = passedOn().length;
    const namesPassedOn = () => [...new Set(passedOn().slice(since).map((entry) => entry.split(" ")[0]))];
    const ask = async (name) => (await fetch(`${registry}/${name.replace("/", "%2f")}`)).status;
    const isFixture = (name) => /^(@poly\/|@outside\/|plain-)/.test(name);
    const bring = async (name) => {
      const created = polyrepo.createOrigin(name);
      if (created.refused) throw new Error(`the lockfile of ${name} could not be written:\n${created.refused}`);
      await polyrepo.buildAndPublish(name);
      return polyrepo.memberNamed(name);
    };

    // A name that no push has brought yet, and the same name once the registry is told.
    const early = await ask("plain-later");
    check("asked for a name of ours that no push has brought yet, the registry would pass it on to the public registry: it cannot know that the name is ours", early === 404 && namesPassedOn().includes("plain-later"), `${early} ${namesPassedOn().join(" ")}`);
    announce("plain-later");
    const entriesBefore = passedOn().length;
    const told = await ask("plain-later");
    check("once pgit has told it the name, the registry answers not found by itself and passes nothing on, although no version exists yet", told === 404 && passedOn().length === entriesBefore, `${told} ${passedOn().slice(entriesBefore).join(" ")}`);

    // A package without a scope, and two members that send every name to our registry.
    const words = await bring("words");
    const held = await (await fetch(`${registry}/plain-words`)).json();
    check("plain-words has no scope and does not say that it is public. The build service built it and published it under that name, and the registry answers for it", Object.keys(held.versions).join(" ") === "1.0.0" && words.packages[0].manifest.publishConfig === undefined, Object.keys(held.versions).join(" "));
    const reader = await bring("reader");
    const tally = await bring("tally");
    const said = (member) => readFileSync(join(member.origin, ".npmrc"), "utf8").trim();
    check("reader and tally each say in their own .npmrc, in one line, that every name is asked for at our registry", said(reader) === `registry=${registry}/` && said(tally) === `registry=${registry}/`, `${said(reader)}\n${said(tally)}`);

    const ofNpm = Object.entries(reader.lock.packages).filter(([key]) => key).map(([key, entry]) => `${key} ${entry.resolved}`);
    check("npm wrote the lockfile of reader through our registry: every address in it is our registry's, for plain-words and for the third-party packages alike", ofNpm.length >= 3 && ofNpm.every((line) => line.split(" ")[1].startsWith(`${registry}/`)), ofNpm.join("\n"));
    const lockOfTally = readFileSync(join(tally.origin, "pnpm-lock.yaml"), "utf8");
    const ofPnpm = Object.entries(tally.lock.packages).map(([key, entry]) => `${key} ${entry.resolved}`);
    check("pnpm wrote the lockfile of tally through our registry, with its seven-day rule on. It holds no address of the public registry, and every file is found at ours", tally.manager === "pnpm" && !/registry\.npmjs\.org/.test(lockOfTally) && ofPnpm.length >= 3 && ofPnpm.every((line) => line.split(" ")[1].startsWith(`${registry}/`)), ofPnpm.join("\n"));
    console.log(`        (pnpm's lockfile ${/tarball:/.test(lockOfTally) ? "holds an address for " + (lockOfTally.match(/tarball: \S+/g) ?? []).length + " file(s) whose name is not the usual one, and none for the others" : "holds no address at all"})`);

    const third = Object.entries(reader.lock.packages).find(([key]) => key === "node_modules/nanoid")[1];
    const bytes = Buffer.from(await (await fetch(third.resolved)).arrayBuffer());
    check("the file our registry hands out for a third-party package has the checksum the lockfile gives: it is the public registry's file, passed on", third.integrity === `sha512-${createHash("sha512").update(bytes).digest("base64")}`, third.resolved);

    // Alone: with the member's own package manager and nothing of pgit.
    {
      const directory = join(work, "alone", "reader");
      polyrepo.git(["clone", "--quiet", reader.origin, directory], work);
      polyrepo.npm(["ci"], directory);
      polyrepo.npm(["run", "build"], directory);
      const says = polyrepo.npm(["test"], directory);
      const { packed, problems } = polyrepo.packagesOf(reader, directory);
      check("reader, cloned by itself, installs with npm ci, passes its test, and gives the package the build service made: plain-words came from our registry by its name alone", /reader: ok/.test(says) && readJson(join(directory, "node_modules", "plain-words", "package.json")).version === "1.0.0" && packed["plain-reader"].digest === polyrepo.service.packages.get("plain-reader").digest && problems.length === 0, `${says}\n${problems.join("\n")}`);
    }
    {
      const directory = join(work, "alone", "tally");
      polyrepo.git(["clone", "--quiet", tally.origin, directory], work);
      polyrepo.pnpm(["install", "--frozen-lockfile"], directory);
      polyrepo.pnpm(["run", "build"], directory);
      const says = polyrepo.pnpm(["run", "test"], directory);
      const { packed, problems } = polyrepo.packagesOf(tally, directory);
      check("tally, cloned by itself, installs with pnpm install --frozen-lockfile, passes its test, and gives the package the build service made", /tally: ok/.test(says) && packed["plain-tally"].digest === polyrepo.service.packages.get("plain-tally").digest && problems.length === 0, `${says}\n${problems.join("\n")}`);
    }

    // In a workspace.
    const workspace = await polyrepo.createWorkspace({ name: "names", source: ["reader", "tally"], present: ["words", "reader", "tally"] });
    await polyrepo.bringUpToDate(workspace, { fetch: true });
    const place = realpathSync(polyrepo.placeOf(workspace, "plain-words"));
    const links = ["reader", "tally"].map((name) => join(workspace.root, name, "node_modules", "plain-words"));
    check("in a workspace pgit makes both trees from those lockfiles, and links plain-words into each from its one place, found by a name without a scope", links.every((link) => lstatSync(link).isSymbolicLink() && realpathSync(link) === place), links.map((link) => `${link} -> ${existsSync(link) ? realpathSync(link) : "missing"}`).join("\n"));
    const ofReader = await polyrepo.testIn(workspace, "reader");
    const ofTally = await polyrepo.testIn(workspace, "tally");
    check("the tests of reader and of tally pass there, each run by its own script in the tree pgit made", ofReader.ok && ofTally.ok, `${ofReader.output}\n${ofTally.output}`);

    // What the registry passed on.
    const passedNames = namesPassedOn().filter((name) => name !== "plain-later").sort();
    check(`in all of this the registry passed ${passedNames.length} names on to the public registry (${passedNames.join(", ")}): third-party packages, and never a name of ours`, passedNames.includes("ms") && passedNames.includes("nanoid") && !passedNames.some(isFixture), passedNames.join(" "));

    // Rules at a push.
    const asTheyAre = [...(await polyrepo.refusalsOf("reader", reader.origin)), ...(await polyrepo.refusalsOf("tally", tally.origin))];
    check("reader and tally as they are: nothing is refused at a push", asTheyAre.length === 0, asTheyAre.join("\n"));
    const withoutLine = polyrepo.variantOf("reader", (directory) => writeFileSync(join(directory, ".npmrc"), ""));
    const refusals = await polyrepo.refusalsOf("reader", withoutLine.origin);
    check("reader without that line is refused at a push: plain-words is not public, and reader would ask the public registry for it", refusals.some((line) => /plain-words, which is not public, and sends that name to https:\/\/registry\.npmjs\.org\//.test(line)), refusals.join("\n"));

    // pnpm's seven-day rule, through a registry that passes names on.
    {
      const directory = join(polyrepo.temporary("cooldown-names"), "tally");
      polyrepo.git(["clone", "--quiet", tally.origin, directory], work);
      edit(join(directory, "pnpm-workspace.yaml"), (text) => text.replace(/minimumReleaseAgeExclude:\n\s+- "plain-words"\n/, ""));
      rmSync(join(directory, "pnpm-lock.yaml"));
      let refused = "";
      try {
        polyrepo.pnpm(["install", "--lockfile-only", "--no-frozen-lockfile"], directory);
      } catch (error) {
        refused = String(error.message);
      }
      check("tally takes no version that is younger than seven days. Without its line that exempts plain-words by name, pnpm cannot write its lockfile: plain-words was published a moment ago", /plain-words/.test(refused), refused || "pnpm wrote the lockfile");
    }
    {
      // The same rule for a third-party package, where the registry passes on no publish times.
      const directory = join(polyrepo.temporary("no-times"), "tally");
      polyrepo.git(["clone", "--quiet", tally.origin, directory], work);
      const options = readJson(registryFile(".options.json"));
      writeFileSync(registryFile(".options.json"), JSON.stringify({ ...options, dropTimes: true }));
      let outcome;
      try {
        polyrepo.pnpm(["add", "yocto-queue@1.2.2", "--lockfile-only"], directory);
        outcome = "takes the version without them: it has nothing to tell its age by";
      } catch (error) {
        outcome = `refuses: ${short(String(error.message).split("\n").find((line) => /ERR_PNPM|WARN/.test(line)) ?? "see above").slice(0, 200)}`;
      }
      writeFileSync(registryFile(".options.json"), JSON.stringify(options));
      console.log(`        (asked for a third-party package whose publish times the registry does not pass on, pnpm ${version} ${outcome})`);
    }
  }
} finally {
  registryProcess.kill();
}

console.log(failures.length ? `\n${failures.length} of ${passed + failures.length} checks FAILED:\n${failures.map((label) => `  - ${label}`).join("\n")}` : `\nAll ${passed} checks passed.`);
process.exitCode = failures.length ? 1 : 0;
