# Channels, pull, push and merge

The detail behind the hot and cold channels in `polygit.idea.md`: what the two tips
of a branch are, how CI moves the cold one, what pull, push and merge do, and how a
push that broke a branch is reverted.

All of this is pgit's part. Where packages come in, pgit asks polypack, and the
text says so.

## Terms

| Term | Meaning |
|---|---|
| **Branch** | A line of polycommits in the meta-repository. A separate line of work, which someone has to merge. |
| **Hot tip** | The latest pushed polycommit of a branch. |
| **Tested** | Said of a polycommit that CI has built and whose tests passed. |
| **Cold tip** | The newest tested polycommit in the history of a branch's hot tip. |
| **Channel** | Which tip of its branch a workspace follows: hot or cold. |
| **Base** | The polycommit of its channel that a workspace last moved to. |
| **Rejection** | A revert of one of a developer's own pushes that the developer has not dealt with. |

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

CI is polypack on a builder of the build service, with pgit beside it. It asks pgit
for the tips of each branch, and tells pgit what passed. The tips themselves are
pgit's.

For each branch, CI takes the newest hot tip it has not tested. It builds what is
not built yet and runs the tests of every member whose build inputs changed since
the cold tip. A member whose inputs did not change was tested there already.

A member is tested alone, by its own `test` script, with its built files and against
the packages of the members it reads. The result is kept under the fingerprint of the
build it tested. Inputs that were tested once are not tested again, also when a later
polycommit comes back to them, as after a revert.

- **It passes.** CI tells pgit that the polycommit is tested, and pgit records it
  and moves the cold tip to it.
  Polycommits pushed in between are skipped. The cold tip jumps over them.
- **It fails.** CI searches the polycommits between the cold tip and the failing one
  for the first that fails. Those that pass in the search are tested, so the cold
  tip moves up to the last push before the failing one and stops there. CI reports
  the failing push to its author and to everyone following the branch, with the
  command that reverts it. The report shows no code from a member whose source the
  reader is not given.
- **One run at a time per branch, always on the newest tip.** CI's load is set by
  how fast it runs, not by how many pushes there are.
- **A failing branch is repaired by a new push:** a fix, or a revert of the push
  that broke it. See "Reverting a push".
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

Pull moves the workspace to the tip of its channel. It is one command, `pgit pull`.

- **pgit asks polypack first.** polypack fetches the packages of the members that
  are held as packages, at the commits the tip names. Only then does pgit move a
  checkout, so a pull happens whole or not at all.
- **Afterwards polypack makes the trees again** where a member's lockfile or its
  links have changed. See `workspace-root.spec.md`.

- **On hot** the tip may name members that nobody has built, or that do not build.
  polypack has packaged members built on request. If one fails, the pull stays
  where it was and says which member failed.
- **On cold** everything is built already, and the pull only fetches.
- **A workspace with commits of its own keeps them.** The tip and the workspace are
  merged member by member (see "Merging two polycommits").

## Push

Every push goes to the hot tip of the branch, from either channel. It is one
command, `pgit push`.

Before anything is sent, pgit asks polypack, whose checks can refuse the push: a
range that no published version meets, a lockfile left behind, a circle between
members. See `versioning.spec.md` and `builds.spec.md`.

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
- **A member whose repository differs on the two sides is not merged by pgit,**
  unless the two repositories share history. A person chooses which side's
  repository and commit the result names. See `versioning.spec.md`.
- **Membership and the toolchain coordinate merge the same way.** A change on one
  side is taken. A change on both sides is resolved by a person. Third-party
  versions are in the members' own lockfiles, and merge with the members.
- **The result is a new polycommit** with both as parents. Members whose inputs
  match an earlier build are not built again.

## When a push is finished

A push is finished when the cold tip has reached it and nothing has reverted it. It
is not finished when it is sent.

- **The cold tip passes a reverted push too,** once the revert is tested. Reaching
  it is therefore not enough by itself.
- **`pgit status` lists the developer's own pushes that are not finished,** each as
  not yet tested, failed or reverted.
- **CI never names a push that the cold tip has reached.** It searches only ahead
  of the cold tip. How long a push can still be reverted for breaking its branch is
  therefore set by how long CI takes.

## Reverting a push

`pgit revert <push>` undoes one push on its branch. Anyone who may push to the
branch may run it, so nobody waits for the author.

- **The revert is made in the members.** In every member that the push changed,
  pgit makes a commit that undoes the push's commits there, on top of the hot tip.
  Whoever reverts needs the source of those members.
- **It is a push like any other.** It goes to the hot tip, CI tests it, and the cold
  tip moves on when it passes. Nothing is taken out of the history.
- **The polycommit records what it reverts:** the push, its author, and the member
  commits it undid.
