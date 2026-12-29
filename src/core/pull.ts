import { realpath } from "node:fs/promises";
import type { MemberConfig } from "./config.js";
import { git, getCurrentBranch } from "./git-ops.js";
import { resolveMemberPath } from "./paths.js";

/**
 * What a pull did with one member.
 *
 * - `pulled`: its branch was moved forward to what its upstream has.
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
  /** For `current`: how many commits of its own the branch has that are not pushed. */
  ahead?: number;
  /** For `skipped` and `failed`: why. */
  reason?: string;
}

const lastLine = (text: string): string => text.split("\n").filter(Boolean).pop() ?? "";

/**
 * Pull one member from the upstream of the branch it is on.
 *
 * The branch is only ever moved forward. Nothing is merged, rebased or discarded:
 * a member with commits of its own that its upstream lacks is left as it is, and
 * so is one whose uncommitted changes are in the way.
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
  if (ahead > 0) {
    return failed(`${branch} has ${ahead} commit${ahead === 1 ? "" : "s"} of its own and is ${behind} behind ${upstream}: it needs a merge`, { branch, upstream });
  }

  const from = (await git(["rev-parse", "HEAD"], path)).stdout;
  const moved = await git(["merge", "--ff-only", "@{upstream}"], path);
  if (moved.exitCode !== 0) {
    const inTheWay = /would be overwritten/.test(moved.stderr);
    return failed(inTheWay ? `changes in its working folder are in the way of ${behind} commit${behind === 1 ? "" : "s"} from ${upstream}` : lastLine(moved.stderr), { branch, upstream });
  }
  const to = (await git(["rev-parse", "HEAD"], path)).stdout;
  return { member: name, outcome: "pulled", branch, upstream, from, to, commits: behind };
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
