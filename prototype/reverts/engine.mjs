// What pgit would do around a push that broke a branch, reduced to its essentials and run
// on real git repositories: push with the per-member merge, revert, reopen, abandon, the
// stop that a rejection puts on its author, and a CI that moves the cold tip.
// The rules are in channels.spec.md.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Commands that pgit runs for a developer who has a rejection. */
const DEAL_WITH_IT = ["reopen", "abandon", "postpone"];

/** A command that pgit refuses to run, with what the developer is shown. */
export class Refused extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.kind = kind; // "rejection" | "builds-on-reverted" | "conflict" | "origin"
    Object.assign(this, details);
  }
}

/**
 * @param work     directory to build everything in
 * @param members  { name: { file: content } }: the member repositories and their first files
 * @param passes   (read) => boolean: the test of a polycommit; read(member, file) gives a file's text
 */
export function createPolyrepo({ work, members, passes }) {
  const names = Object.keys(members);
  const originOf = (name) => join(work, "origins", `${name}.git`);
  let clock = Date.parse("2026-01-01T00:00:00Z");

  // Every git call has an explicit identity and date, and none of the user's configuration.
  function git(cwd, who, gitArguments, settings = {}) {
    clock += 1000;
    const date = new Date(clock).toISOString();
    const result = spawnSync("git", gitArguments, {
      cwd,
      encoding: "utf8",
      input: settings.input,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: `${who}@example.invalid`,
        GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: `${who}@example.invalid`,
        GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
        GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_TERMINAL_PROMPT: "0",
      },
    });
    if (settings.status) return { status: result.status, out: result.stdout.trim(), err: result.stderr.trim() };
    if (result.status !== 0) {
      throw new Error(`git ${gitArguments.join(" ")}\n  in ${cwd}\n${result.stdout}${result.stderr}`.trim());
    }
    return result.stdout.trim();
  }

  const isAncestor = (repo, older, newer) =>
    git(repo, "pgit", ["merge-base", "--is-ancestor", older, newer], { status: true }).status === 0;

  // -------------------------------------------------------------------------------------
  // The origins: one repository per member, and the meta-repository
  // -------------------------------------------------------------------------------------

  mkdirSync(join(work, "origins"), { recursive: true });
  const seedState = { members: {}, push: { by: "setup" } };
  for (const name of [...names, "meta"]) {
    execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", originOf(name)]);
  }
  for (const name of names) {
    const seed = join(work, "seed", name);
    mkdirSync(seed, { recursive: true });
    git(seed, "setup", ["init", "--quiet", "--initial-branch=main"]);
    for (const [file, content] of Object.entries(members[name])) writeFileSync(join(seed, file), content);
    git(seed, "setup", ["add", "--all"]);
    git(seed, "setup", ["commit", "--quiet", "--message", `Start of ${name}`]);
    git(seed, "setup", ["push", "--quiet", originOf(name), "HEAD:refs/heads/main"]);
    seedState.members[name] = git(seed, "setup", ["rev-parse", "HEAD"]);
  }

  /** A place with a clone of every origin: a workspace, or what CI works in. */
  function place(directory, who) {
    const meta = join(directory, ".polygit");
    git(work, who, ["clone", "--quiet", originOf("meta"), meta]);
    for (const name of names) {
      git(work, who, ["clone", "--quiet", originOf(name), join(directory, name)]);
    }
    const here = {
      directory, who, meta,
      repo: (name) => join(directory, name),
      fetch() {
        git(meta, who, ["fetch", "--quiet", "origin", "+refs/heads/*:refs/remotes/origin/*", "+refs/pgit/*:refs/pgit/*"]);
        for (const name of names) git(here.repo(name), who, ["fetch", "--quiet", "origin"]);
      },
      hot: () => git(meta, who, ["rev-parse", "refs/remotes/origin/main"]),
      cold: () => git(meta, who, ["rev-parse", "refs/pgit/cold/main"]),
      stateOf: (polycommit) => JSON.parse(git(meta, who, ["show", `${polycommit}:state.json`])),
      parentOf: (polycommit) => git(meta, who, ["rev-parse", `${polycommit}^`]),
      /** The polycommits after `from` up to `to`, oldest first, each with its state. */
      between(from, to) {
        const listed = git(meta, who, ["rev-list", "--reverse", from ? `${from}..${to}` : to]);
        return listed.split("\n").filter(Boolean).map((polycommit) => ({ polycommit, ...here.stateOf(polycommit) }));
      },
      hasRef: (ref) => git(meta, who, ["rev-parse", "--verify", "--quiet", ref], { status: true }).status === 0,
      /** Record something in the meta-repository under a name of its own. */
      record(ref, value) {
        const blob = git(meta, who, ["hash-object", "-w", "--stdin"], { input: JSON.stringify(value) });
        git(meta, who, ["push", "--quiet", "origin", `+${blob}:${ref}`]);
        git(meta, who, ["update-ref", ref, blob]);
      },
      read: (ref) => JSON.parse(git(meta, who, ["cat-file", "-p", ref])),
      /** A new polycommit on top of the hot tip. The members have to be at their origins already. */
      commitPolycommit(parent, state, message) {
        const blob = git(meta, who, ["hash-object", "-w", "--stdin"], { input: `${JSON.stringify(state, null, 2)}\n` });
        const tree = git(meta, who, ["mktree"], { input: `100644 blob ${blob}\tstate.json\n` });
        const parents = parent ? ["-p", parent] : [];
        const polycommit = git(meta, who, ["commit-tree", tree, ...parents, "-m", message]);
        git(meta, who, ["push", "--quiet", "origin", `${polycommit}:refs/heads/main`]);
        git(meta, who, ["update-ref", "refs/remotes/origin/main", polycommit]);
        return polycommit;
      },
      /** Send member commits to their origins. A member's origin takes only what contains its tip. */
      sendMembers(wanted, hot) {
        for (const name of names) {
          if (wanted[name] === hot[name]) continue;
          const sent = git(here.repo(name), who, ["push", "--quiet", "origin", `${wanted[name]}:refs/heads/main`], { status: true });
          if (sent.status !== 0) {
            throw new Refused("origin", `the origin of ${name} refuses the push: its branch holds commits that the pushed commit does not contain`, { member: name });
          }
        }
      },
    };
    return here;
  }

  const setup = place(join(work, "setup"), "setup");
  const first = setup.commitPolycommit(undefined, seedState, "The first polycommit");
  setup.record(`refs/pgit/tested/${first}`, { by: "setup" });
  git(setup.meta, "setup", ["push", "--quiet", "origin", `${first}:refs/pgit/cold/main`]);

  // -------------------------------------------------------------------------------------
  // What the meta-repository says about reverts
  // -------------------------------------------------------------------------------------

  /**
   * Every reverted push on the branch, oldest first, and what has become of it:
   *   open       reverted, and its author has not dealt with it: a rejection
   *   reopened   its author brought it back into a workspace; it is not on the branch again
   *   abandoned  its author gave it up
   *   back       a later push brought it back onto the branch
   */
  function revertedPushes(here) {
    const history = here.between(undefined, here.hot());
    const back = new Set(history.flatMap((entry) => entry.push.bringsBack ?? []));
    return history
      .filter((entry) => entry.push.reverts)
      .map((entry) => {
        const { push, by, members: undone } = entry.push.reverts;
        const dealt = here.hasRef(`refs/pgit/dealt/${push}`) ? here.read(`refs/pgit/dealt/${push}`) : undefined;
        const state = back.has(push) ? "back" : dealt ? dealt.how : "open";
        return { push, author: by, revertedBy: entry.push.by, why: entry.push.reverts.why, revert: entry.polycommit, members: undone, state };
      });
  }

  const rejectionsOf = (here, developer) =>
    revertedPushes(here).filter((entry) => entry.author === developer && entry.state === "open");

  // -------------------------------------------------------------------------------------
  // Merging two commits of one member, as the table in channels.spec.md says
  // -------------------------------------------------------------------------------------

  /**
   * @returns the commit the member ends up at. A git merge is made without a working
   *          tree, so nothing in a workspace changes.
   */
  function mergeMember(here, name, base, ours, theirs) {
    const repo = here.repo(name);
    if (ours === base) return theirs; // changed on their side, or on neither
    if (theirs === base || theirs === ours) return ours; // changed on our side, or to the same commit
    if (isAncestor(repo, theirs, ours)) return ours; // one contains the other
    if (isAncestor(repo, ours, theirs)) return theirs;
    const merged = git(repo, here.who, ["merge-tree", "--write-tree", theirs, ours], { status: true });
    if (merged.status !== 0) throw new Refused("conflict", `${name} needs a merge that conflicts`, { member: name });
    const tree = merged.out.split("\n")[0];
    return git(repo, here.who, ["commit-tree", tree, "-p", theirs, "-p", ours, "-m", `Merge in ${name}`]);
  }

  // -------------------------------------------------------------------------------------
  // A workspace and its commands
  // -------------------------------------------------------------------------------------

  function workspace(name, developer) {
    const here = place(join(work, "workspaces", name), developer);
    const localFile = join(here.directory, ".polygit-local.json");
    here.fetch();
    const local = { base: here.hot(), postponed: false };
    const save = () => writeFileSync(localFile, `${JSON.stringify(local, null, 2)}\n`);
    save();
    const heads = () => Object.fromEntries(names.map((member) => [member, git(here.repo(member), developer, ["rev-parse", "HEAD"])]));

    /**
     * The reverted changes that this workspace holds without their revert, where it has
     * something to push. Its work was made on top of a change that is no longer there.
     */
    function builtOnReverted(ours, hot) {
      const pushesSomething = names.some((member) => !isAncestor(here.repo(member), ours[member], hot[member]));
      if (!pushesSomething) return [];
      return revertedPushes(here)
        .filter((entry) => entry.state !== "back")
        .filter((entry) => {
          const undone = Object.entries(entry.members);
          const holdsTheChange = undone.some(([member, record]) =>
            record.undone.some((commit) => isAncestor(here.repo(member), commit, ours[member])));
          const holdsTheRevert = undone.every(([member, record]) => isAncestor(here.repo(member), record.with, ours[member]));
          return holdsTheChange && !holdsTheRevert;
        });
    }

    const commands = {
      /**
       * Every push goes to the hot tip. The workspace is merged with it member by member,
       * without changing the workspace.
       * @param check  false leaves the stop out. Used as a control, to see what git alone does.
       */
      push({ check = true, dryRun = false } = {}) {
        const tip = here.hot();
        const hot = here.stateOf(tip).members;
        const base = here.stateOf(local.base).members;
        const ours = heads();
        if (check) {
          const reverted = builtOnReverted(ours, hot);
          if (reverted.length) {
            throw new Refused("builds-on-reverted", `this push builds on push ${reverted[0].push.slice(0, 7)}, which was reverted`, { reverted });
          }
        }
        const merged = Object.fromEntries(names.map((member) => [member, mergeMember(here, member, base[member], ours[member], hot[member])]));
        if (dryRun) return { merged };
        if (names.every((member) => merged[member] === hot[member])) return { pushed: undefined, merged };
        here.sendMembers(merged, hot);
        // A reopened push is back on the branch once the commit that reopened it is.
        const bringsBack = revertedPushes(here)
          .filter((entry) => entry.state === "reopened" && here.hasRef(`refs/pgit/reopened/${entry.push}`))
          .filter((entry) =>
            Object.entries(here.read(`refs/pgit/reopened/${entry.push}`)).every(([member, commit]) =>
              git(here.repo(member), developer, ["cat-file", "-e", commit], { status: true }).status === 0 &&
              isAncestor(here.repo(member), commit, merged[member])),
          )
          .map((entry) => entry.push);
        const state = { members: merged, push: { by: developer, ...(bringsBack.length ? { bringsBack } : {}) } };
        return { pushed: here.commitPolycommit(tip, state, `Push by ${developer}`), merged, bringsBack };
      },

      /** Move the workspace to the hot tip. A workspace with commits of its own keeps them. */
      pull() {
        const tip = here.hot();
        const arriving = here.between(local.base, tip);
        for (const member of names) {
          const target = here.stateOf(tip).members[member];
          const merged = git(here.repo(member), developer, ["merge", "--quiet", "--no-edit", target], { status: true });
          if (merged.status !== 0) {
            git(here.repo(member), developer, ["merge", "--abort"], { status: true });
            throw new Refused("conflict", `${member} needs a merge that conflicts`, { member });
          }
        }
        local.base = tip;
        save();
        const ownReverts = arriving.filter((entry) => entry.push.reverts?.by === developer).map((entry) => entry.push.reverts.push);
        return { base: tip, says: ownReverts.map((push) => `this includes a revert of your push ${push.slice(0, 7)}`) };
      },

      /**
       * Undo one push, in every member it changed, on top of the hot tip. Anyone who may
       * push to the branch may do it.
       */
      revert(push, why = "it broke the branch") {
        const tip = here.hot();
        const hot = here.stateOf(tip).members;
        const pushed = here.stateOf(push);
        const before = here.stateOf(here.parentOf(push)).members;
        const next = { ...hot };
        const undone = {};
        for (const member of names.filter((entry) => pushed.members[entry] !== before[entry])) {
          const repo = here.repo(member);
          // The hot tip of the member, with the difference that the push made taken out again.
          const tree = git(repo, developer, ["merge-tree", "--write-tree", `--merge-base=${pushed.members[member]}`, hot[member], before[member]], { status: true });
          if (tree.status !== 0) throw new Refused("conflict", `the revert conflicts in ${member}: a later push changed the same lines`, { member });
          const commit = git(repo, developer, ["commit-tree", tree.out.split("\n")[0], "-p", hot[member], "-m", `Revert push ${push.slice(0, 7)} in ${member}`]);
          undone[member] = {
            undone: git(repo, developer, ["rev-list", `${before[member]}..${pushed.members[member]}`]).split("\n").filter(Boolean),
            with: commit,
          };
          next[member] = commit;
        }
        here.sendMembers(next, hot);
        const state = { members: next, push: { by: developer, reverts: { push, by: pushed.push.by, why, members: undone } } };
        const polycommit = here.commitPolycommit(tip, state, `Revert push ${push.slice(0, 7)}`);
        // The message to the author. Nothing depends on it.
        mkdirSync(join(work, "messages"), { recursive: true });
        writeFileSync(join(work, "messages", `${pushed.push.by}.txt`), `Your push ${push} was reverted by ${developer}: ${why}\n`, { flag: "a" });
        return { reverted: push, polycommit };
      },

      /**
       * Bring a reverted push back into this workspace. Nothing is pushed. In each member
       * the revert is taken in and then undone with a new commit.
       */
      reopen(push) {
        const entry = revertedPushes(here).findLast((candidate) => candidate.push === push);
        if (!entry) throw new Error(`push ${push} was not reverted`);
        const reopened = {};
        for (const [member, undone] of Object.entries(entry.members)) {
          const repo = here.repo(member);
          for (const step of [["merge", "--quiet", "--no-edit", undone.with], ["revert", "--no-edit", undone.with]]) {
            const done = git(repo, developer, step, { status: true });
            if (done.status !== 0) throw new Refused("conflict", `reopening conflicts in ${member}`, { member });
          }
          reopened[member] = git(repo, developer, ["rev-parse", "HEAD"]);
        }
        here.record(`refs/pgit/reopened/${push}`, reopened);
        here.record(`refs/pgit/dealt/${push}`, { how: "reopened", by: developer });
        return { reopened: push };
      },

      /** Give a reverted push up. */
      abandon(push) {
        here.record(`refs/pgit/dealt/${push}`, { how: "abandoned", by: developer });
        return { abandoned: push };
      },

      /** Let exactly one more command run in this workspace. */
      postpone() {
        const open = rejectionsOf(here, developer);
        if (!open.length) return { postponed: false };
        local.postponed = true;
        save();
        return { postponed: true, shown: open };
      },

      /**
       * The developer's own pushes that are not finished, and what they brought back but
       * not pushed. A push is finished when the cold tip has reached it and nothing has
       * reverted it. The cold tip passes a reverted push too, once its revert is tested.
       */
      status() {
        const reverted = revertedPushes(here);
        const stateOfRevert = (push) => reverted.findLast((entry) => entry.push === push)?.state;
        const ahead = new Set(here.between(here.cold(), here.hot()).map((entry) => entry.polycommit));
        const unfinished = [];
        for (const entry of here.between(undefined, here.hot()).filter((candidate) => candidate.push.by === developer)) {
          const push = entry.polycommit;
          if (stateOfRevert(push) === "open") unfinished.push({ push, state: "reverted" });
          else if (stateOfRevert(push)) continue; // reopened, abandoned or back: no longer this push's business
          else if (ahead.has(push)) unfinished.push({ push, state: here.hasRef(`refs/pgit/failed/${push}`) ? "failed" : "not yet tested" });
        }
        return {
          unfinished,
          reopened: reverted.filter((entry) => entry.author === developer && entry.state === "reopened").map((entry) => entry.push),
        };
      },

      /** For anyone: the reverted pushes of the branch that are neither back on it nor abandoned. */
      reverted() {
        return revertedPushes(here).filter((entry) => entry.state === "open" || entry.state === "reopened");
      },
    };

    return {
      name, developer, directory: here.directory,
      /**
       * Run a pgit command. Every command begins by fetching, and a developer with a
       * rejection gets no command run but the ones that deal with it.
       */
      run(command, ...commandArguments) {
        if (!commands[command]) throw new Error(`pgit has no command ${command}`); // uses up no postponement
        here.fetch();
        const open = rejectionsOf(here, developer);
        if (open.length && !DEAL_WITH_IT.includes(command)) {
          if (!local.postponed) {
            const rejection = open[0];
            throw new Refused(
              "rejection",
              `your push ${rejection.push.slice(0, 7)} was reverted by ${rejection.revertedBy}: ${rejection.why}. ` +
                "Run pgit reopen, pgit abandon or pgit postpone.",
              { rejections: open },
            );
          }
          local.postponed = false;
          save();
        }
        return commands[command](...commandArguments);
      },
      /** Plain git, which pgit does not stand in the way of: change a file and commit it. */
      commit(member, file, change, message) {
        const path = join(here.repo(member), file);
        mkdirSync(dirname(path), { recursive: true });
        const before = existsSync(path) ? readFileSync(path, "utf8") : "";
        writeFileSync(path, typeof change === "function" ? change(before) : change);
        git(here.repo(member), developer, ["add", "--all"]);
        git(here.repo(member), developer, ["commit", "--quiet", "--message", message]);
        return git(here.repo(member), developer, ["rev-parse", "HEAD"]);
      },
      heads,
      file: (member, file) => readFileSync(join(here.repo(member), file), "utf8"),
      /** A file as it is in some commit of a member. */
      show: (member, commit, file) => git(here.repo(member), developer, ["show", `${commit}:${file}`]),
      /** For the controls: the pieces a command is made of. */
      inside: { here, commands, mergeMember },
    };
  }

  // -------------------------------------------------------------------------------------
  // CI
  // -------------------------------------------------------------------------------------

  const ciPlace = place(join(work, "ci"), "ci");
  const ciWorkspace = { run: undefined };
  let testsRun = 0;

  function test(state) {
    testsRun++;
    return passes((member, file) => git(ciPlace.repo(member), "ci", ["show", `${state.members[member]}:${file}`]));
  }

  /**
   * One run of CI on the branch: test the newest hot tip, and where it fails, find the
   * first push that fails.
   * @param revertsByItself  the setting of the branch that lets CI revert in clear cases
   */
  function ci({ revertsByItself = false } = {}) {
    ciPlace.fetch();
    const cold = ciPlace.cold();
    const tip = ciPlace.hot();
    if (tip === cold) return { nothingNew: true, cold };
    const moveColdTo = (polycommit) => git(ciPlace.meta, "ci", ["push", "--quiet", "origin", `${polycommit}:refs/pgit/cold/main`]);
    const markTested = (polycommit) => ciPlace.record(`refs/pgit/tested/${polycommit}`, { by: "ci" });
    const ahead = ciPlace.between(cold, tip);

    if (test(ciPlace.stateOf(tip))) {
      markTested(tip);
      moveColdTo(tip);
      return { passed: tip, cold: tip, skipped: ahead.length - 1 };
    }
    // The first that fails. Those that pass on the way are tested, and the cold tip moves up to the last of them.
    const failing = ahead.findIndex((entry) => !test(entry));
    for (const entry of ahead.slice(0, failing)) markTested(entry.polycommit);
    const lastGood = failing > 0 ? ahead[failing - 1].polycommit : cold;
    if (lastGood !== cold) moveColdTo(lastGood);
    const broken = ahead[failing];
    ciPlace.record(`refs/pgit/failed/${broken.polycommit}`, { by: "ci" });
    const report = {
      failed: broken.polycommit,
      author: broken.push.by,
      cold: lastGood,
      toRevert: `pgit revert ${broken.polycommit.slice(0, 7)}`,
    };
    if (!revertsByItself) return report;

    // A clear case: it fails in a second run too, and no later push changed a member that this one changed.
    const before = ciPlace.stateOf(ciPlace.parentOf(broken.polycommit)).members;
    const changed = names.filter((member) => broken.members[member] !== before[member]);
    const failsAgain = !test(broken);
    const touchedLater = ahead
      .slice(failing + 1)
      .some((later, index) => changed.some((member) => later.members[member] !== ahead[failing + index].members[member]));
    if (!failsAgain || touchedLater) {
      return { ...report, notReverted: touchedLater ? "a later push changed a member that this push changed" : "it did not fail a second time" };
    }
    ciWorkspace.run ??= workspace("ci-reverts", "ci").run;
    return { ...report, revertedBy: "ci", ...ciWorkspace.run("revert", broken.polycommit, "it broke the branch (reverted by CI)") };
  }

  return {
    names, first, workspace, ci,
    testsRun: () => testsRun,
    /** Look at the polyrepo from outside any workspace. */
    look() {
      setup.fetch();
      const state = setup.stateOf(setup.hot());
      return {
        hot: setup.hot(),
        cold: setup.cold(),
        state,
        passes: passes((member, file) => git(setup.repo(member), "setup", ["show", `${state.members[member]}:${file}`])),
        file: (member, file, commit = state.members[member]) => git(setup.repo(member), "setup", ["show", `${commit}:${file}`]),
        contains: (member, commit, tip = state.members[member]) => isAncestor(setup.repo(member), commit, tip),
        polycommits: () => setup.between(undefined, setup.hot()),
        git: (member, gitArguments, settings) => git(setup.repo(member), "setup", gitArguments, settings),
        place: setup,
      };
    },
    /** The control: a revert that only the meta-repository knows of. */
    revertInTheMetaRepositoryOnly(push) {
      setup.fetch();
      const tip = setup.hot();
      const pushed = setup.stateOf(push);
      const before = setup.stateOf(setup.parentOf(push)).members;
      const next = { ...setup.stateOf(tip).members };
      for (const member of names.filter((entry) => pushed.members[entry] !== before[entry])) next[member] = before[member];
      return setup.commitPolycommit(tip, { members: next, push: { by: "control" } }, `Revert push ${push.slice(0, 7)}, in the meta-repository only`);
    },
  };
}