- **A conflict stops the revert,** where a later push changed the same lines. A
  person resolves it, as in any merge.

### A rejection stops its author

A **rejection** is a revert of one of a developer's own pushes that the developer
has not dealt with. A notice can be overlooked, so a rejection is not a notice.

- **While a developer has a rejection, pgit runs no command for them.** Every
  command stops before it does anything. It shows the rejection: the push, who
  reverted it and why, and the commands that deal with it. This holds in every
  workspace of that developer.
- **polypack's commands stop too.** polypack asks pgit before every command of its
  own.
- **`pgit postpone` lets exactly one more command run.** After that command the
  developer is stopped again and has to postpone again. Each postponement shows the
  rejection again.
- **Postponing never lets a push through that builds on the reverted change.** See
  "A push that builds on a reverted change".
- **pgit finds a rejection by itself.** Every command begins by fetching the
  meta-repository, where a revert is recorded with the push it undoes and that
  push's author. Without a connection, pgit goes by what it fetched last. pgit also
  sends the author a message when the revert is pushed, and nothing depends on that
  message being seen.
- **A push that failed and is not reverted does not stop its author.** Repairing it
  takes commands. pgit shows it on every command instead.

### Dealing with a rejection

A rejection is dealt with in one of two ways. Both are the author's own, deliberate
act, and both are recorded in the meta-repository, so that every workspace of the
author knows.

- **`pgit reopen <push>` brings the change back into the workspace.** It pushes
  nothing. In each member it takes the revert in and undoes it with a new commit,
  so the change is there again, on top of the revert. The developer adds what
  repairs it, and one push then sends the change and its repair together.
- **`pgit abandon <push>` gives the change up.** The developer states that it stays
  out. An abandoned push can still be reopened later. The workspace still holds the
  change after this, so its next push is stopped until it has taken the revert in
  (see "A push that builds on a reverted change").
- **Reopening ends the rejection, although nothing is repaired yet.** The repair can
  be a large piece of work, with other things ahead of it.
- **A reopened push stays in sight until it is on the branch again.** In the
  workspace that holds it, it goes along with the next push. `pgit status` lists it
  for its author in every workspace. And anyone can list the reverted pushes of a
  branch that are neither back on it nor abandoned.

Merging the original commits again brings nothing back. git regards them as merged
already, and they stay undone.

No commit is lost in any of this. A revert adds commits and removes none, so the
change stays in the history of its members whatever its author decides.

### A push that builds on a reverted change

Such a push is stopped. This holds for everyone, not only for the author of the
reverted push.

A workspace builds on a reverted change when it holds the change and not its revert.
Whatever it then has to push was made with the change in place.

- **In the member that was reverted,** git would merge the later work with the
  revert without a conflict. The later work would stay, and the change it was made
  on would be gone from under it, unnoticed.
- **In another member** nothing would even need merging. The work would go to the
  branch without the change it was made and tried with.

pgit stops the push and names the push that was reverted. The developer brings the
change back, or takes the revert into the workspace with a pull, and pushes again.
A workspace that never held the change is not stopped.

A pull that brings in a revert of the developer's own push says so, and names the
push.

### CI reverting by itself

A branch can be set so that CI reverts a failing push itself. It does not, unless a
branch is set so.

- **CI does what `pgit revert` does,** and the author is stopped in the same way.
- **Only in clear cases:** the push does not build, or the same test fails in two
  runs of it. And no later push changed a member that the failing push changed.
- **With a limit** on the number of reverts in a day. Beyond it, CI only reports.
- **Everything else is reported and left to people,** as without the setting.
- **CI then needs the right to push to every member,** which it does not need
  otherwise.

## Channels and versions

`ppack publish` and `ppack release` act on tested polycommits only, by default the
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
- **A revert in the meta-repository alone,** which names the members' earlier
  commits and leaves the members as they are. It fails in two ways. A push from a
  workspace that holds the change contains the earlier commit, so by the merge
  rules it wins, and the reverted change is back. And a push from before the change
  is refused by the member's origin, whose branch still holds the change.
- **Waiting for the author to repair a broken push.** Everyone on cold would wait
  for one person.
- **Telling the author of a revert by a message, or by a notice on every command.**
  A message is missed, and a notice that lets the work go on is ignored. Being
  stopped is neither.
- **Keeping the author stopped until the repair is pushed.** The repair can take
  long. Developers would abandon the change to get on with other work, and an
  abandoned change is the one most easily forgotten.
- **Postponing for a period of time.** One command at a time keeps the rejection in
  front of its author without making pgit unusable.
- **CI reverting every failing push.** A test that fails now and then would undo
  innocent work, and where later pushes build on the failing one, undoing it takes
  judgement.
