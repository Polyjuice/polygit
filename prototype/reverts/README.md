# Prototype: reverting a push that broke a branch

This prototype runs the rules of `channels.spec.md` for reverting on real git
repositories. It checks the git behaviour that those rules rest on, and that a
rejection stops its author.

`engine.mjs` is a small stand-in for pgit: push with the merge per member, pull,
revert, reopen, abandon, postpone, status, and a CI that moves the cold tip.
`run.mjs` plays six situations through it.

## Run it

```bash
node prototype/reverts/run.mjs
```

It needs `git` and nothing else, and uses no network. It writes only to its work
directory (a folder under the system's temporary directory, or `--work <dir>`).

## What it sets up

- **Three members:** `lib`, `app` and `docs`, each a git repository with an origin.
- **A meta-repository.** Every push is a commit in it that names one commit of each
  member, who pushed, and what the push reverts or brings back.
- **One test:** the app needs names, and the library has to provide them. The
  breaking change renames one of them in the library.
- **Developers with workspaces,** one of them with two. Each workspace is a clone
  of every repository.

What CI found, and what an author decided about a reverted push, is kept in the
meta-repository under names of its own, beside the branch.

## What it checks

1. **Control: a revert in the meta-repository alone.** The branch passes at once.
   Then a push from before the change is refused by the member's origin, and the
   author's next push brings the change back.
2. **A revert made in the members,** by someone who is not the author.
   - The branch passes, the reverted commit stays in the history, and CI moves the
     cold tip to the revert.
   - Control: without the stop, git merges the author's later work with no
     conflict, and the change it was made on is gone.
   - The author gets no command run, in either workspace. `pgit postpone` lets one
     command through, in one workspace, and never the push of her later work.
   - Others who hold the change are stopped when they push, also for work in
     another member, until they have taken the revert in. Someone who never had the
     change is not stopped.
   - `pgit reopen` brings the change back with the later work and pushes nothing.
     It ends the rejection in every workspace, and the push stays listed.
   - Control: merging the original commit again brings nothing back.
   - One push sends the change and its repair. Then nothing is listed.
3. **Reopened and pushed again without a repair,** on a branch where CI reverts by
   itself. CI reverts it, and the author has a new rejection. `pgit abandon` ends
   that one. Her workspace still holds the change, so her next push is stopped
   until a pull has taken the revert in. The abandoned push can be reopened later.
4. **A good push, the breaking push and another push** before CI runs. CI names the
   first that fails. The cold tip moves up to the good push. CI does not revert,
   because a later push changed the same member, and a person does.
5. **A later push changed the same line.** The revert conflicts and is stopped, and
   nothing is pushed.
6. **A push that changed two members** is undone in both, as one polycommit.

## What it found

- **The cold tip passes a reverted push too,** once its revert is tested. So "the
  cold tip has reached it" does not by itself mean that a push is finished.
- **A revert in the meta-repository alone fails in two ways,** not one. The second
  is the member's origin refusing pushes from before the change.
- **After `pgit abandon` the workspace still holds the change.** The stop on the
  next push is what makes it take the revert in.

## What it does not cover

- **The cold channel.** Every workspace here follows the hot tip.
- **Two pushes at the same moment.**
- **Tests that fail now and then.** The test here always gives the same answer, so
  the rule of two runs is not really tried. The limit on reverts in a day is not
  built.
- **Who may push or revert.** A developer is a name.
- **The message to the author.** It is a file here.
- **Reverting a push that itself held a merge,** and a reopen that conflicts.
- **Plain git** used around pgit.
- **A polycommit with two parents.** The history of the meta-repository is a
  straight line here.
- **The time a fetch on every command takes** on repositories of real size.
