import { command } from "cmd-ts";
import { findPolygitRoot } from "../core/paths.js";
import { readConfig } from "../core/config.js";
import { git } from "../core/git-ops.js";
import { pullMembers, type PullResult } from "../core/pull.js";

const short = (commit: string | undefined): string => (commit ?? "").slice(0, 7);
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

function describe(result: PullResult): string {
  switch (result.outcome) {
    case "pulled":
      return `${result.member}: ${result.branch} ${short(result.from)}..${short(result.to)} (${plural(result.commits ?? 0, "commit")} from ${result.upstream}${result.mergedWith ? `, merged with ${plural(result.mergedWith, "commit")} of its own` : ""})`;
    case "current":
      return `${result.member}: ${result.branch}${result.ahead ? ` (${plural(result.ahead, "commit")} of its own, not pushed)` : ""}`;
    default:
      return `${result.member}: ${result.reason}`;
  }
}

export const pullCommand = command({
  name: "pull",
  description: "Pull every member from the upstream of the branch it is on",
  args: {},
  handler: async () => {
    const root = await findPolygitRoot();
    if (!root) {
      console.error("Error: Not in a polygit repository");
      process.exitCode = 1;
      return;
    }
    const config = await readConfig(root.polygitDir);
    if (!config) {
      console.error("Error: Could not read polygit config");
      process.exitCode = 1;
      return;
    }
    // A workspace that was cloned from a meta-repository follows the polycommits
    // pushed there, which name an exact commit for every member. Moving its members
    // along their own branches instead would leave it at a state nobody recorded.
    const metaRemotes = (await git(["remote"], root.polygitDir)).stdout;
    if (metaRemotes) {
      console.error("Error: This workspace's meta-repository has a remote, and pulling from a meta-repository is not built yet.");
      console.error("Fetch in .polygit and use 'polygit checkout <polycommit>' to move to a recorded state.");
      process.exitCode = 1;
      return;
    }

    // A pull runs unattended over many repositories: where a remote wants a
    // password typed, that member is reported and the others go on.
    process.env.GIT_TERMINAL_PROMPT ??= "0";

    console.log(`Pulling ${plural(config.members.length, "member")}...`);
    const results = await pullMembers(root.root, config.members);

    const groups: [PullResult["outcome"], string][] = [
      ["pulled", "Pulled"],
      ["current", "Already up to date"],
      ["skipped", "Nothing to pull from"],
      ["failed", "NOT pulled"],
    ];
    for (const [outcome, title] of groups) {
      const of = results.filter((result) => result.outcome === outcome);
      if (!of.length) continue;
      console.log(`\n${title} (${of.length}):`);
      for (const result of of) console.log(`  ${describe(result)}`);
    }
    const count = (outcome: PullResult["outcome"]): number => results.filter((result) => result.outcome === outcome).length;
    console.log(`\n${count("pulled")} pulled, ${count("current")} already up to date, ${count("skipped")} with nothing to pull from, ${count("failed")} not pulled`);
    if (count("pulled")) console.log("Run 'polygit commit' to record where the members are now.");
    if (count("failed")) process.exitCode = 1;
  },
});
