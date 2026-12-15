# Channels, pull, push and merge

The detail behind the hot and cold channels in `polygit.idea.md`: what the two tips
of a branch are, how CI moves the cold one, and what pull, push and merge do.

## Terms

| Term | Meaning |
|---|---|
| **Branch** | A line of polycommits in the meta-repository. A separate line of work, which someone has to merge. |
| **Hot tip** | The latest pushed polycommit of a branch. |
| **Tested** | Said of a polycommit that CI has built and whose tests passed. |
| **Cold tip** | The newest tested polycommit in the history of a branch's hot tip. |
| **Channel** | Which tip of its branch a workspace follows: hot or cold. |
| **Base** | The polycommit of its channel that a workspace last moved to. |

## The two tips

Every branch has two tips. Both are kept in the meta-repository.

| Tip | Points at | Moved by |
|---|---|---|
| hot | the latest pushed polycommit | every push |
| cold | the newest tested polycommit | CI only |

- **The cold tip is the hot tip or an ancestor of it.** It only runs behind.
- **Both tips only move forward.** The history of a branch is never rewritten,
  because the cold tip has to stay a point in it.
- **A new branch has a cold tip from the start** if the polycommit it starts from
  has a tested polycommit in its history. A branch with no tested polycommit has no
  cold tip and can only be followed on hot.
- **Member repositories have no channels.** A polycommit names exact member
  commits, so a workspace on cold has its members at the commits the cold tip
  names. In a member's origin, pushed commits go to the member's branch, which
  moves with the hot tip.

## What CI does

For each branch, CI takes the newest hot tip it has not tested. It builds what is
not built yet and runs the tests of every member whose build inputs changed since
the cold tip. A member whose inputs did not change was tested there already.

- **It passes.** CI records the polycommit as tested and moves the cold tip to it.
  Polycommits pushed in between are skipped. The cold tip jumps over them.
- **It fails.** The cold tip stays. CI searches the polycommits between the cold tip
  and the failing one for the first that fails, and reports that push to its author
  and to everyone following the branch. The report shows no code from a member
  whose source the reader is not given.
- **One run at a time per branch, always on the newest tip.** CI's load is set by
  how fast it runs, not by how many pushes there are.
- **A failing branch is repaired by a new push:** a fix, or a revert of the change
  that broke it.
- **The record that a polycommit is tested is kept for good.**

## Following a channel

A workspace follows one channel of its branch. The choice is local and is never
committed. `pgit channel hot` and `pgit channel cold` switch it.

- **A new workspace starts on cold.** A clone of the cold tip needs no building and
  cannot fail to build.
- **Switching moves the workspace to the tip of the other channel.**
- **Going from hot to cold, commits that are not pushed are pushed first.** They
  were made on top of the hot tip.
- **Each workspace chooses for itself.** With worktree sets, one developer can have
  a workspace on cold and another on hot at the same time.

## Pull

Pull moves the workspace to the tip of its channel.

- **On hot** the tip may name members that nobody has built, or that do not build.
  Packaged members are built on request. If one fails, the pull stays where it was
  and says which member failed.
- **On cold** everything is built already, and the pull only fetches.
- **A workspace with commits of its own keeps them.** The tip and the workspace are
  merged member by member (see "Merging two polycommits").

## Push

Every push goes to the hot tip of the branch, from either channel.

1. pgit fetches the hot tip. If it is the workspace's base, nothing needs merging.
2. Otherwise pgit merges the workspace's polycommit with the hot tip, member by
   member. A member that needs a git merge is merged in a scratch checkout, not in
   the workspace.
3. The member commits, including any merges, are pushed to the members' origins.
4. The resulting polycommit is pushed as the new hot tip. If someone else pushed in
   the meantime, pgit starts again from step 1.

What follows from this:

- **Members reach their origins before the meta-repository names them,** so no
  polycommit ever names a commit that nobody can fetch.
- **A push changes nothing in the workspace.** After a push from cold, the
  workspace is still the cold tip plus the developer's own commits. When the cold
  tip later reaches that push, a pull catches up.
- **A conflict stops the push.** Only a member that both sides changed can
  conflict. The developer resolves it in that member and pushes again. This is the
  one case where a developer on cold sees hot content, and it is limited to a
  member they are changing.
- **A merged push puts a combination on hot that nobody has built or tested.** That
  is what hot means. CI tests it.
- **A push never builds or publishes.** CI picks the hot tip up when it is free.

## Merging two polycommits

Polycommits are merged in three situations: a push that finds the hot tip moved on,
a pull into a workspace that has commits of its own, and bringing one branch into
another.

The merge is three-way per member, against the merge base.

| The member changed on | Result |
|---|---|
| neither side | unchanged |
| one side | that side's commit |
| both sides, to the same commit | that commit |
| both sides, where one commit contains the other | the containing commit |
| both sides, otherwise | an ordinary git merge in that member |

- **pgit makes the git merge.** A person is needed only when it conflicts.
- **The merge needs the member's source.** In a push or a pull that is never a
  problem, because the developer changed that member. When one branch is brought
  into another, the merge is made by someone who holds the source of every member
  that both branches changed.
- **Membership, the toolchain coordinate and the third-party set merge the same
  way.** A change on one side is taken. A change on both sides is resolved by a
  person.
- **The result is a new polycommit** with both as parents. Members whose inputs
  match an earlier build are not built again.

## Channels and versions

`pgit publish` and `pgit release` act on tested polycommits only, by default the
cold tip of a release line. See `versioning.spec.md`.

## Rejected

- **The tested line as a branch of its own,** which changes land on through a gate
  or a merge queue. Close collaborators would have to create and merge a branch just
  to share early, and the tested line would itself need managing. A gate would keep
  one broken push from delaying everyone else. That was given up so that cold needs
  no care.
- **A cold tip that picks passing changes around a failing one.** It would no longer
  be a point in the hot history. The branch would have two histories that need
  merging.
- **Two origins, one hot and one cold.** Everything on cold is already on hot. A
  second origin would be a second copy of every repository, to say what two tips in
  the meta-repository say.
- **Cold branches in every member repository.** A polycommit already names exact
  member commits. A second set of branches in a hundred repositories would say the
  same thing again, and CI would have to push to all of them.
- **Pulling the hot tip into the workspace before a push,** as plain git asks for.
  It would put untested work into the workspace of exactly the developer who chose
  not to have it.
- **Testing every pushed polycommit.** The load would grow with the number of
  pushes. The cold tip only needs the newest polycommit that passes.
- **Rewriting a branch's history.** The cold tip has to stay a point in it.
