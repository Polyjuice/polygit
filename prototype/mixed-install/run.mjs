#!/usr/bin/env node
// Prototype: materialize one polycommit in every mix of source and package with pnpm,
// and check that every mix resolves the same way.
//
//   node run.mjs [--work <dir>] [--source-pin link|workspace] [--paths relative|absolute]
//
// PNPM_CMD chooses the pnpm to drive, e.g. PNPM_CMD="npx -y pnpm@12.29.0".
// Nothing outside --work is written. The only network use is the public npm registry,
// for the third-party packages listed in recorded-third-party.json.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node run.mjs [--work <dir>] [--source-pin link|workspace] [--paths relative|absolute]";
const HERE = dirname(fileURLToPath(import.meta.url));
const options = parseArguments(process.argv.slice(2));
const WORK = resolve(options.work ?? join(tmpdir(), "pgit-mixed-install"));
const PNPM = (process.env.PNPM_CMD ?? "pnpm").split(" ");
const SOURCE_PIN = options["source-pin"] ?? "link";
const PATHS = options.paths ?? "relative";

/** The members of the polyrepo. `stable` marks one whose content already has a stable version. */
const MEMBERS = [
  { name: "a", pkg: "@poly/a", stable: false },
  { name: "b", pkg: "@poly/b", stable: false },
  { name: "c", pkg: "@poly/c", stable: true },
];

// ---------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------

function parseArguments(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (!argv[index].startsWith("--") || argv[index + 1] === undefined) throw new Error(USAGE);
    parsed[argv[index].slice(2)] = argv[index + 1];
  }
  return parsed;
}

function run(command, commandArguments, settings = {}) {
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
    throw new Error(
      `${command} ${commandArguments.join(" ")}\n  in ${settings.cwd ?? process.cwd()}\n${output}`,
    );
  }
}

const pnpm = (pnpmArguments, cwd) => run(PNPM[0], [...PNPM.slice(1), ...pnpmArguments], { cwd });

// Fixed identity and dates, and none of the user's git configuration, so the member
// commits come out the same on every run.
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
const git = (gitArguments, cwd) => run("git", gitArguments, { cwd, env: GIT_ENV });

function listFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(directory, entry.name), join(prefix, entry.name))
      : [join(prefix, entry.name)],
  );
}

const sha512 = (file) =>
  `sha512-${createHash("sha512").update(readFileSync(file)).digest("base64")}`;

const temporary = (label) => {
  mkdirSync(join(WORK, "build"), { recursive: true });
  return mkdtempSync(join(WORK, "build", `${label}-`));
};

const groupsOf = (edges, withDevelopment) => [
  ...Object.entries(edges.dependencies ?? {}),
  ...(withDevelopment ? Object.entries(edges.devDependencies ?? {}) : []),
];

// ---------------------------------------------------------------------------------------
// The polyrepo: three member repositories and what the polycommit records
// ---------------------------------------------------------------------------------------

function createOrigins() {
  for (const member of MEMBERS) {
    member.origin = join(WORK, "origins", member.name);
    cpSync(join(HERE, "members", member.name), member.origin, { recursive: true });
    git(["init", "--quiet", "--initial-branch=main"], member.origin);
    git(["add", "--all"], member.origin);
    git(["commit", "--quiet", "--message", `Initial ${member.pkg}`], member.origin);
    member.commit = git(["rev-parse", "HEAD"], member.origin);
    member.declared = JSON.parse(readFileSync(join(member.origin, "package.json"), "utf8")).version;
  }
}

/**
 * The recorded third-party graph: for every dependent, the exact version of each of its
 * dependencies, and a checksum per package. The file names the versions; the registry
 * supplies each package's own dependency list and checksum.
 */
