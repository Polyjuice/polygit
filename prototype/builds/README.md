# Prototype: every package builds itself

> This prototype tested an earlier shape of the design: pgit worked out each
> package's build command, and one pnpm install covered a workspace. The design now
> follows `prototype/members/`.

This prototype checks that pgit can work out how to build a polyrepo from its
repositories alone, and that the result can be relied on.

Each package is built by its own command, with its own compiler. pgit decides only
when a build happens. It never runs one compiler over several packages.

Three questions are put to it:

1. Does a dependency that is not declared make a build fail?
2. Is a package built when what it is built from has changed?
3. Is a package left alone when it has not?

## Run it

```bash
node prototype/builds/run.mjs
```

| Option | Meaning |
|---|---|
| `--work <dir>` | where everything is built (default: a folder under the system's temporary directory) |
| `--only <parts>` | run some parts: `mixes`, `need`, `undeclared`, `fresh`, `order`, `forgotten`, `circle`, separated by commas |
| `PNPM_CMD="…"` | the pnpm to drive |

It needs `git`, `pnpm` and access to the public npm registry. It writes only to its
work directory. It uses `../lib/polyrepo.mjs`, `../editor/lsp.mjs` and the import
scanner of `../typescript-and-import-maps/`.

## What it sets up

Four repositories (`repos/`) with six published packages:

| Package | Repository | Compiler | Depends on | Its build command |
|---|---|---|---|---|
| `@poly/c` | `c` | TypeScript 5.9.3 | nothing | follows from its configuration |
| `@poly/b` | `b` | TypeScript 7.0.2 | `c`, and `config` for building | follows from its configuration |
| `@poly/a` | `a` | TypeScript 7.0.2 | `b`, `e` | follows from its configuration |
| `@poly/d` | `kit` | TypeScript 6.0.3 | nothing | follows from its configuration |
| `@poly/e` | `kit` | TypeScript 6.0.3 | `d` | stated: a `build` script, because it also generates a module |
| `@poly/config` | `kit` | none | nothing | none: its files are its package |

- **`kit` holds several packages.** Its root `package.json` is private and lists
  `d`, `e` and `config`. Beside them it has a configuration file that `d` and `e`
  share, and
  a fixture folder with a `package.json` of its own. The fixture is not listed, so
  it is not a package, although it carries the name of one.
- **`b` builds with a package of another repository.** Its build configuration
  extends a file of `@poly/config`, which `b` names among its build-time
  dependencies.
- **`a` reaches `c` and `d` only through other packages.** It reads a field of a
  type that `c` declares, without depending on `c`.
- **The compiler is an ordinary build-time dependency of each package.** The
  third-party record (`recorded-third-party.json`) pins it per package, like any
  other dependency.
- **A build service** builds each package alone: from its recorded commit, with only
  its own files, the files of its repository that lie outside every package, and
  the packages it depends on.

## What a repository states, and what is worked out

| A repository states | pgit works out |
|---|---|
| which of its folders are packages: `workspaces` in its root `package.json` | |
| `"private": true` on a package that is not published | |
| each package's dependencies | the order of builds, and what runs at the same time |
| its compiler and its build configuration (`tsconfig.build.json`) | its build command |
| a `build` script, only where a build is more than the compiler | |
| | the workspace root, and a `tsconfig.json` for the editor in every package held as source |

`engine.mjs` is given the names of the four repositories and nothing else.

## How a build is decided

Every build has a **fingerprint**: a hash of everything the build is made from.

- the package's own files, as git names their content;
- the files of its repository that lie outside every package;
- its build command;
- the recorded third-party packages it reaches, the compiler among them;
- the version of Node, and of the rules in `engine.mjs`;
- for every internal package it reads: the declarations of that package's built
  files where the command is the compiler, and all of its files where the package
  states a script or needs the other one for building.

A package is brought up to date in three steps.

1. Its fingerprint is compared with the one stamped beside its built files. If they
   are equal, nothing happens.
2. Otherwise, if the build service has a build with that fingerprint, the built
   files are fetched.
3. Otherwise its command is run.

Nothing is remembered between two runs but the stamp. No timestamp is read and no
file is watched.

## What makes an undeclared dependency fail

- **The workspace root depends on nothing.** Node looks for packages in every
  directory above a file, so whatever the root held would be importable from every
  package. The place from which every package is reachable is a generated project
  beside the packages, `.polygit/all`.
- **The compiler's own list of the files it read.** Each must be the package's own,
  an installed package, or the built files of a package it is declared to read.
- **The imports in the built files.** Each must stay inside the package or name a
  declared dependency.
- **The configuration.** Every file it is made of must belong to the repository.
- **On the build service, what is not declared is not there.**

## What it checks

- **In every mix of the four repositories** (16): the root offers no package; each
  package held as source builds with its own command and compiler; no build starts
  before the packages it reads; each build gives exactly the package and the
  fingerprint of the build service; the program prints the same; asking again builds
  nothing; every checkout is clean.
- **At the moment of need:** eleven changes, and for each which packages are built.
  A comment or an implementation change builds one package. A new export builds
  the packages that read it. A change with the old timestamp put back is noticed.
  A change to the configuration package builds `b`, which builds with it.
- **Four undeclared dependencies,** each tried in a workspace and as a commit on the
  build service. As a control, the first is tried under a root that depends on
  every package.
- **A new workspace:** everything is fetched and no build command runs; what was
  fetched packs to the package of the build service; the editor shows no errors and
  notices a change typed into another package.
- **Order through a package:** `a` and `c` are source and `b` between them is a
  package. As a control, `a` is built before `c`.
- **A forgotten entry:** `kit` lists `d` and not `e`. `e` is then no package, and a
  workspace does not install, because `a` depends on it.
- **A circle:** `config` also names `b` among what it needs for building. The
  polyrepo is refused before anything is built.

## What it does not cover

- **Real isolation.** The simulated build service limits which files are present.
  It does not block the network, clean the environment or confine the process. A
  build in a workspace is not confined at all.
- **Packages that differ by platform,** such as one with native code. No fixture
  has one, and nothing here builds for a second platform.
- **Two machines.** Everything runs on one, so equal fingerprints across operating
  systems are assumed.
- **A file changed while its package is being built,** and built files edited by
  hand afterwards.
- **A package inside the directory of another.**
- **An internal package that runs as a build tool of another,** such as a code
  generator. The build-time dependency tested here is a configuration.
- **Patterns in a `workspaces` list,** such as `packages/*`. Only folders named
  exactly are read.
- **Changing a package's dependencies** in a workspace.
- **Watching for changes,** and the time all of this takes on repositories of real
  size.
- **Compiling less than a whole package.** Every build starts from nothing.
- **Source maps for fetched builds.** A package contains none.
- **The browser.** The import map of `../typescript-and-import-maps/` was generated
  under a root that depends on every package, and is not run here.
