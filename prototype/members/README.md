# Prototype: every member works on its own

This prototype runs the rules of `builds.spec.md` and `workspace-root.spec.md` on real
repositories, with real npm lockfiles and real third-party packages.

Each member is an ordinary repository: its own lockfile, written by its own package
manager, its own compiler, its own `build` script. `engine.mjs` is a small stand-in
for pgit. It installs each member from the member's own lockfile, links the internal
packages in, and decides when a member's own script runs. `run.mjs` plays the
situations.

Four members use npm. The later parts add one that uses pnpm, and an npm member
that depends on it. What the stand-in has to know about pnpm is in `pnpm.mjs`. Four
parts try the same workspaces in a browser, in an editor, with a package manager run
by hand, and under CI. The last part brings three members whose packages have no
scope, and sends every name they ask for to a registry that passes names on.

## Run it

```bash
node prototype/members/run.mjs
node prototype/members/run.mjs --only need,rules      # some parts only
PNPM_CMD="corepack pnpm@12.29.0" node prototype/members/run.mjs --only pnpm
```

It needs `node`, `npm`, `pnpm`, `git` and `tar`, and the network for third-party
packages. The part `browser` uses Chrome where it finds one (`CHROME_BIN` names
another), and makes its checks without a browser where it does not. It writes only to
its work directory (a folder under the system's temporary directory, or `--work
<dir>`). A run takes about two minutes once the packages are fetched.

All 187 checks pass with Node 24.18.1, npm 11.21.3, git 2.51.0 and Chrome 159,
under pnpm 10.33.3. Under pnpm 12.29.0 the part `names` passes by itself, and the
172 checks of the other parts passed before that part was added.

## What it sets up

- **Four members.**
  - `c`: one package, on TypeScript 5. It pins what one of its third-party packages
    gets.
  - `b`: one package, on TypeScript 7. It builds with a configuration that is a
    package of `kit`.
  - `a`: one package, on TypeScript 7. One of its tools has an install script.
  - `kit`: three packages and a private root. The root holds TypeScript 6 for all of
    them and builds them in its own order. One package's build is more than its
    compiler. One has nothing to build.
- **A registry for the internal packages,** which stands in for the private one. It
  knows no other name.
- **A build service,** which builds one member at a time, alone.
- **The members come in one after another.** npm writes each member's lockfile when
  the packages it depends on are published, and not before.

The lockfiles disagree on purpose. `a` and `b` hold different versions of `nanoid`.
`a` and `c` both hold `p-limit` 4.0.0, and give it different versions of
`yocto-queue`.

## What it checks

1. **Alone.** Each member is cloned by itself. `npm ci` and its own `build` script
   give the packages the build service made.
2. **Install.**
   - Every third-party package lies where `npm ci` puts it, with the same files.
   - What `npm ci` holds in addition is internal packages and what only they need.
   - Each internal package is a link to its one place.
   - Both disagreements between lockfiles are kept, side by side.
   - Of 20 per-platform packages, the one for this machine is installed.
   - An install script is run, and leaves the package as `npm ci` leaves it.
   - The workspace root holds nothing. A second workspace fetches nothing and shares
     its files with the first.
3. **Mixes.** All 16 choices of members held as source.
   - A new workspace fetches every build and runs no script.
   - Each member has the fingerprint the build service gave it.
   - Built again by each member's own script, the packages are the service's.
   - A program gives the same output and sees the same third-party versions.
   - Every internal package is loaded from one place.
4. **Need.** Which scripts run after which change, and in what order.
5. **Order.** With `a` and `c` as source and `b` as a package, `c` is built before
   `a`.
6. **Undeclared.**
   - An internal package that a member did not declare: fails in a workspace and on
     the service.
   - A third-party package that only a neighbour in the same member declares: the
     build passes, as it does alone, and the package is refused when it is packed.
   - A configuration taken from another member's checkout: builds where that
     checkout is, fails on the service and where that member is a package.
   - A configuration taken from a file in the folder above the member: the workspace
     root holds nothing, so it fails in a workspace and on the service. Where a
     developer has put such a file there by hand it builds, as on our machines today.
   - A build that writes a file git does not ignore: refused.
7. **Outside.** A package of ours from a repository that is not a member comes in
   as a third-party package, with npm. It asks for an internal package that the
   member using it never declared.
   - Nothing is refused, and the member builds in a workspace and on the service.
   - The internal package it asks for is a link to that package's one place, so
     the outside package runs on the polyrepo's build.
   - The member now reads that internal package, and is built after its member.
8. **Rules at a push.** A range that no published version meets, a lockfile left
   behind, a circle between members, and a name taken twice are refused. A
   dependency added with npm itself is not.

## What it found

- **npm links every package of a member into the member's tree,** also one that no
  other package depends on. The stand-in first linked only the ones that were
  depended on, and its tree differed from npm's.
- **npm packs a README into every package.** A change to it is a change to the
  package, so every member that reads the package is built once. A change to a file
  outside the package builds that member and nothing else.
- **Every member that reads a changed package is built once,** also one that reaches
  it only through others. Nothing stops at a reader whose own packages came out the
  same, because the members above it read the changed package too.
- **A build has to write only what git ignores.** Otherwise building changes what the
  member is made of. And pgit has to keep the list of the files a build wrote, so
  that a fetched build can take their place.
- **A package with an install script cannot share its files.** The script of
  `esbuild` replaces one of them. Such a package gets a copy in every tree.
- **Putting a checkout back to its commit fetches its build again.** No script runs.

The lockfile reader was also run, without network and without writing, over the 33
real lockfiles this design is meant for.

- It read all of them: 8415 third-party entries.
- Of the 6216 entries it would install in a repository that has installed packages,
  6208 lie on disk at the same place and version.
- Seven of the others are one optional package with an install script, absent on
  disk. One is a version spelled in two ways.
- 32 of the 33 hold a third-party package with an install script.

## A member that uses pnpm

The part `pnpm` adds two members.

- `mem` uses pnpm, and is shaped like our own pnpm repositories.
  - Its packages are listed in `pnpm-workspace.yaml`, one of them by a pattern.
  - They depend on each other with `workspace:*` and `workspace:^`.
  - Its root holds the compiler and builds all of them in one run, with `tsc -b`.
  - One package is private. One folder that no pattern names holds a `package.json`.
  - It depends on `@poly/c`, a package of a member that uses npm.
  - It waits seven days before it takes a new third-party version, and exempts our
    own packages from that.
  - It allows one tool, by name, to run its install script.
- `app` uses npm and depends on `@poly/mem`, a package of `mem`.

### What it checks

1. **Alone.** `mem` is cloned by itself. `pnpm install --frozen-lockfile` and its own
   script give the packages the build service made.
2. **Install.** The tree that the stand-in makes for `mem` is compared with the tree
   pnpm made.
   - Every third-party package lies in the folder pnpm gives it, with the same files.
   - Every link that stays inside the member is the link pnpm makes: beside each
     package, in each of the member's own packages, and among what pnpm hoists.
   - Where pnpm holds a copy of `@poly/c` from the registry, the stand-in has a link
     to the one place of `@poly/c`. What pnpm holds in addition is that package.
   - The same commands are offered in the same places.
   - The tool that is allowed to runs its install script. Where the member says it
     may not, the stand-in does not run it, and the package is as pnpm leaves it.
   - A file of a package is kept once on the machine, also between a tree in npm's
     layout and one in pnpm's.
3. **Mixes.** All 8 choices of `c`, `mem` and `app` held as source.
   - A new workspace fetches every build and runs no script.
   - Built again by each member's own script, the packages are the service's.
   - The program of `app` gives the same output and sees the same third-party
     versions. Three versions of one third-party package lie side by side.
   - As a package, `mem` is laid out like its checkout, in pnpm's layout, with what
     its packages run with and no tool.
4. **Need.** A change in one package of `mem` builds `mem` as a whole, then `app`. A
   change in its private package builds `mem` and nothing else. A change in `c`
   builds `mem` after it, then `app`.
5. **Undeclared.** A package of `mem` imports what only its neighbour declares. With
   pnpm's layout the build itself fails, in a workspace and on the service.
6. **Rules at a push.** A dependency that is declared without bringing pnpm's lockfile
   up to date is refused. Brought up to date with pnpm itself, it is not.

### What it found

- **pnpm 12 installs a tree again that it did not make itself, before it runs a
  script.** Run by hand in a tree the stand-in made, `pnpm run build` put a copy of
  `@poly/c` from the registry where the link was. pnpm 10 leaves the tree alone. The
  stand-in turns that check off for the scripts it runs, and both versions then
  leave the tree as it is. For a script run by hand, `mem` turns it off itself. See
  "A package manager run by hand".
- **pnpm 10 writes the dependencies of a packed package in an order that changes
  from run to run.** It happens where a package has more than one `workspace:`
  dependency. Of 25 packings of `@poly/mem`, one differed. pnpm 12 keeps the order
  of the source, which is a third order. The digest of a package therefore leaves
  out the order in which its manifest lists dependencies. With that, both versions
  give the same digests.
- **A package of a pnpm member has to be packed by pnpm.** Packing writes a version
  where the source says `workspace:`. What is published is the manifest inside the
  package, not the one in the source.
- **pnpm's lockfile leaves two things to be found elsewhere.**
  - Where a package is fetched from. The lockfile holds a checksum. The address
    follows from the registry that the member's `.npmrc` names for the package.
  - Which packages have an install script. The package says so, and a script runs
    only where the member allows it by name.
- **A member that waits before it takes new versions has to exempt our own
  packages.** Without that line, pnpm could not write the lockfile of `mem`: the
  version of `@poly/c` it needs was published a moment before.
- **pnpm's layout is stricter than npm's.** The import that an npm member's build
  lets through, and that is only refused at packing, fails the build of a pnpm
  member.
- **pnpm 12 gives every package with a command a folder of commands of its own.**
  pnpm 10 does so only for a package whose install script it runs. The stand-in
  follows pnpm 10.
- **pnpm keeps what an install script made, and does not run it a second time on
  the same machine.** The stand-in runs the script in every tree.
- **pnpm writes a small script for each command.** The stand-in makes a link. The
  names and places are the same.

The reader and the planner were also run, without writing, over our four real pnpm
repositories.

- The reader gives the values a YAML parser gives, for all four lockfiles and three
  settings files: 5,176 values.
- **Installed afresh by pnpm 10.33.3** in a scratch folder (third-party packages only,
  from the lockfiles of both perfect-memory repositories and of heidi), every one of
  3,407 places is as planned: the folders, the links beside each package, the links
  in each own package, and 630 hoisted links.
- **In the repositories as they lie on disk,** 3,460 of 3,536 places are as planned.
  The others are trees that pnpm has changed over time and that a fresh install
  makes differently: one package at an older version than its lockfile names, with
  everything it brought, and three hoisted links.
- One lockfile names a folder that holds no package. pnpm installs nothing for it.
- No repository states which pnpm it uses. All four trees were made by pnpm 10.33.3.

### What the pnpm part does not cover

- **Lockstep groups.** The design now puts packages that name each other with
  `workspace:*` in one group, with one declared version and one published number.
  The stand-in publishes every package at the version it declares. Its `@poly/mem`
  (1.0.0) names `@poly/numeric` (0.2.0) this way, which a push would now refuse.
- **A dependency on another repository by path.** Three of the four real pnpm
  repositories have such `link:` dependencies.
- **A package with a peer dependency that is an internal package of another
  member,** or that is linked in from one. A linked package finds its peers from
  where it really lies.
- **pnpm's overrides, patches and catalogs,** and its other layouts.
- **Lockfiles of another version than 9.**
- **A comparison of a packaged member's tree** with what pnpm installs for
  production.

## In a browser

The part `browser` makes an import map from what is installed and loads a program
with it: 8 mixes, 4 of the npm members and 4 of the three members that include the
pnpm one.

- **Every import leads, through the map, to the package Node finds** from the same
  file. Every module the program reaches is followed.
- **No address goes through a link.** A package in pnpm's layout gets a scope below
  `node_modules/.pnpm`, at the folder it really lies in.
- **In a headless Chrome the program gives what it gives in Node:** the same output,
  the same third-party versions for every dependent, and every internal package
  from its one place. The browser is given static files and the map, and nothing
  else.
- **The browser asks for no file twice, misses none,** and loads nothing that the
  map did not lead to.

The map cannot be read from one root any more, because every member has its own
tree. It starts at the internal packages and follows what each package declares.

## In an editor

The part `editor` drives TypeScript's own language server over a workspace, as an
editor does. One server, the one of `a`, serves all six members.

- **With nothing fetched or built, another member's package cannot be seen.** The
  editor reads built declarations, and none are there.
- **Once the builds are fetched, no file shows an error,** with no script run: 7
  files in six members, across three compilers and two package managers.
- **pgit made nothing for it.** The workspace root holds no `tsconfig.json`, and no
  member holds a file that git does not ignore.
- **Go to definition leads to source where the member's build writes declaration
  maps,** and to the built declarations where it does not. `mem` writes them and `b`
  does not.
- **Where the member is a package, it leads to the declarations in the package.**
  The package holds no declaration map and no source.
- **A change in one member shows in another once it is built:** not while it is
  typed, and not when it is saved.

## A package manager run by hand

The part `hand` is a developer who runs a member's own package manager in a
workspace, as in the repository alone. The workspace holds `mem` and `app` as source.

- **`pnpm add` and `npm install <package>` change the member's `package.json` and
  lockfile,** and nothing else that git sees.
- **The package manager can leave a copy from the registry where pgit's link to an
  internal package was.** Which command does it differs:

  | Run by hand | pnpm 10 | pnpm 12 | npm 11 |
  |---|---|---|---|
  | add a package | leaves the link | copy | copy |
  | install again, nothing changed | copy | copy | copy |
  | run a script, where the member says nothing | leaves the link | copy | leaves the link |
  | run a script, where the member turns pnpm's check off | leaves the link | leaves the link | |

- **The stand-in keeps a note of each tree it makes,** outside the member: a hash of
  the lockfile, and every link that leads to another member.
- **Each time it brings the workspace up to date, it compares.** Where the lockfile
  changed or a link no longer leads to its place, it makes the tree again from the
  lockfile as it then is. The link is back, and the new package lies where the
  package manager had put it.
- **An install by hand with nothing changed is noticed by the links alone.** The
  tree is made again and nothing is built.
- **The stand-in writes nothing into the member.** The lockfile stays the one the
  package manager wrote.
- **A member that uses pnpm turns pnpm's check before a script off itself.** `mem`
  says `verifyDepsBeforeRun: false` in its own `pnpm-workspace.yaml`. `pnpm run
  build` by hand then leaves the tree alone, under pnpm 10 and under pnpm 12. With
  `warn` in place of `false` it does too.
- **Where the member does not say it, the stand-in names the member.** With the
  line taken out, pnpm 12 installs the tree again before the script, and the
  stand-in makes it again afterwards.
- **pnpm's check could not be met from outside under pnpm 12.** pnpm keeps a note
  of its own in `node_modules`. With its check turned on, pnpm 10 takes five lines
  written by the stand-in for that note and leaves the tree alone. pnpm 12's note
  holds hashes of the lockfile and of every `package.json` in a form of its own,
  and it did not take the five lines. The stand-in writes no such note.

## Tests and CI

The part `ci` gives every member a `test` script and a test. It goes last, because
its pushes move the polyrepo on.

- **In a workspace a member is tested by its own script,** the way its package
  manager runs it: `kit` through npm's workspaces, `mem` through `pnpm -r`, which
  is pnpm inside pnpm.
- **CI on a polycommit that is built already builds nothing,** and tests each member
  once: alone, with its built files, against the packages of the others.
- **CI again on the same polycommit does nothing.** A test result is kept under the
  fingerprint of the build it tested.
- **A push that changes a test of `c`** builds and tests `c` and nothing else.
- **A push that changes one package of `kit`** builds and tests `kit` and `a`. `b`
  reads another package of `kit`, which came out the same, and is left alone.
- **A push that passes its own member's tests and breaks another member's** is
  caught: `c` changes how it shouts, and the test of `mem` fails. The author of the
  push did not touch `mem`.
- **Taking that push back costs nothing.** Every member is then at inputs that CI
  has built and tested before.

## Names, and a registry that answers every name

The part `names` tries what `versioning.spec.md` says under "Names". Three members
come in. The package of `words` is `plain-words`: it has no scope and is not public.
`reader` uses npm and `tally` uses pnpm, and both depend on it. Each says `registry=`
ours in its own `.npmrc`, so every name it asks for goes to the stand-in's registry
(`registry.mjs`). That registry answers our names itself, and passes every other
name on to the public registry.

- **A package without a scope is built, published and found by its name alone,** in
  a member cloned alone and in a workspace.
- **Both lockfiles are written through our registry.** npm's holds our registry's
  address for every file, the third-party ones included. pnpm's holds no address of
  the public registry: where a file lies follows from the member's one line.
- **What our registry hands out for a third-party package is the public registry's
  file,** with the checksum the lockfile gives.
- **Cloned alone, each member installs with its own package manager,** passes its
  test, and gives the package the build service made.
- **In a workspace the stand-in makes both trees from those lockfiles,** and links
  `plain-words` into each from its one place.
- **The registry passed on the third-party names, and never a name of ours.** It
  writes down every name it passes on.
- **It has to be told a name before the first version exists.** Asked for a name
  that no push has brought yet, it would pass the name on. Once told, it answers
  "not found" itself. The first part shows the same: `b` asks for `@poly/c` before
  `c` has come in, and the registry would pass that name on.
- **A push without the line in `.npmrc` is refused.** `plain-words` is not public,
  and `reader` would ask the public registry for it.
- **pnpm's seven-day rule needs the publish times passed on.** With them it acts as
  before, and a package of ours without a scope is exempted by its name. Without
  them pnpm 10 refuses every version (`ERR_PNPM_MISSING_TIME`), and pnpm 12 takes
  the version with nothing to tell its age by.

The names of the fixtures never leave the machine. Where the registry would pass one
on, it only writes that down.

What this part does not cover:

- **Who may read what.** The stand-in's registry serves every caller.
- **Keeping for good.** It keeps what it fetched for one run.
- **A name of ours that the public registry also has.**
- **A registry that moves.** npm's lockfile holds the registry's address, and the
  stand-in's address differs from run to run.
- **File names as a real registry gives them.** The stand-in names a file of ours
  `<version>.tgz`, so pnpm's lockfile holds an address for it. For a file with the
  usual name it holds none.

## What it does not cover

- **Yarn and bun,** and npm lockfiles older than version 3.
- **A list of packages given as a pattern, for npm,** such as `packages/*`.
- **Install scripts that compile,** and the script npm runs by default for a package
  with a `binding.gyp`.
- **Install scripts of a member's own packages.** No fixture has one. pgit runs
  none, and a package manager run alone would.
- **CI together with the channels.** There is a polycommit here and no hot or cold
  tip. `prototype/reverts/` has the tips and no builds.
- **A test that fails now and then,** and a test that needs more than its member's
  own tree.
- **Protection,** and internal packages that differ by platform.
- **In the browser:** a third-party package without a build for browsers, and a
  package whose `exports` use patterns.
- **In the editor:** an editor other than TypeScript's own server, and a member on
  a compiler whose configuration the editor's server cannot read.
- **A declaration map or source map that a member lists among the files of its
  package.** Here the members leave them out themselves.
- **The version of a member's package manager.** No fixture states one. The
  stand-in runs the npm of the machine and the pnpm that `PNPM_CMD` names.
- **The Node a member admits.** No fixture states `engines.node`.
- **Third-party packages kept by the build service.** The stand-in fetches every
  third-party file from the public registry itself, and keeps one copy of it on
  the machine.
- **A real build service, registry and network between them.** A build here is not
  confined to its member.
- **Snapshot versions.** Every package here has its stable version.
- **Sharing files by copy-on-write.** Files are shared by hard links.
- **Repositories of real size.**
