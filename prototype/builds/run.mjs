#!/usr/bin/env node
// Prototype: every package builds itself, with its own command and its own compiler, and
// pgit only decides when. Checks that this can be relied on: that a dependency which is
// not declared makes a build fail, that a build happens when its inputs changed and only
// then, and that a build the service already made is fetched instead of made again.
//
//   node run.mjs [--work <dir>] [--only mixes,need,undeclared,fresh,order,forgotten,circle]
//
// PNPM_CMD chooses the pnpm to drive. Nothing outside --work is written. The only
// network use is the public npm registry, for the packages in recorded-third-party.json.

import { cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { startEditor } from "../editor/lsp.mjs";
import { createLab, parseArguments } from "../lib/polyrepo.mjs";
import { createPolyrepo, writeJson } from "./engine.mjs";

const options = parseArguments(process.argv.slice(2), "Usage: node run.mjs [--work <dir>] [--only mixes,need,undeclared,fresh,order,forgotten,circle]");
const HERE = dirname(fileURLToPath(import.meta.url));
const WORK = resolve(options.work ?? join(tmpdir(), "pgit-builds"));
const wants = (part) => !options.only || options.only.split(",").includes(part);

/** The repositories of the polyrepo. Which packages they hold is read from each of them. */
const REPOS = [
  { name: "c", stable: ["@poly/c"] },
  { name: "b" },
  { name: "a" },
  { name: "kit", stable: ["@poly/d"] },
];
const EVERY_REPO = new Set(REPOS.map((repo) => repo.name));
const OUTPUT = "HELLO WORLD, PLEASE! / 42 / 42 / kit / 16";

// Start clean, but keep pnpm's store of downloaded packages between runs.
mkdirSync(WORK, { recursive: true });
for (const entry of readdirSync(WORK)) {
  if (entry !== "pnpm-store") rmSync(join(WORK, entry), { recursive: true, force: true });
}

const labMembers = [];
const lab = createLab({ here: HERE, work: WORK, members: labMembers });
const polyrepo = createPolyrepo({ lab, here: HERE, work: WORK, repos: REPOS });

// ---------------------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------------------

let failures = 0;
const results = {};
const short = (name) => name.replace("@poly/", "");
const indent = (text, by) => String(text).split("\n").join(`\n${" ".repeat(by)}`);

function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${!ok && detail ? `\n        ${indent(detail, 8)}` : ""}`);
  return Boolean(ok);
}

/** The first thing that went wrong with a build, in one line, without the work directory in its paths. */
function reasonOf(state) {
  if (state.action === "blocked") return `not built, because ${short(state.because)} failed`;
  const output = (state.output ?? "").replaceAll(`${realpathSync(WORK)}/`, "").replaceAll(`${WORK}/`, "");
  const error = output.split("\n").find((line) => /error TS\d+/.test(line));
  if (!state.compiled) return `its build fails: ${error ?? output.split("\n")[0] ?? "no output"}`;
  return state.problems?.[0] ?? "";
}

const actionsOf = (result) => Object.fromEntries([...result.states].map(([name, state]) => [short(name), state.action]));
const listOf = (actions, action) => Object.keys(actions).filter((name) => actions[name] === action).sort().join(", ") || "–";

function edit(file, change) {
  const before = readFileSync(file, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`the change to ${file} changed nothing`);
  writeFileSync(file, after);
}
const append = (file, text) => edit(file, (before) => `${before}${text}`);

/** A change to @poly/c that breaks @poly/a: a field of an exported type is renamed. */
const renameField = (text) =>
  text.replace("readonly text: string", "readonly message: string").replace("return { text:", "return { message:");

// ---------------------------------------------------------------------------------------
// The polyrepo and the build service
// ---------------------------------------------------------------------------------------

console.log(`pnpm ${lab.pnpm(["--version"], WORK)}, node ${process.version}`);
console.log(`work directory: ${WORK}\n`);

const { thirdParty } = polyrepo.prepare();
labMembers.push(...polyrepo.packages.map((pkg) => ({ name: pkg.name, pkg: pkg.name })));
const byName = polyrepo.byName;
const compilerOf = (pkg) => thirdParty.members[pkg.name]?.devDependencies?.typescript;

console.log("The packages that the repositories state, and what is worked out about each:");
for (const pkg of polyrepo.packages) {
  const reads =
    [...polyrepo.readsOf(pkg)].sort().map(([name, how]) => `${short(name)}${how === "whole" ? " (to build)" : ""}`).join(", ") || "nothing";
  const compiler = compilerOf(pkg) ? `TypeScript ${compilerOf(pkg)}` : "no compiler";
  const command =
    pkg.kind === "script" ? `states its build: ${pkg.command}`
    : pkg.kind === "none" ? "nothing to build: its files are its package"
    : "its command follows from its configuration";
  console.log(`  ${pkg.name.padEnd(13)}in ${pkg.path.padEnd(11)}${compiler.padEnd(18)}reads ${reads.padEnd(22)}${command}`);
}
const unpublished = polyrepo.everyPackage.filter((pkg) => pkg.private).map((pkg) => pkg.name);
console.log(`  not published, because it is marked private: ${unpublished.join(", ")}`);
console.log(`  not a package, because its repository does not list it: ${polyrepo.unlisted.join(", ")}`);
check(
  "the packages are each repository's root and the folders it lists, and no other folder",
  polyrepo.packages.map((pkg) => pkg.name).sort().join() === "@poly/a,@poly/b,@poly/c,@poly/config,@poly/d,@poly/e" &&
    unpublished.join() === "@poly/kit" &&
    polyrepo.unlisted.join() === "kit/examples/demo",
);

console.log("\nThe build service (each package alone, from its recorded commit, against the packages it depends on):");
results.service = [];
for (const pkg of polyrepo.inOrder()) {
  const first = await polyrepo.buildOnService(pkg);
  if (first.failed) {
    check(`${pkg.name} builds on the service`, false, `${reasonOf(first)}\n${first.output}`);
    throw new Error("the build service could not build the polyrepo");
  }
  const again = await polyrepo.buildOnService(pkg, { label: "again", keep: false });
  const leaks = first.files.filter((file) => /\.map$|\.ts$/.test(file) && !file.endsWith(".d.ts"));
  const identical = first.integrity === again.integrity && first.fingerprint === again.fingerprint;
  if (!identical || leaks.length) failures++;
  results.service.push({ ...first, rebuildIsIdentical: identical });
  console.log(
    `  ${`${pkg.name}@${first.version}`.padEnd(32)} fingerprint ${first.fingerprint.slice(0, 10)}  content ${first.digest.slice(0, 10)}  ` +
      `built again: ${identical ? "identical" : "DIFFERENT"}  source or maps inside: ${leaks.length ? leaks.join(", ") : "none"}`,
  );
}
const serviceSteps = polyrepo.stepsRun.length;

// ---------------------------------------------------------------------------------------
// Every mix of source and package
// ---------------------------------------------------------------------------------------

/** `name@version` read out of a URL into pnpm's store. */
const versionIn = (url, name) => url.match(new RegExp(`/${name.replace("/", "\\+")}@([^/_]+)`))?.[1];

async function verifyMix(mix) {
  const checks = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  const workspace = polyrepo.createWorkspace({ name: mix.name, source: mix.source });
  const { root } = workspace;
  const realRoot = realpathSync(root);
  const sources = polyrepo.packages.filter(workspace.isSource);

  const offered = readdirSync(join(root, "node_modules")).filter((entry) => !entry.startsWith("."));
  add("the workspace root offers no package to the packages below it", !offered.length, offered.join(", "));

  const first = await polyrepo.bringUpToDate(workspace);
  const notBuilt = sources.filter((pkg) => first.states.get(pkg.name).action !== "built");
  add(
    "every package held as source builds with its own command",
    !notBuilt.length,
    notBuilt.map((pkg) => `${pkg.name}: ${reasonOf(first.states.get(pkg.name))}`).join("\n"),
  );
  if (notBuilt.length) return { checks };

  const ranAt = Object.fromEntries(first.log.map((entry) => [entry.name, entry]));
  const tooEarly = sources.flatMap((pkg) =>
    polyrepo.closureOf(pkg)
      .filter((name) => ranAt[name] && ranAt[name].ended > ranAt[pkg.name].started)
      .map((name) => `${pkg.name} started before ${name} was built`),
  );
  add("no build starts before the packages it reads are built", !tooEarly.length, tooEarly.join("\n"));

  const different = sources.filter((pkg) => first.states.get(pkg.name).digest !== polyrepo.service.byName.get(pkg.name).digest);
  add("each build gives exactly the package of the build service", !different.length, different.map((pkg) => pkg.name).join(", "));
  const otherFingerprint = sources.filter((pkg) => first.states.get(pkg.name).fingerprint !== polyrepo.service.byName.get(pkg.name).fingerprint);
  add("each build has the fingerprint the build service gave it", !otherFingerprint.length, otherFingerprint.map((pkg) => pkg.name).join(", "));

  const needed = lab.neededThirdParty({ source: workspace.sourcePackages }, thirdParty);
  const installed = lab.installedThirdParty(root);
  add(
    "installed third-party packages are exactly the needed part of the record, compilers included",
    JSON.stringify(installed) === JSON.stringify(needed),
    `installed: ${installed.join(", ")}\nneeded:    ${needed.join(", ")}`,
  );

  const seen = polyrepo.runProgram(workspace);
  add("the program prints what it prints in every mix", seen.output === OUTPUT, seen.output);
  const misplaced = polyrepo.packages.filter((pkg) => seen.where[short(pkg.name)]).filter((pkg) => {
    const file = fileURLToPath(seen.where[short(pkg.name)]);
    return workspace.isSource(pkg)
      ? file !== join(realRoot, pkg.path, ".dist", "index.js")
      : !file.startsWith(join(realRoot, "node_modules", ".pnpm") + sep) || existsSync(join(root, pkg.path));
  });
  add("each package comes from its checkout or from its package, as held", !misplaced.length, misplaced.map((pkg) => pkg.name).join(", "));
  const versions = Object.fromEntries(Object.entries(seen.thirdParty).map(([edge, url]) => [edge, versionIn(url, edge.split(">")[1])]));
  const expected = { "@poly/a>nanoid": "5.0.7", "@poly/b>nanoid": "5.0.9", "@poly/c>p-limit": "4.0.0" };
  add("each package sees the third-party versions recorded for it", JSON.stringify(versions) === JSON.stringify(expected), JSON.stringify(versions));

  const commandsBefore = polyrepo.stepsRun.length;
  const again = await polyrepo.bringUpToDate(workspace);
  add(
    "asked again, nothing is built",
    polyrepo.stepsRun.length === commandsBefore && [...again.states.values()].every((state) => state.action === "kept"),
    JSON.stringify(actionsOf(again)),
  );

  const dirty = [...mix.source].filter((repo) => polyrepo.git(["status", "--porcelain"], join(root, repo)));
  add("every checkout is clean after generating and building", !dirty.length, dirty.join(", "));

  if (mix.source.size === REPOS.length) {
    const wrong = sources.filter((pkg) => pkg.kind !== "none").filter(
      (pkg) => !lab.run(join(root, pkg.path, "node_modules", ".bin", "tsc"), ["--version"]).endsWith(` ${compilerOf(pkg)}`),
    );
    add("each package is built by the compiler recorded for it", !wrong.length, wrong.map((pkg) => pkg.name).join(", "));
    add("builds that do not depend on each other ran at the same time", first.mostAtOnce >= 2, `most at once: ${first.mostAtOnce}`);
  }
  const start = Math.min(...first.log.map((entry) => entry.started));
  const timeline = first.log
    .sort((one, other) => one.started - other.started)
    .map((entry) => `${short(entry.name)} ${entry.started - start}–${entry.ended - start}`)
    .join(", ");
  return { checks, built: sources.length, mostAtOnce: first.mostAtOnce, timeline };
}

if (wants("mixes")) {
  console.log("\nMixes (which repositories are held as source; the rest are installed as packages):");
  results.mixes = [];
  for (let bits = 0; bits < 2 ** REPOS.length; bits++) {
    const source = new Set(REPOS.filter((_, index) => bits & (1 << index)).map((repo) => repo.name));
    const mix = { name: `source-${[...source].join("-") || "none"}`, source };
    let result;
    try {
      result = await verifyMix(mix);
    } catch (error) {
      result = { checks: [{ name: "unexpected error", ok: false, detail: error.message }] };
    }
    results.mixes.push({ mix: mix.name, ...result });
    const failed = result.checks.filter((entry) => !entry.ok);
    failures += failed.length;
    console.log(
      `  ${mix.name.padEnd(18)} ${failed.length ? "FAIL" : "ok  "}  ${String(result.checks.length).padStart(2)} checks` +
        (result.timeline ? `  builds, in ms: ${result.timeline}` : ""),
    );
    for (const entry of failed) console.log(`      ✗ ${entry.name}${entry.detail ? `\n        ${indent(entry.detail, 8)}` : ""}`);
  }
}

// ---------------------------------------------------------------------------------------
// At the moment of need: what is built after a change, and what is not
// ---------------------------------------------------------------------------------------

/** Make a change, bring the workspace up to date, and compare what happened with what should. */
async function scenario(workspace, label, change, expected, settings = {}) {
  change?.();
  const commandsBefore = polyrepo.stepsRun.length;
  const result = await polyrepo.bringUpToDate(workspace, settings);
  const actions = actionsOf(result);
  const wanted = { ...Object.fromEntries(Object.keys(actions).map((name) => [name, "kept"])), ...expected };
  const ok = Object.keys(wanted).every((name) => actions[name] === wanted[name]);
  const commands = polyrepo.stepsRun.length - commandsBefore;
  if (!ok) failures++;
  console.log(
    `  ${ok ? "ok  " : "FAIL"}  ${label.padEnd(68)} built: ${listOf(actions, "built").padEnd(14)} ` +
      `fetched: ${listOf(actions, "fetched").padEnd(14)} failed: ${listOf(actions, "failed").padEnd(3)} commands run: ${commands}`,
  );
  if (!ok) console.log(`        expected ${JSON.stringify(wanted)}\n        got      ${JSON.stringify(actions)}`);
  return { label, actions, ok, commands, result };
}

let shared; // a workspace with every repository as source, used by two parts
if (wants("need") || wants("undeclared")) {
  shared = polyrepo.createWorkspace({ name: "at-need", source: EVERY_REPO });
}

if (wants("need")) {
  console.log("\nAt the moment of need (every repository held as source; nothing is fetched here):");
  const cFile = join(shared.root, "c", "src", "index.ts");
  const dFile = join(shared.root, "kit", "d", "src", "index.ts");
  const rows = [];
  rows.push(await scenario(shared, "a new workspace", undefined, { a: "built", b: "built", c: "built", config: "built", d: "built", e: "built" }));
  rows.push(await scenario(shared, "nothing changed", undefined, {}));
  rows.push(
    await scenario(shared, "a file of c saved again with the same content", () => {
      const later = new Date(Date.now() + 60_000);
      utimesSync(cFile, later, later);
    }, {}),
  );
  rows.push(
    await scenario(shared, "a comment added inside a function of c", () =>
      edit(cFile, (text) => text.replace("  return { text:", "  // Shouting is upper case.\n  return { text:")), { c: "built" }),
  );
  check("the program still prints the same", polyrepo.runProgram(shared).output === OUTPUT);
  rows.push(
    await scenario(shared, "c's implementation changed, with the file's old timestamp put back", () => {
      const { atime, mtime } = statSync(cFile);
      edit(cFile, (text) => text.replace("toUpperCase()}!`", "toUpperCase()}!!`"));
      utimesSync(cFile, atime, mtime);
    }, { c: "built" }),
  );
  const changed = polyrepo.runProgram(shared).output;
  check("the program prints the change, although neither b nor a was built again", changed === OUTPUT.replace("PLEASE!", "PLEASE!!"), changed);
  rows.push(await scenario(shared, "c's README changed", () => append(join(shared.root, "c", "README.md"), "\nMore words.\n"), { c: "built" }));
  rows.push(
    await scenario(shared, "c got a new export", () => append(cFile, "\nexport const added: number = 1;\n"), { c: "built", b: "built", a: "built" }),
  );
  rows.push(
    await scenario(shared, "d's implementation changed (e states its own build script)", () =>
      edit(dFile, (text) => text.replace("total += value", "total = total + value")), { d: "built", e: "built" }),
  );
  rows.push(
    await scenario(shared, "the configuration that d and e share in their repository changed", () =>
      edit(join(shared.root, "kit", "tsconfig.base.json"), (text) => text.replace('"strict": true,', '"strict": true,\n    "newLine": "lf",')), { config: "built", d: "built", e: "built" }),
  );
  rows.push(
    await scenario(shared, "the configuration package that b builds with changed", () =>
      edit(join(shared.root, "kit", "config", "tsconfig.strict.json"), (text) => text.replace('"strict": true,', '"strict": true,\n    "newLine": "lf",')), { config: "built", b: "built" }),
  );
  const broken = await scenario(shared, "a field of a type in c renamed", () => edit(cFile, renameField), { c: "built", b: "built", a: "failed" });
  rows.push(broken);
  const reason = reasonOf(broken.result.states.get("@poly/a"));
  check("the rename is reported in a, the package that reads the field", /src\/index\.ts.*error TS2339/.test(reason), reason);
  results.need = rows.map(({ label, actions, ok, commands }) => ({ label, actions, ok, commands }));
  for (const repo of ["c", "kit"]) polyrepo.restore(shared, repo);
}

// ---------------------------------------------------------------------------------------
// Dependencies that are not declared
// ---------------------------------------------------------------------------------------

if (wants("undeclared")) {
  console.log("\nDependencies that are not declared (the same change, in a workspace and as a commit on the build service):");
  await polyrepo.bringUpToDate(shared);
  const cases = [
    {
      label: "c imports @poly/a, which it does not declare",
      repo: "c",
      pkg: "@poly/c",
      change: (directory) =>
        append(join(directory, "src", "index.ts"), '\nimport type { greetingText } from "@poly/a";\nexport type Undeclared = typeof greetingText;\n'),
    },
    {
      label: "a imports yocto-queue at run time, which it declares for building only",
      repo: "a",
      pkg: "@poly/a",
      change: (directory) =>
        append(join(directory, "src", "index.ts"), '\nimport Queue from "yocto-queue";\nexport const queue: Queue<string> = new Queue();\n'),
    },
    {
      label: "d reads a file of e, the package beside it in the same repository",
      repo: "kit",
      pkg: "@poly/d",
      change: (directory) => append(join(directory, "d", "src", "index.ts"), '\nexport { banner } from "../../e/.dist/banner.js";\n'),
    },
    {
      label: "c's configuration extends a file outside its repository",
      repo: "c",
      pkg: "@poly/c",
      change: (directory) => {
        writeFileSync(join(directory, "..", "tsconfig.base.json"), '{ "compilerOptions": { "strict": true } }\n');
        edit(join(directory, "tsconfig.build.json"), (text) => text.replace("{", '{\n  "extends": "../tsconfig.base.json",'));
      },
      undo: (directory) => rmSync(join(directory, "..", "tsconfig.base.json")),
    },
  ];
  const describe = (state) =>
    `${state.failed || state.action === "failed" ? "refused " : "ACCEPTED"}  ${state.compiled ? "it compiles, and pgit finds: " : ""}${reasonOf(state)}`;
  results.undeclared = [];
  for (const [index, entry] of cases.entries()) {
    const directory = join(shared.root, entry.repo);
    entry.change(directory);
    const local = (await polyrepo.bringUpToDate(shared)).states.get(entry.pkg);
    polyrepo.restore(shared, entry.repo);
    entry.undo?.(directory);
    await polyrepo.bringUpToDate(shared);

    const variant = polyrepo.variantOf(entry.repo, entry.change);
    const remote = await polyrepo.buildOnService(byName(entry.pkg), { ...variant, label: `variant-${index}`, keep: false });
    const ok = local.action === "failed" && remote.failed === true;
    if (!ok) failures++;
    console.log(`  ${ok ? "ok  " : "FAIL"}  ${entry.label}`);
    console.log(`          in a workspace:        ${indent(describe(local), 33)}`);
    console.log(`          on the build service:  ${indent(describe(remote), 33)}`);
    results.undeclared.push({ label: entry.label, workspace: describe(local), service: describe(remote), ok });
  }

  // Control: the root of the earlier design, which depends on every package.
  const leaky = polyrepo.createWorkspace({ name: "control-earlier-root", source: EVERY_REPO, leakyRoot: true });
  await polyrepo.bringUpToDate(leaky);
  cases[0].change(join(leaky.root, "c"));
  const control = await polyrepo.runStep(byName("@poly/c"), leaky.root, leaky.isSource);
  const expectedHole = control.compiled && control.problems.length > 0;
  if (!expectedHole) failures++;
  console.log(
    `  control, the earlier root that depends on every package: the compiler ${control.compiled ? "accepts" : "rejects"} c's import of @poly/a` +
      `${control.problems.length ? `; pgit's check of what was read still finds it (${control.problems[0]})` : ""}${expectedHole ? "" : "  UNEXPECTED"}`,
  );
  results.undeclaredControl = { compiled: control.compiled, problems: control.problems };
}

