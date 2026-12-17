#!/usr/bin/env node
// Prototype: a push that broke a branch is reverted, on real git repositories. Checks the
// git behaviour that the design in channels.spec.md rests on: that a revert in the
// meta-repository alone does not hold, that git merges later work without a conflict
// while the reverted change stays gone, that reopening brings it back, and that a
// rejection stops its author.
//
//   node run.mjs [--work <dir>]
//
// It needs git and nothing else. Nothing outside --work is written, and no network is used.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArguments } from "../lib/polyrepo.mjs";
import { createPolyrepo, Refused } from "./engine.mjs";

const options = parseArguments(process.argv.slice(2), "Usage: node run.mjs [--work <dir>]");
const WORK = resolve(options.work ?? join(tmpdir(), "pgit-reverts"));
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });

/** Three members. The app needs names that the library provides; that is the whole test. */
const MEMBERS = {
  lib: { "names.txt": "greet\nshout\n", "notes.txt": "Notes of lib.\n", "extra.txt": "Extra of lib.\n" },
  app: { "needs.txt": "greet\n", "main.txt": "The app.\n" },
  docs: { "guide.txt": "How to greet.\n" },
};
const passes = (read) => {
  const provided = read("lib", "names.txt").split("\n");
  return read("app", "needs.txt").split("\n").filter(Boolean).every((name) => provided.includes(name));
};
const fresh = (name) => createPolyrepo({ work: join(WORK, name), members: MEMBERS, passes });

