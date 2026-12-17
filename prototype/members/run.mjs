// Prototype: every member works on its own.
//
// Four fixture repositories become members of a polyrepo. Each has its own lockfile,
// written by npm, and its own `build` script. The stand-in for pgit in engine.mjs installs
// every member from its own lockfile, links the internal packages in, and decides when a
// member's own script runs. This file plays the situations and checks the results.
//
//   node prototype/members/run.mjs [--work <dir>] [--only <part,part>]
//
// It needs node, npm, git and tar, and the network for third-party packages.

import { spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findPackage } from "../typescript-and-import-maps/import-map.mjs";
import { createPolyrepo, hashOf, listFiles, planTree, readJson, resolveIn, run } from "./engine.mjs";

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
const registryProcess = spawn(process.execPath, [join(here, "registry.mjs"), registryDirectory], { stdio: ["ignore", "pipe", "inherit"] });
const registry = await new Promise((resolve) => registryProcess.stdout.once("data", (chunk) => resolve(String(chunk).trim())));

function publish(manifest, tarball) {
  const folder = join(registryDirectory, manifest.name.replace("/", "+"));
  mkdirSync(folder, { recursive: true });
  cpSync(tarball, join(folder, `${manifest.version}.tgz`));
  writeFileSync(join(folder, `${manifest.version}.json`), JSON.stringify(manifest));
}

const polyrepo = createPolyrepo({ here, work, registry, publish });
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
} finally {
  registryProcess.kill();
}

console.log(failures.length ? `\n${failures.length} of ${passed + failures.length} checks FAILED:\n${failures.map((label) => `  - ${label}`).join("\n")}` : `\nAll ${passed} checks passed.`);
process.exitCode = failures.length ? 1 : 0;
