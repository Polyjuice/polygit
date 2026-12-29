import { realpath } from "node:fs/promises";
import type { MemberConfig } from "./config.js";
import { git, getCurrentBranch } from "./git-ops.js";
import { resolveMemberPath } from "./paths.js";

/**
 * What a pull did with one member.
 *
 * - `pulled`: its branch now holds everything its upstream has. It was moved
 *   forward, or, where it had commits of its own, merged.
 * - `current`: its branch already held everything its upstream has.
 * - `skipped`: there is nothing to pull it from.
 * - `failed`: its upstream has commits that could not be taken.
 */
export interface PullResult {
  member: string;
  outcome: "pulled" | "current" | "skipped" | "failed";
  branch?: string;
  upstream?: string;
  /** For `pulled`: where the branch was, where it is now, and how many commits came. */
  from?: string;
  to?: string;
  commits?: number;
  /** For `pulled`: how many commits of its own the branch was merged with; absent where it was only moved forward. */
  mergedWith?: number;
  /** For `current`: how many commits of its own the branch has that are not pushed. */
  ahead?: number;
  /** For `skipped` and `failed`: why. */
  reason?: string;
}

const lastLine = (text: string): string => text.split("\n").filter(Boolean).pop() ?? "";

/**
 * Pull one member from the upstream of the branch it is on.
 *
 * A branch that has nothing of its own is moved forward. One that has commits of
 * its own is merged with its upstream, by an ordinary git merge. Nothing is
 * rebased or discarded, and a member is never left half merged: the merge is
 * tried without touching the checkout first, and a member whose merge would
 * conflict is left as it is. So is one whose uncommitted changes are in the way.
 */
export async function pullMember(root: string, member: MemberConfig): Promise<PullResult> {
  const name = member.path;
  const skipped = (reason: string, more: Partial<PullResult> = {}): PullResult => ({ member: name, outcome: "skipped", reason, ...more });
  const failed = (reason: string, more: Partial<PullResult> = {}): PullResult => ({ member: name, outcome: "failed", reason, ...more });

  const path = resolveMemberPath(root, name);
  const top = await git(["rev-parse", "--show-toplevel"], path);
  const isCheckout = top.exitCode === 0 && (await realpath(top.stdout)) === (await realpath(path).catch(() => ""));
  if (!isCheckout) return failed("there is no repository at this path");

  const branch = await getCurrentBranch(path);
  if (!branch) return skipped("it is not on a branch");
  const remote = (await git(["config", "--get", `branch.${branch}.remote`], path)).stdout;
  const tracked = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], path);
  if (!remote || remote === ".") {
    const hasOrigin = (await git(["remote", "get-url", "origin"], path)).exitCode === 0;
    return skipped(hasOrigin ? `its branch ${branch} follows no branch of a remote` : "it has no origin", { branch });
  }

  const fetched = await git(["fetch", "--", remote], path);
  if (fetched.exitCode !== 0) return failed(`could not fetch from ${remote}: ${lastLine(fetched.stderr)}`, { branch });

  const upstream = tracked.exitCode === 0 ? tracked.stdout : `${remote}/${branch}`;
  const counted = await git(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], path);
  if (counted.exitCode !== 0) return skipped(`the branch that ${branch} follows is not at ${remote}`, { branch });
  const [ahead, behind] = counted.stdout.split(/\s+/).map(Number);
  if (behind === 0) return { member: name, outcome: "current", branch, upstream, ahead };

  const commits = (count: number): string => `${count} commit${count === 1 ? "" : "s"}`;
  const from = (await git(["rev-parse", "HEAD"], path)).stdout;
  if (ahead > 0) {
    // Tried on git's objects alone: the checkout is touched only by a merge that goes through.
    const tried = await git(["merge-tree", "--write-tree", "--name-only", "HEAD", "@{upstream}"], path);
    if (tried.exitCode === 1) {
      const files = tried.stdout.split("\n\n")[0].split("\n").slice(1).filter(Boolean);
      const where = files.length > 3 ? `${files.slice(0, 3).join(", ")} and ${files.length - 3} more` : files.join(", ");
      return failed(`${branch} has ${commits(ahead)} of its own, which conflict with ${commits(behind)} from ${upstream} in ${where}: merge it by hand`, { branch, upstream });
    }
    if (tried.exitCode !== 0) return failed(`could not try the merge of ${branch} with ${upstream}: ${lastLine(tried.stderr)}`, { branch, upstream });
  }

  const moved = await git(["merge", ahead > 0 ? "--no-edit" : "--ff-only", "@{upstream}"], path);
  if (moved.exitCode !== 0) {
    // Whatever stopped it, the member is put back as it was.
    if ((await git(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], path)).exitCode === 0) await git(["merge", "--abort"], path);
    const inTheWay = /would be overwritten/.test(moved.stderr);
    return failed(inTheWay ? `changes in its working folder are in the way of ${commits(behind)} from ${upstream}` : lastLine(moved.stderr || moved.stdout), { branch, upstream });
  }
  const to = (await git(["rev-parse", "HEAD"], path)).stdout;
  return { member: name, outcome: "pulled", branch, upstream, from, to, commits: behind, ...(ahead > 0 ? { mergedWith: ahead } : {}) };
}

/**
 * Pull every member, several at a time. One member that cannot be pulled does
 * not hold up the others.
 *
 * @returns  one result for each member, in the order the members are listed
 */
export async function pullMembers(root: string, members: MemberConfig[], atOnce = 8): Promise<PullResult[]> {
  const results: PullResult[] = new Array(members.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < members.length) {
      const index = next++;
      try {
        results[index] = await pullMember(root, members[index]);
      } catch (error) {
        results[index] = { member: members[index].path, outcome: "failed", reason: error instanceof Error ? error.message : String(error) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, members.length) }, worker));
  return results;
}