// ---------------------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------------------

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${!ok && detail ? `\n        ${String(detail).split("\n").join("\n        ")}` : ""}`);
  return Boolean(ok);
}
const short = (commit) => commit?.slice(0, 7);

/** Run something that pgit should refuse, and say in which way it was refused. */
function refusal(action) {
  try {
    action();
  } catch (error) {
    if (error instanceof Refused) return error;
    throw error;
  }
  return { kind: "not refused", message: "it ran" };
}

const more = (line) => (text) => `${text}${line}\n`;
const firstLine = (text) => text.split("\n")[0];

/** The change that breaks the branch: the library renames a name that the app needs. */
function pushBreakingChange(workspace) {
  const commit = workspace.commit("lib", "names.txt", (text) => text.replace("greet", "hello"), "Rename greet to hello");
  return { push: workspace.run("push").pushed, commit };
}

// ---------------------------------------------------------------------------------------
// 1. Control: a revert in the meta-repository alone
// ---------------------------------------------------------------------------------------

console.log(`${execFileSync("git", ["--version"], { encoding: "utf8" }).trim()}, node ${process.version}`);
console.log(`work directory: ${WORK}\n`);
console.log("1. Control: a revert that only the meta-repository knows of");
{
  const polyrepo = fresh("1-meta-only");
  const ann = polyrepo.workspace("ann", "ann");
  const ben = polyrepo.workspace("ben", "ben");
  const broken = pushBreakingChange(ann);
  check("the push breaks the branch", !polyrepo.look().passes);
  ann.commit("lib", "notes.txt", more("More notes."), "More notes"); // ann goes on, on top of her change
  ben.commit("lib", "extra.txt", more("More extra."), "More extra"); // ben never had her change

  polyrepo.revertInTheMetaRepositoryOnly(broken.push);
  check("after it the branch passes, and the member's own branch still holds the change", polyrepo.look().passes);

  const refused = refusal(() => ben.run("push"));
  check("a push from before the change is refused by the member's origin", refused.kind === "origin", refused.message);
  console.log(`        ${refused.message}`);

  ann.run("push");
  const after = polyrepo.look();
  check(
    "the author's next push brings the reverted change back, and the branch is broken again",
    firstLine(after.file("lib", "names.txt")) === "hello" && !after.passes,
    `names.txt begins with ${firstLine(after.file("lib", "names.txt"))}, passes: ${after.passes}`,
  );
}

// ---------------------------------------------------------------------------------------
// 2. The revert as designed, and what happens to everyone afterwards
// ---------------------------------------------------------------------------------------

console.log("\n2. A revert made in the members");
{
  const polyrepo = fresh("2-revert");
  const ann = polyrepo.workspace("ann-1", "ann");
  const annElsewhere = polyrepo.workspace("ann-2", "ann");
  const ben = polyrepo.workspace("ben", "ben");
  const cia = polyrepo.workspace("cia", "cia");
  const dan = polyrepo.workspace("dan", "dan");

  const broken = pushBreakingChange(ann);
  ben.run("pull"); // ben and dan follow the hot tip and get the change
  dan.run("pull");
  ann.commit("lib", "notes.txt", more("More notes."), "More notes"); // on top of her own change, same member
  ben.commit("lib", "extra.txt", more("More extra."), "More extra"); // on top of ann's change, same member
  dan.commit("app", "main.txt", more("More app."), "More app"); // with ann's change in the workspace, another member
  cia.commit("docs", "guide.txt", more("More guide."), "More guide"); // cia never had the change

  const report = polyrepo.ci();
  check("CI names the push and its author, and says how to revert it", report.failed === broken.push && report.author === "ann" && report.toRevert === `pgit revert ${short(broken.push)}`, JSON.stringify(report));
  const failing = ann.run("status");
  check("a push that failed and is not reverted does not stop its author; status shows it as failed", failing.unfinished[0]?.state === "failed", JSON.stringify(failing));

  console.log("  ben, who is not the author, reverts it:");
  const benBefore = JSON.stringify(ben.heads());
  const revert = ben.run("revert", broken.push);
  check("the revert changes nothing in the workspace it is made from", JSON.stringify(ben.heads()) === benBefore);
  let seen = polyrepo.look();
  check("the branch passes again", seen.passes && firstLine(seen.file("lib", "names.txt")) === "greet");
  check("no commit is lost: the reverted commit is still in the member's history", seen.contains("lib", broken.commit));
  const tested = polyrepo.ci();
  check("CI tests the revert like any push, and the cold tip moves to it", tested.passed === revert.polycommit && polyrepo.look().cold === revert.polycommit);
  check("the author is sent a message", existsSync(join(WORK, "2-revert", "messages", "ann.txt")));

  console.log("  control, what git does with the author's later work when nothing stops the push:");
  ann.inside.here.fetch();
  const silent = ann.inside.commands.push({ check: false, dryRun: true });
  const mergedNames = firstLine(ann.show("lib", silent.merged.lib, "names.txt"));
  const mergedNotes = ann.show("lib", silent.merged.lib, "notes.txt");
  check(
    "it merges without a conflict: the later work stays, and the change it was made on is gone",
    mergedNames === "greet" && mergedNotes.includes("More notes."),
    `names.txt begins with ${mergedNames}`,
  );

  console.log("  the author:");
  const stopped = refusal(() => ann.run("status"));
  check("pgit runs no command for her, and shows the rejection", stopped.kind === "rejection" && stopped.message.includes(short(broken.push)) && stopped.message.includes("ben"), stopped.message);
  console.log(`        ${stopped.message}`);
  check("in her other workspace as well", refusal(() => annElsewhere.run("pull")).kind === "rejection");
  check("nobody else is stopped", Array.isArray(ben.run("status").unfinished));

  const postponed = ann.run("postpone");
  check("pgit postpone shows the rejection again", postponed.postponed && postponed.shown[0].push === broken.push);
  const once = ann.run("status");
  check("then one command runs; status shows the push as reverted", once.unfinished[0]?.state === "reverted", JSON.stringify(once));
  check("and the next one is stopped again", refusal(() => ann.run("status")).kind === "rejection");
  check("a postponement in one workspace does not count in another", (ann.run("postpone"), refusal(() => annElsewhere.run("status")).kind === "rejection"));
  let unknown = "";
  try {
    ann.run("nonsense");
  } catch (error) {
    unknown = error.message;
  }
  check("a command that does not exist uses up no postponement", unknown.includes("no command") && Array.isArray(ann.run("status").unfinished));
  ann.run("postpone");
  const stillStopped = refusal(() => ann.run("push"));
  check("postponing does not let her later work through: that push is stopped", stillStopped.kind === "builds-on-reverted", stillStopped.message);
  console.log(`        ${stillStopped.message}`);

  console.log("  everyone else:");
  const benStopped = refusal(() => ben.run("push"));
  check("ben's work on top of the change, in the same member, is stopped", benStopped.kind === "builds-on-reverted", benStopped.message);
  const danStopped = refusal(() => dan.run("push"));
  check("dan's work in another member, made with the change in his workspace, is stopped", danStopped.kind === "builds-on-reverted", danStopped.message);
  for (const workspace of [ben, dan]) {
    workspace.run("pull");
    workspace.run("push");
  }
  check("once they have taken the revert in, their pushes go through", firstLine(ben.file("lib", "names.txt")) === "greet" && polyrepo.look().file("lib", "extra.txt").includes("More extra."));
  cia.run("push");
  seen = polyrepo.look();
  check("cia, who never had the change, pushes without being stopped", seen.file("docs", "guide.txt").includes("More guide.") && seen.passes);

  console.log("  the author reopens the push:");
  ann.run("reopen", broken.push);
  check(
    "the change is back in her workspace, with her later work, and nothing is pushed",
    firstLine(ann.file("lib", "names.txt")) === "hello" && ann.file("lib", "notes.txt").includes("More notes.") && firstLine(polyrepo.look().file("lib", "names.txt")) === "greet",
  );
  const reopened = ann.run("status");
  check("that ends the rejection: pgit runs commands for her again, in every workspace", Array.isArray(reopened.unfinished) && Array.isArray(annElsewhere.run("status").unfinished));
  check("status lists the push as reopened, in her other workspace too", reopened.reopened.includes(broken.push) && annElsewhere.run("status").reopened.includes(broken.push));
  const listed = cia.run("reverted");
  check("anyone can list it as reverted and not back on the branch", listed.length === 1 && listed[0].push === broken.push && listed[0].state === "reopened" && listed[0].author === "ann", JSON.stringify(listed));

  seen = polyrepo.look();
  const again = seen.git("lib", ["merge-tree", "--write-tree", seen.state.members.lib, broken.commit], { status: true });
  check(
    "control: merging the original commit again brings nothing back",
    again.status === 0 && again.out === seen.git("lib", ["rev-parse", `${seen.state.members.lib}^{tree}`]),
  );

  ann.commit("app", "needs.txt", (text) => text.replace("greet", "hello"), "Use hello"); // the repair
  const repaired = ann.run("push");
  seen = polyrepo.look();
  check("one push sends the change and its repair, and the branch passes", repaired.bringsBack?.includes(broken.push) && seen.passes && firstLine(seen.file("lib", "names.txt")) === "hello", JSON.stringify(repaired.bringsBack));
  check("everyone's work is in it", seen.file("lib", "extra.txt").includes("More extra.") && seen.file("lib", "notes.txt").includes("More notes.") && seen.file("app", "main.txt").includes("More app.") && seen.file("docs", "guide.txt").includes("More guide."));
  polyrepo.ci();
  const finished = ann.run("status");
  check("when the cold tip has reached it, nothing is left unfinished or listed", polyrepo.look().cold === repaired.pushed && !finished.unfinished.length && !finished.reopened.length && !cia.run("reverted").length, JSON.stringify(finished));
  check("no commit was lost on the way", polyrepo.look().contains("lib", broken.commit));
}

// ---------------------------------------------------------------------------------------
// 3. A reopened push that is pushed without a repair, and CI reverting by itself
// ---------------------------------------------------------------------------------------

console.log("\n3. Reopened and pushed again without a repair, on a branch where CI reverts by itself");
{
  const polyrepo = fresh("3-again");
  const ann = polyrepo.workspace("ann", "ann");
  const ben = polyrepo.workspace("ben", "ben");
  const broken = pushBreakingChange(ann);
  polyrepo.ci();
  ben.run("revert", broken.push);
  polyrepo.ci();
  ann.run("reopen", broken.push);
  const second = ann.run("push").pushed;
  check("the unrepaired change is on the branch again, which is broken", !polyrepo.look().passes);

  const report = polyrepo.ci({ revertsByItself: true });
  check("a clear case: CI reverts the push itself", report.failed === second && report.revertedBy === "ci", JSON.stringify(report));
  check("the branch passes", polyrepo.look().passes);
  const stopped = refusal(() => ann.run("status"));
  check("the author has a new rejection, for the second push", stopped.kind === "rejection" && stopped.rejections[0].push === second && stopped.rejections[0].revertedBy === "ci", stopped.message);

  ann.run("abandon", second);
  check("pgit abandon ends it, and the push is no longer listed", Array.isArray(ann.run("status").unfinished) && !ben.run("reverted").length);
  ann.commit("app", "main.txt", more("More app."), "More app");
  const held = refusal(() => ann.run("push"));
  check("her workspace still holds the abandoned change, so her next push is stopped", held.kind === "builds-on-reverted", held.message);
  const pulled = ann.run("pull");
  check("a pull takes the revert in, and says so", pulled.says.some((line) => line.includes(short(second))) && firstLine(ann.file("lib", "names.txt")) === "greet", pulled.says.join("; "));
  ann.run("push");
  check("then the push goes through, without the abandoned change", polyrepo.look().passes && polyrepo.look().file("app", "main.txt").includes("More app."));

  ann.run("reopen", second);
  const listed = ben.run("reverted");
  check("an abandoned push can still be reopened later", firstLine(ann.file("lib", "names.txt")) === "hello" && listed[0]?.push === second && listed[0]?.state === "reopened", JSON.stringify(listed));
}

// ---------------------------------------------------------------------------------------
// 4. The cold tip, and a case that is not clear
// ---------------------------------------------------------------------------------------

console.log("\n4. A good push, the breaking push and another push, before CI runs");
{
  const polyrepo = fresh("4-cold");
  const ann = polyrepo.workspace("ann", "ann");
  const ben = polyrepo.workspace("ben", "ben");
  const cia = polyrepo.workspace("cia", "cia");
  cia.commit("docs", "guide.txt", more("More guide."), "More guide");
  const good = cia.run("push").pushed;
  const broken = pushBreakingChange(ann);
  ben.commit("lib", "extra.txt", more("More extra."), "More extra");
  const later = ben.run("push").pushed;

  const report = polyrepo.ci({ revertsByItself: true });
  check("CI names the first push that fails, not the newest", report.failed === broken.push, JSON.stringify(report));
  check("the cold tip moves up to the last good push before it", report.cold === good && polyrepo.look().cold === good);
  check("it is not a clear case, so CI does not revert: a later push changed the same member", report.notReverted?.includes("later push") && !report.revertedBy, JSON.stringify(report));
  check(
    "status: the good push is finished, the breaking one failed, the later one is not yet tested",
    !cia.run("status").unfinished.length && ann.run("status").unfinished[0].state === "failed" && ben.run("status").unfinished[0].state === "not yet tested" && ben.run("status").unfinished[0].push === later,
  );
  cia.run("revert", broken.push);
  const seen = polyrepo.look();
  check("a person reverts it; the later push's work stays", seen.passes && seen.file("lib", "extra.txt").includes("More extra.") && firstLine(seen.file("lib", "names.txt")) === "greet");
  polyrepo.ci();
  check("and the cold tip reaches the hot tip", polyrepo.look().cold === polyrepo.look().hot);
}

// ---------------------------------------------------------------------------------------
// 5. A revert that conflicts
// ---------------------------------------------------------------------------------------

console.log("\n5. A later push changed the same line");
{
  const polyrepo = fresh("5-conflict");
  const ann = polyrepo.workspace("ann", "ann");
  const ben = polyrepo.workspace("ben", "ben");
  const cia = polyrepo.workspace("cia", "cia");
  const broken = pushBreakingChange(ann);
  ben.run("pull");
  ben.commit("lib", "names.txt", (text) => text.replace("hello", "hi"), "Rename again");
  ben.run("push");
  const before = polyrepo.look().hot;
  const conflict = refusal(() => cia.run("revert", broken.push));
  check("the revert is stopped, and nothing is pushed", conflict.kind === "conflict" && polyrepo.look().hot === before, conflict.message);
  console.log(`        ${conflict.message}`);
}

// ---------------------------------------------------------------------------------------
// 6. A push that changed several members
// ---------------------------------------------------------------------------------------

console.log("\n6. A push that changed two members");
{
  const polyrepo = fresh("6-several");
  const ann = polyrepo.workspace("ann", "ann");
  const ben = polyrepo.workspace("ben", "ben");
  ann.commit("docs", "guide.txt", (text) => text.replace("greet", "hello"), "The guide says hello");
  const broken = pushBreakingChange(ann);
  const revert = ben.run("revert", broken.push);
  const seen = polyrepo.look();
  const record = seen.state.push.reverts;
  check(
    "one revert undoes it in both, as one polycommit",
    seen.hot === revert.polycommit && Object.keys(record.members).sort().join() === "docs,lib" && firstLine(seen.file("lib", "names.txt")) === "greet" && seen.file("docs", "guide.txt") === "How to greet.",
    JSON.stringify(record.members),
  );
  check("the polycommit records the push, its author and the commits it undid", record.push === broken.push && record.by === "ann" && record.members.lib.undone.includes(broken.commit));
}

console.log(`\n${failures ? `${failures} FAILURE(S)` : `All ${checks} checks passed`}.`);
process.exitCode = failures ? 1 : 0;