// ---------------------------------------------------------------------------------------
// A new workspace: fetched instead of built, and what the editor sees
// ---------------------------------------------------------------------------------------

/** Where a definition landed, in words. */
function placeOf(file, realRoot) {
  if (!file) return "nowhere";
  const inWorkspace = file.startsWith(realRoot + sep) ? file.slice(realRoot.length + 1) : file;
  if (inWorkspace.startsWith("node_modules")) return "the declaration file of the package";
  return /\/src\//.test(inWorkspace) ? "source" : inWorkspace;
}

/** What an editor shows in a, and whether it notices a change typed into c without saving. */
async function editorSees(workspace, { typing }) {
  const realRoot = realpathSync(workspace.root);
  const a = join(realRoot, "a", "src", "index.ts");
  const c = join(realRoot, "c", "src", "index.ts");
  const editor = await startEditor(join(workspace.root, "a", "node_modules", ".bin", "tsc"), ["--lsp", "--stdio"], workspace.root);
  try {
    editor.open(a);
    const seen = { errors: await editor.errorsIn(a) };
    if (typing) {
      seen.definitionInB = placeOf(await editor.definitionOf(a, "b.greet", 2), realRoot);
      editor.open(c);
      editor.edit(c, renameField(readFileSync(c, "utf8")));
      seen.noticedWhileTyping = (await editor.errorsIn(a)).some((error) => error.startsWith("TS2339"));
    }
    return seen;
  } finally {
    await editor.close();
  }
}

