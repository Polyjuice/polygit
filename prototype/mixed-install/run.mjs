#!/usr/bin/env node
// Prototype: materialize one polycommit in every mix of source and package with pnpm,
// and check that every mix resolves the same way.
//
//   node run.mjs [--work <dir>] [--source-pin link|workspace] [--paths relative|absolute]
//
// PNPM_CMD chooses the pnpm to drive, e.g. PNPM_CMD="npx -y pnpm@12.29.0".
// Nothing outside --work is written. The only network use is the public npm registry,
// for the third-party packages listed in recorded-third-party.json.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createLab, edgesOf, parseArguments, sha512 } from "../lib/polyrepo.mjs";

const USAGE = "Usage: node run.mjs [--work <dir>] [--source-pin link|workspace] [--paths relative|absolute]";
const options = parseArguments(process.argv.slice(2), USAGE);
const WORK = resolve(options.work ?? join(tmpdir(), "pgit-mixed-install"));

/** The members of the polyrepo. `stable` marks one whose content already has a stable version. */
const MEMBERS = [
  { name: "a", pkg: "@poly/a", stable: false },
  { name: "b", pkg: "@poly/b", stable: false },
  { name: "c", pkg: "@poly/c", stable: true },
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

// ---------------------------------------------------------------------------------------
// The build service, reduced to its essentials: build from the recorded commit, never
// from a working folder; name the content; keep the tarball in a store. These members
// need no build step, so building is packing.
// ---------------------------------------------------------------------------------------

function build(member) {
  // The digest ignores the version, so it can be taken from a pack under the declared one.
  const digest = lab.digestOf(lab.pack(lab.exportCommit(member), member.declared));
  const version = lab.versionFor(member, digest);
  const first = lab.pack(lab.exportCommit(member), version);
  const second = lab.pack(lab.exportCommit(member), version); // a rebuild after eviction
  return {
    digest,
    version,
    integrity: sha512(first),
    tarball: lab.store(member, first, version),
    rebuildIsIdentical: sha512(first) === sha512(second),
    digestIgnoresVersion: lab.digestOf(first) === digest,
  };
}

function report(root) {
  const snippet = 'import { report } from "@poly/a"; console.log(JSON.stringify(report()));';
  return JSON.parse(lab.run("node", ["--input-type=module", "--eval", snippet], { cwd: root }));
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
      edgesOf(edges, false).map(([name, version]) => [`${pkg}>${name}`, version]),
    ),
  );
  check(
    "each member sees the third-party versions recorded for it",
    JSON.stringify(seen.thirdParty) === JSON.stringify(expectedSeen) && seen.chalkLoads,
    JSON.stringify(seen.thirdParty),
  );

  // A source member also brings what it needs to build; a packaged one does not.
  const needed = lab.neededThirdParty(mix, thirdParty);
  const installed = lab.installedThirdParty(root);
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
  check("the lockfile holds no absolute path", lab.paths === "absolute" || !lock.includes(WORK));

  // The generated root and pnpm's lockfile must agree, and reinstalling must not need
  // the network: delete everything installed and install again, frozen and offline.
  for (const directory of [root, ...MEMBERS.filter(isSource).map((member) => join(root, member.name))]) {
    rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  }
  let reinstalled = "";
  try {
    lab.install(root, ["--frozen-lockfile", "--offline"]);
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

console.log(
  `pnpm ${lab.pnpm(["--version"], WORK)}, node ${process.version}, ` +
    `source members pinned by "${lab.sourcePin}", ${lab.paths} paths`,
);
console.log(`work directory: ${WORK}\n`);

lab.createOrigins();
const thirdParty = lab.recordThirdParty();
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

const mixes = lab.mixes();
console.log("\nMixes:");
const results = [];
for (const mix of mixes) {
  const root = lab.generateWorkspace(mix, thirdParty);
  const result = { mix: mix.name, source: [...mix.source] };
  try {
    result.installMs = lab.install(root);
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
  const root = lab.generateWorkspace(allSource, thirdParty, { directory: "control-no-third-party-pins", pinThirdParty: false });
  lab.install(root);
  const drifted = lab.installedThirdParty(root).filter((id) => !thirdParty.packages[id]);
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
  lab.install(lab.generateWorkspace(packagedB, thirdParty, { directory: "control-no-internal-pins", pinInternal: false }));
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
  `${JSON.stringify({ pnpm: lab.pnpm(["--version"], WORK), sourcePin: lab.sourcePin, paths: lab.paths, thirdParty, members: MEMBERS, results }, null, 2)}\n`,
);
console.log(`\n${failures ? `${failures} FAILURE(S)` : "All checks passed"}. Details: ${join(WORK, "result.json")}`);
process.exitCode = failures ? 1 : 0;