function recordThirdParty() {
  const recorded = JSON.parse(readFileSync(join(HERE, "recorded-third-party.json"), "utf8"));
  const packages = {};
  const visit = (name, version) => {
    const id = `${name}@${version}`;
    if (packages[id]) return;
    const metadata = JSON.parse(run("npm", ["view", id, "--json"]));
    const dependencies = {};
    packages[id] = { integrity: metadata.dist.integrity, dependencies };
    for (const dependency of Object.keys(metadata.dependencies ?? {})) {
      const pinned = recorded.packages[dependency];
      if (!pinned) throw new Error(`${id} depends on ${dependency}, which the record does not cover`);
      dependencies[dependency] = pinned;
      visit(dependency, pinned);
    }
  };
  for (const edges of Object.values(recorded.members)) {
    for (const [name, version] of groupsOf(edges, true)) visit(name, version);
  }
  return { members: recorded.members, packages };
}

/** The third-party packages a mix needs: runtime for every member, build-time for source members. */
function neededThirdParty(mix, thirdParty) {
  const needed = new Set();
  const visit = (name, version) => {
    const id = `${name}@${version}`;
    if (needed.has(id)) return;
    needed.add(id);
    for (const [dependency, pinned] of Object.entries(thirdParty.packages[id].dependencies)) {
      visit(dependency, pinned);
    }
  };
  for (const member of MEMBERS) {
    for (const [name, version] of groupsOf(thirdParty.members[member.pkg], mix.source.has(member.name))) {
      visit(name, version);
    }
  }
  return [...needed].sort();
}

// ---------------------------------------------------------------------------------------
// The build service, reduced to its essentials: build from the recorded commit, never
// from a working folder; name the content; keep the tarball in a store.
// ---------------------------------------------------------------------------------------