if (wants("fresh")) {
  results.fresh = [];
  for (const [name, label, source] of [
    ["fresh-all", "every repository held as source", EVERY_REPO],
    ["fresh-a-c", "a and c held as source, b and the kit as packages", new Set(["a", "c"])],
  ]) {
    console.log(`\nA new workspace, ${label}:`);
    const workspace = polyrepo.createWorkspace({ name, source });
    const sources = polyrepo.packages.filter(workspace.isSource);
    const row = { name };

    row.editorBefore = await editorSees(workspace, { typing: false });
    console.log(`  the editor, with nothing built or fetched: ${row.editorBefore.errors.length ? row.editorBefore.errors.join(" | ") : "no errors in a"}`);

    const fetched = await scenario(workspace, "brought up to date for the first time", undefined,
      Object.fromEntries(sources.map((pkg) => [short(pkg.name), "fetched"])), { fetch: true });
    check("no build command ran", fetched.commands === 0, `${fetched.commands} ran`);
    const output = polyrepo.runProgram(workspace).output;
    check("the program runs and prints the same", output === OUTPUT, output);
    const different = sources.filter((pkg) => {
      const packed = polyrepo.packageOf(pkg, workspace.root);
      return packed.digest !== polyrepo.service.byName.get(pkg.name).digest || packed.problems.length;
    });
    check("what was fetched packs to exactly the package of the build service", !different.length, different.map((pkg) => pkg.name).join(", "));

    row.editorAfter = await editorSees(workspace, { typing: true });
    check("the editor shows no errors in a", !row.editorAfter.errors.length, row.editorAfter.errors.join("\n"));
    check(
      `a change typed into c, unsaved, shows as an error in a${workspace.isSource(byName("@poly/b")) ? "" : ", through the packaged b"}`,
      row.editorAfter.noticedWhileTyping,
    );
    console.log(`        go-to-definition from a into b leads to ${row.editorAfter.definitionInB}`);

    const cFile = join(workspace.root, "c", "src", "index.ts");
    row.afterEdit = (await scenario(workspace, "then c's implementation changed", () =>
      edit(cFile, (text) => text.replace("toUpperCase()}!`", "toUpperCase()}!!`")), { c: "built" }, { fetch: true })).actions;
    row.afterRevert = (await scenario(workspace, "then the change undone", () => polyrepo.restore(workspace, "c"), { c: "fetched" }, { fetch: true })).actions;
    results.fresh.push(row);
  }
}

