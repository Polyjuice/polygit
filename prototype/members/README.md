# Prototype: every member works on its own

This prototype runs the rules of `builds.spec.md` and `workspace-root.spec.md` on real
repositories, with real npm lockfiles and real third-party packages.

Each member is an ordinary repository: its own lockfile, written by npm, its own
compiler, its own `build` script. `engine.mjs` is a small stand-in for pgit. It
installs each member from the member's own lockfile, links the internal packages in,
and decides when a member's own script runs. `run.mjs` plays the situations.

## Run it

```bash
node prototype/members/run.mjs
node prototype/members/run.mjs --only need,rules      # some parts only
```

It needs `node`, `npm`, `git` and `tar`, and the network for third-party packages. It
writes only to its work directory (a folder under the system's temporary directory,
or `--work <dir>`). A run takes about a minute once the packages are fetched.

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

## What it does not cover

- **Another package manager than npm,** and lockfiles older than version 3.
- **A list of packages given as a pattern,** such as `packages/*`.
- **Install scripts that compile,** and the script npm runs by default for a package
  with a `binding.gyp`.
- **Tests.** No member's `test` script is run, and there is no CI.
- **Protection,** and internal packages that differ by platform.
- **The editor and the browser.** No import map is generated for this layout.
- **A real build service, registry and network between them.** A build here is not
  confined to its member.
- **Snapshot versions.** Every package here has its stable version.
- **Sharing files by copy-on-write.** Files are shared by hard links.
- **Repositories of real size.**