function pack(member, version) {
  const directory = temporary(member.name);
  const archive = execFileSync("git", ["archive", "--format=tar", member.commit], {
    cwd: member.origin,
    maxBuffer: 64 * 1024 * 1024,
  });
  execFileSync("tar", ["-x", "-C", directory], { input: archive });

  // The version is a name for the content. It is stamped in when the package is packed.
  const manifestPath = join(directory, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.version = version;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const destination = temporary(`${member.name}-packed`);
  pnpm(["pack", "--pack-destination", destination], directory);
  return join(destination, readdirSync(destination).find((entry) => entry.endsWith(".tgz")));
}

/** A hash over the package's files, with the version field left out. */
function digestOf(tarball) {
  const directory = temporary("unpacked");
  run("tar", ["-xzf", tarball, "-C", directory]);
  const hash = createHash("sha256");
  for (const file of listFiles(directory).sort()) {
    let bytes = readFileSync(join(directory, file));
    if (file === join("package", "package.json")) {
      const manifest = JSON.parse(bytes.toString("utf8"));
      delete manifest.version;
      bytes = Buffer.from(JSON.stringify(manifest));
    }
    hash.update(file).update("\0").update(bytes).update("\0");
  }
  return hash.digest("hex");
}

function build(member) {
  // The digest ignores the version, so it can be taken from a pack under the declared one.
  const digest = digestOf(pack(member, member.declared));
  const version = member.stable ? member.declared : `${member.declared}-dev.${digest.slice(0, 7)}`;
  const first = pack(member, version);
  const second = pack(member, version); // what a rebuild after eviction would produce
  const tarball = join(WORK, "store", `${member.pkg.replace("@", "").replace("/", "-")}-${version}.tgz`);
  mkdirSync(dirname(tarball), { recursive: true });
  cpSync(first, tarball);
  return {
    digest,
    version,
    integrity: sha512(first),
    tarball,
    rebuildIsIdentical: sha512(first) === sha512(second),
    digestIgnoresVersion: digestOf(first) === digest,
  };
}

// ---------------------------------------------------------------------------------------
// The generated workspace root: the only thing that differs between mixes
// ---------------------------------------------------------------------------------------

function generateWorkspace(mix, thirdParty, { directory = mix.name, pinInternal = true, pinThirdParty = true } = {}) {
  const root = join(WORK, "workspaces", directory);
  mkdirSync(root, { recursive: true });
  const isSource = (member) => mix.source.has(member.name);
  const pathTo = (target) => (PATHS === "absolute" ? target : `./${relative(root, target)}`);
  const tarballOf = (member) => `file:${pathTo(member.artifact.tarball)}`;

  // Source members are cloned at the recorded commit. Packaged members are not on disk.
  for (const member of MEMBERS.filter(isSource)) {
    git(["clone", "--quiet", member.origin, join(root, member.name)], WORK);
    git(["checkout", "--quiet", "--detach", member.commit], join(root, member.name));
  }

  // The root depends on every member, so each is reachable from the workspace root.
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify(
      {
        name: "polygit-workspace-root",
        private: true,
        dependencies: Object.fromEntries(
          MEMBERS.map((member) => [member.pkg, isSource(member) ? "workspace:*" : tarballOf(member)]),
        ),
      },
      null,
      2,
    )}\n`,
  );

  // Overrides pin every name for every dependent, wherever it sits in the graph.
  const overrides = {};
  if (pinInternal) {
    // One copy of each internal package: pinned by name, to the checkout or to the tarball.
    for (const member of MEMBERS) {
      overrides[member.pkg] = !isSource(member)
        ? tarballOf(member)
        : SOURCE_PIN === "workspace"
          ? "workspace:*"
          : `link:${pathTo(join(root, member.name))}`;
    }
  }
  if (pinThirdParty) {
    // Third-party: pinned per dependent, because two dependents may be recorded with
    // different versions of the same package.
    for (const [pkg, edges] of Object.entries(thirdParty.members)) {
      for (const [name, version] of groupsOf(edges, true)) overrides[`${pkg}>${name}`] = version;
    }
    for (const [id, entry] of Object.entries(thirdParty.packages)) {
      for (const [name, version] of Object.entries(entry.dependencies)) overrides[`${id}>${name}`] = version;
    }
  }

  const sources = MEMBERS.filter(isSource).map((member) => `  - ${JSON.stringify(member.name)}`);
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    [
      "# Generated from the polycommit. Not committed anywhere.",
      sources.length ? "packages:" : "packages: []",
      ...sources,
      Object.keys(overrides).length ? "overrides:" : "overrides: {}",
      ...Object.entries(overrides).map(([name, pin]) => `  ${JSON.stringify(name)}: ${JSON.stringify(pin)}`),
      "",
    ].join("\n"),
  );

  // Internal names must never be looked up in a registry. Pointing their scope at a
  // dead address turns any such lookup into a failed install.
  writeFileSync(
    join(root, ".npmrc"),
    [
      "@poly:registry=http://127.0.0.1:1/",
      "fetch-retries=1",
      "fetch-retry-mintimeout=100",
      "fetch-retry-maxtimeout=200",
      "",
    ].join("\n"),
  );
  return root;
}

function install(root, extra = []) {
  const started = Date.now();
  pnpm(["install", "--store-dir", join(WORK, "pnpm-store"), ...extra], root);
  return Date.now() - started;
}

function report(root) {
  const snippet = 'import { report } from "@poly/a"; console.log(JSON.stringify(report()));';
  return JSON.parse(run("node", ["--input-type=module", "--eval", snippet], { cwd: root }));
}

/** Third-party packages actually on disk, as `name@version`, read from pnpm's virtual store. */
function installedThirdParty(root) {
  return readdirSync(join(root, "node_modules", ".pnpm"))
    .filter((entry) => entry.lastIndexOf("@") > 0 && !entry.startsWith("@poly+"))
    .map((entry) => entry.split("_")[0].replaceAll("+", "/"))
    .sort();
}

// ---------------------------------------------------------------------------------------
// Checks for one mix
// ---------------------------------------------------------------------------------------

function verify(mix, root, thirdParty) {
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  const realRoot = realpathSync(root);
  const seen = report(root);
  const isSource = (member) => mix.source.has(member.name);

  check(
    "one copy of @poly/c",
    seen.oneCopyOfC && seen.where.cSeenByA === seen.where.cSeenByB,
    `${seen.where.cSeenByA} vs ${seen.where.cSeenByB}`,
  );

  const where = { a: seen.where.a, b: seen.where.b, c: seen.where.cSeenByA };
  for (const member of MEMBERS) {
    const file = fileURLToPath(where[member.name]);
    const expected = isSource(member)
      ? file === join(realRoot, member.name, "index.js")
      : file.startsWith(join(realRoot, "node_modules", ".pnpm") + sep);
    check(`${member.pkg} comes from ${isSource(member) ? "its checkout" : "its package"}`, expected, file);
    if (!isSource(member)) {
      check(`${member.pkg} has no source on disk`, !existsSync(join(root, member.name)));
    }
  }

  // Each member sees exactly the version recorded for it, including two members that
  // are recorded with different versions of the same package.
  const expectedSeen = Object.fromEntries(
    Object.entries(thirdParty.members).flatMap(([pkg, edges]) =>
      groupsOf(edges, false).map(([name, version]) => [`${pkg}>${name}`, version]),
    ),
  );
  check(
    "each member sees the third-party versions recorded for it",
    JSON.stringify(seen.thirdParty) === JSON.stringify(expectedSeen) && seen.chalkLoads,
    JSON.stringify(seen.thirdParty),
  );

  // A source member also brings what it needs to build; a packaged one does not.
  const needed = neededThirdParty(mix, thirdParty);
  const installed = installedThirdParty(root);
  check(
    "installed third-party packages are exactly the needed part of the record",
    JSON.stringify(installed) === JSON.stringify(needed),
    `installed: ${installed.join(", ")}\nneeded:    ${needed.join(", ")}`,
  );

  const lock = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
  const expectedIntegrity = [
    ...needed.map((id) => thirdParty.packages[id].integrity),
    ...MEMBERS.filter((member) => !isSource(member)).map((member) => member.artifact.integrity),
  ];
  check(
    "the lockfile carries the recorded checksums",
    expectedIntegrity.every((integrity) => lock.includes(integrity)),
  );
  check("the lockfile holds no absolute path", PATHS === "absolute" || !lock.includes(WORK));

  // The generated root and pnpm's lockfile must agree, and reinstalling must not need
  // the network: delete everything installed and install again, frozen and offline.
  for (const directory of [root, ...MEMBERS.filter(isSource).map((member) => join(root, member.name))]) {
    rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  }
  let reinstalled = "";
  try {
    install(root, ["--frozen-lockfile", "--offline"]);
    reinstalled = JSON.stringify(report(root)) === JSON.stringify(seen) ? "" : "report changed";
  } catch (error) {
    reinstalled = String(error.message).split("\n").slice(-3).join(" ");
  }
  check("frozen, offline reinstall gives the same result", reinstalled === "", reinstalled);

  return { checks, output: seen.output, lockHash: createHash("sha256").update(lock).digest("hex") };
}

// ---------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
console.log(
  `pnpm ${pnpm(["--version"], WORK)}, node ${process.version}, ` +
    `source members pinned by "${SOURCE_PIN}", ${PATHS} paths`,
);
console.log(`work directory: ${WORK}\n`);

createOrigins();
const thirdParty = recordThirdParty();
console.log(`Recorded third-party packages: ${Object.keys(thirdParty.packages).sort().join(", ")}\n`);

console.log("Artifacts (built from the recorded commits):");
let failures = 0;
for (const member of MEMBERS) {
  member.artifact = build(member);
  const { version, digest, rebuildIsIdentical, digestIgnoresVersion } = member.artifact;
  if (!rebuildIsIdentical || !digestIgnoresVersion) failures++;
  console.log(
    `  ${member.pkg}@${version}  digest ${digest.slice(0, 12)}  ` +
      `rebuild identical: ${rebuildIsIdentical ? "yes" : "NO"}  ` +
      `digest ignores version: ${digestIgnoresVersion ? "yes" : "NO"}`,
  );
}

const mixes = [];
for (let bits = 0; bits < 2 ** MEMBERS.length; bits++) {
  const source = MEMBERS.filter((_, index) => bits & (1 << index)).map((member) => member.name);
  mixes.push({ name: `source-${source.join("") || "none"}`, source: new Set(source) });
}

console.log("\nMixes:");
const results = [];
for (const mix of mixes) {
  const root = generateWorkspace(mix, thirdParty);
  const result = { mix: mix.name, source: [...mix.source] };
  try {
    result.installMs = install(root);
    Object.assign(result, verify(mix, root, thirdParty));
  } catch (error) {
    result.error = error.message;
  }
  results.push(result);
  const failed = result.error ? ["install"] : result.checks.filter((entry) => !entry.ok).map((entry) => entry.name);
  failures += failed.length;
  console.log(
    `  ${mix.name.padEnd(12)} ${failed.length ? "FAIL" : "ok  "}  ` +
      (result.error ? "" : `${String(result.installMs).padStart(5)} ms  ${result.checks.length} checks`),
  );
  for (const name of failed) {
    const detail = result.error ?? result.checks.find((entry) => entry.name === name).detail;
    console.log(`      ✗ ${name}${detail ? `\n        ${detail.split("\n").join("\n        ")}` : ""}`);
  }
}

const outputs = new Set(results.map((result) => result.output));
const lockfiles = new Set(results.map((result) => result.lockHash));
const sameOutput = outputs.size === 1 && !outputs.has(undefined);
if (!sameOutput) failures++;
console.log(`\nSame program output in every mix: ${sameOutput ? "yes" : "NO"}  ${[...outputs].join(" | ")}`);
console.log(`Distinct lockfiles across the ${mixes.length} mixes: ${lockfiles.size}`);

// Controls: take a pin away and see that the result changes. They show the pins do the work.
console.log("\nControls:");
const allSource = mixes.at(-1);
try {
  const root = generateWorkspace(allSource, thirdParty, { directory: "control-no-third-party-pins", pinThirdParty: false });
  install(root);
  const drifted = installedThirdParty(root).filter((id) => !thirdParty.packages[id]);
  if (!drifted.length) failures++;
  console.log(
    `  without third-party pins: ${drifted.length ? `drifts, as expected (${drifted.join(", ")})` : "NO DRIFT, unexpected"}`,
  );
} catch (error) {
  failures++;
  console.log(`  without third-party pins: UNEXPECTED ERROR\n${error.message}`);
}

const packagedB = mixes.find((mix) => mix.name === "source-ac");
let lookedUp = "";
try {
  install(generateWorkspace(packagedB, thirdParty, { directory: "control-no-internal-pins", pinInternal: false }));
} catch (error) {
  lookedUp = /127\.0\.0\.1:1\/@poly/.test(error.message) ? "registry" : "other";
}
if (lookedUp !== "registry") failures++;
console.log(
  `  without internal pins: ` +
    (lookedUp === "registry"
      ? "pnpm looks the internal names up in a registry and the install fails, as expected"
      : `UNEXPECTED (${lookedUp || "install succeeded"})`),
);

writeFileSync(
  join(WORK, "result.json"),
  `${JSON.stringify({ pnpm: pnpm(["--version"], WORK), sourcePin: SOURCE_PIN, paths: PATHS, thirdParty, members: MEMBERS, results }, null, 2)}\n`,
);
console.log(`\n${failures ? `${failures} FAILURE(S)` : "All checks passed"}. Details: ${join(WORK, "result.json")}`);
process.exitCode = failures ? 1 : 0;