// ---------------------------------------------------------------------------------------
// Order through a package that is not held as source
// ---------------------------------------------------------------------------------------

if (wants("order")) {
  console.log("\nOrder through a package (a and c held as source; b, which stands between them, is a package):");
  const workspace = polyrepo.createWorkspace({ name: "order-control", source: new Set(["a", "c"]) });
  const a = byName("@poly/a");
  // a now reads a field that the type from c does not have. That must not compile.
  append(join(workspace.root, "a", "src", "index.ts"), '\nexport const wrong = b.greet("world").nope;\n');
  const early = await polyrepo.runStep(a, workspace.root, workspace.isSource);
  console.log(
    `  control, a built before c: ${early.compiled ? "it compiles, so the mistake goes unnoticed" : `it fails (${reasonOf({ ...early, action: "failed" })})`}`,
  );
  const ordered = await polyrepo.bringUpToDate(workspace);
  const state = ordered.states.get("@poly/a");
  const reason = reasonOf(state);
  check(
    "pgit builds c first, although a does not name c, and the mistake is then found",
    ordered.states.get("@poly/c").action === "built" && state.action === "failed" && /error TS2339/.test(reason),
    reason,
  );
  results.order = { builtBeforeC: { compiled: early.compiled, output: early.output }, inOrder: reason };
}

