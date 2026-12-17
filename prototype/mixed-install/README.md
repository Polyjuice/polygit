# Prototype: one polycommit, every mix of source and package

> This prototype tested an earlier shape of the design: one pnpm install over a
> workspace, pinned by overrides. The design now follows `prototype/members/`.

This prototype answers one question: can pnpm install the same thing in every
workspace, whichever members are held as source? The design is in
`workspace-root.spec.md`. The code that generates a workspace is in
`../lib/polyrepo.mjs`, shared with `../typescript-and-import-maps/`.

## Run it

```bash
node prototype/mixed-install/run.mjs
```

It needs `git`, `pnpm` and access to the public npm registry. It writes only to its
work directory (a folder under the system's temporary directory, or `--work <dir>`).

| Option | Meaning |
|---|---|
| `--work <dir>` | where to build everything; the directory is deleted first |
| `--source-pin link\|workspace` | how a member held as source is pinned (default `link`) |
| `--paths relative\|absolute` | how generated files refer to checkouts and tarballs (default `relative`) |
| `PNPM_CMD="…"` | the pnpm to drive, to try another version |

## What it sets up

- **Three member repositories** (`members/`): `a` depends on `b` and `c`, and `b`
  depends on `c`. Each is committed to a git repository of its own.
- **A recorded third-party graph** (`recorded-third-party.json`). The versions are
  deliberately older than the newest ones the members' ranges allow. `a` and `b`
  are recorded with different versions of the same package.
- **A package for each member**, built from its recorded commit and not from a
  working folder. `a` and `b` get snapshot versions, which their dependents' ranges
  do not accept. `c` gets a stable version.
- **Eight workspaces**, one for every mix of source and package. Only the generated
  root differs between them.

## What it checks in every mix

- A member held as source is loaded from its checkout. A packaged member is loaded
  from its package, and has no source on disk.
- There is one copy of `c`, also when a packaged `b` depends on a `c` held as source.
- Every member sees the third-party version recorded for it.
- The third-party packages on disk are exactly the part of the record that the mix
  needs: build-time dependencies only for members held as source.
- The lockfile carries the recorded checksums and no absolute path.
- Deleting everything installed and reinstalling, frozen and offline, gives the same
  result.
- The program prints the same output in every mix.

It also builds each package twice to check that a rebuild gives the same bytes, and
it runs two controls that remove pins to show that the pins are what do the work.

## What it does not cover

- Members that need a build step, import maps for browsers, and platform-specific
  packages. Those are covered by `../typescript-and-import-maps/`.
- Peer dependencies, and packages with install scripts or command-line entry
  points.
- How the third-party record is produced. Here it is written by hand.
- The build service and the registry. A folder of tarballs stands in for both.
