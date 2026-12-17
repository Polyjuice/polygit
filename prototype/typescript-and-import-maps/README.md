# Prototype: TypeScript and import maps in every mix

> This prototype tested an earlier shape of the design: one pnpm install over a
> workspace and one compiler run across members. The design now follows
> `prototype/members/`. Its import map generator is still what the design describes.

This prototype answers three questions about a workspace whose members are written
in TypeScript and run without a bundler:

1. Can the members held as source be built together, quickly, whichever they are?
2. Does building a member from source give exactly the files of its package?
3. Can a browser resolve every import the way Node does, in every mix?

The design is in `workspace-root.spec.md`. The install itself is the subject of
`../mixed-install/`, and both share `../lib/polyrepo.mjs`.

## Run it

```bash
node prototype/typescript-and-import-maps/run.mjs
```

It needs `git`, `pnpm` and access to the public npm registry. It writes only to its
work directory (a folder under the system's temporary directory, or `--work <dir>`).

| Option | Meaning |
|---|---|
| `--work <dir>` | where to build everything; the directory is deleted first |
| `--source-pin link\|workspace` | how a member held as source is pinned (default `link`) |
| `--paths relative\|absolute` | how generated files refer to checkouts and tarballs (default `relative`) |
| `PNPM_CMD="…"` | the pnpm to drive, to try another version |
| `CHROME_BIN="…"` | the browser to run the program in; without one, that check is skipped and reported as skipped |

## What it sets up

- **Three TypeScript members** (`members/`): `a` depends on `b` and `c`, and `b`
  depends on `c`. Each has only its own `tsconfig.json`, with no path to any other
  member. A type from `c` reaches `a` through `b`.
- **A recorded third-party graph** (`recorded-third-party.json`), with versions
  older than the newest the ranges allow. `a` and `b` are recorded with different
  versions of the same package. The compiler is recorded as a tool of the workspace
  root, and it brings a package that differs per platform.
- **A package for each member**, built from its recorded commit with the member's
  own `tsconfig.json`, against the packages of the members it depends on.
- **Eight workspaces**, one for every mix of source and package.

## What pgit would generate, and the prototype does

- **TypeScript projects** under `.polygit/typescript/`: one per member held as
  source. Each extends the member's own `tsconfig.json` and adds references to the
  dependencies that are also held as source.
- **An import map** in `.polygit/importmap.json`, with one scope per package, read
  from what is installed.

## What it checks in every mix

- One `tsc -b` builds all members held as source, in the right order.
- Every file a member builds from source is identical to the file in its package.
- A package contains no source file and no source map.
- In Node: one copy of `c`, every member from the right place, and every member
  with the third-party version recorded for it.
- The compiler and its platform package are installed only where a member is held
  as source.
- Every import reachable from `a` resolves through the import map to a real file,
  and to the same file that Node resolves it to.
- In a real browser, served nothing but static files: the program runs, there is
  one copy of `c`, every member gets its recorded third-party version and the
  packages' browser builds, and the output is the same as in Node.

## Controls

- A change in `c` that breaks `a` is stopped by the compiler where `a` is held as
  source. Where `a` is a package, the same change compiles, and the program goes
  wrong when it runs. Only a build of `a` can catch it.
- Without the third-party pins, three packages drift to newer versions.

## What it does not cover

- Packages that are not ES modules, which a browser cannot load without a bundler.
- A package's own `imports` field, export patterns such as `./*`, and peer
  dependencies.
- Style sheets, images and other files that are not modules.
- Editors, and the compiler's watch mode.
- How the third-party record is produced. Here it is written by hand.
- The build service and the registry. A folder of tarballs stands in for both.