// ---------------------------------------------------------------------------------------
// A package that its repository forgot to list
// ---------------------------------------------------------------------------------------

if (wants("forgotten")) {
  console.log("\nA forgotten entry (kit lists d and not e; a depends on e):");
  const fixture = join(WORK, "forgotten", "fixture");
  cpSync(join(HERE, "repos"), join(fixture, "repos"), { recursive: true });
  edit(join(fixture, "repos", "kit", "package.json"), (text) => text.replace('"workspaces": ["d", "e", "config"]', '"workspaces": ["d", "config"]'));
  const other = createPolyrepo({ lab, here: fixture, work: join(WORK, "forgotten"), repos: REPOS.map((repo) => ({ ...repo })) });
  other.prepare(thirdParty);
  const names = other.packages.map((pkg) => pkg.name);
  check("e is not a package", !names.includes("@poly/e") && other.unlisted.includes("kit/e"), names.join(", "));
  let outcome = "it installs";
  try {
    other.createWorkspace({ name: "every-repository-as-source", source: EVERY_REPO });
  } catch (error) {
    outcome = error.message.split("\n").find((line) => /@poly(\/|%2F)e/i.test(line))?.trim() ?? error.message;
  }
  check("a workspace does not install, because a depends on a package that does not exist", outcome !== "it installs" && /@poly(\/|%2F)e/i.test(outcome), outcome);
  console.log(`        ${outcome.slice(0, 200)}`);
  results.forgotten = { packages: names, outcome };
}

// ---------------------------------------------------------------------------------------
// A circle through what a package needs for building
// ---------------------------------------------------------------------------------------

if (wants("circle")) {
  console.log("\nA circle (b builds with config; here config also names b among what it needs for building):");
  const fixture = join(WORK, "circle", "fixture");
  cpSync(join(HERE, "repos"), join(fixture, "repos"), { recursive: true });
  edit(join(fixture, "repos", "kit", "config", "package.json"), (text) =>
    text.replace('"files"', '"devDependencies": { "@poly/b": "^0.4.0" },\n  "files"'));
  const other = createPolyrepo({ lab, here: fixture, work: join(WORK, "circle"), repos: REPOS.map((repo) => ({ ...repo })) });
  let outcome = "it is accepted";
  try {
    other.prepare(thirdParty);
  } catch (error) {
    outcome = error.message;
  }
  check("the polyrepo is refused before anything is built", /circle/.test(outcome), outcome);
  console.log(`        ${outcome}`);
  results.circle = outcome;
}

// ---------------------------------------------------------------------------------------

writeJson(join(WORK, "result.json"), {
  pnpm: lab.pnpm(["--version"], WORK),
  node: process.version,
  compilers: Object.fromEntries(polyrepo.packages.map((pkg) => [pkg.name, compilerOf(pkg)])),
  buildCommandsOnTheService: serviceSteps,
  ...results,
});
console.log(`\n${failures ? `${failures} FAILURE(S)` : "All checks passed"}. Details: ${join(WORK, "result.json")}`);
process.exitCode = failures ? 1 : 0;
