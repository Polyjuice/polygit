# The workspace root, and what is installed below it

The detail behind two lines of `polygit.idea.md`: "one copy of each internal
package" and "third-party packages resolve identically in every mix". It says how
each member of a workspace is installed, where the internal packages come in, and
what an editor and a browser are given. How the members are then built is in
`builds.spec.md`.

All of this is polypack's part. pgit knows none of it, except that a member can be
held as a package.

A member is one repository. It holds one package or several. What is installed is
always a package, and a member is installed and built as a whole.

## Each member has its own installed tree

A member is installed in the polyrepo the way it installs when it is cloned alone:
from its own lockfile, in the layout its own package manager makes.

- **The tree is what the lockfile describes.** Every third-party package lies where
  the member's package manager would put it, at the version and with the checksum
  the lockfile gives.
- **Trees are separate.** Nothing in one member's tree depends on what another
  member's lockfile says. Two members can hold different versions of a package, and
  can give the same version of it different dependencies.
- **polypack makes the tree itself.** It reads the lockfile and places the files. It
  does not run the member's package manager for this. See "Rejected".
- **A package can reach what its member's tree holds,** as it can alone. That
  includes what the member's root declares, and with a flat layout also what
  another of its packages declared.
- **A source member brings what it needs to build,** its compiler included. A
  packaged member brings only what its packages need to run.
- **Of packages that differ per platform,** a lockfile covers every platform and a
  workspace installs its own.
- **An install script of a third-party package runs** where the member's own
  package manager would run it. A member that turns such scripts off, or allows
  only some, in its own configuration gets exactly that. An optional package whose
  script fails is left out, as that package manager leaves it out.
- **No install script of the member's own packages runs.** What such a script
  made is the work of the member's `build` script. See `builds.spec.md`.
- **polypack knows the lockfile and the layout of every package manager its members
  use.** Today those are npm and pnpm. A member states which one it uses, and the
  exact version. See `builds.spec.md`.
- **What a lockfile leaves out is taken from where the package manager takes it.**
  pnpm's lockfile gives a checksum and no address: the address follows from the
  registry that the member names for the package. It does not say which packages
  have an install script either: the package says so.
- **A third-party file comes from the build service where the service has it,** by
  its checksum, and otherwise from where the member's package manager would take
  it. The service keeps every file that a build has used. See
  `versioning.spec.md`.

## Internal packages are linked in

- **Each internal package has one place in a workspace.** For a member held as
  source it is the package's folder in the checkout. For a packaged member it is
  where polypack unpacked the package.
- **Every package of a member is linked into the member's own tree,** as its
  package manager links it, whether or not another of its packages depends on it.
- **Every tree links to that place.** For each internal package that a member's
  packages declare, polypack puts a link into the member's tree. Every dependent in the
  workspace so uses the same copy.
- **A third-party package that asks for an internal package gets the same link.**
  A package of ours from a repository outside the polyrepo is the usual case. See
  `versioning.spec.md`.
- **The polycommit decides which build that is,** not a range and not a lockfile.
  So a snapshot installs, although a prerelease version never satisfies an ordinary
  range such as `^0.4.0`.
- **What a lockfile says about an internal package is left out,** and so is every
  package it lists only because an internal package needs it. An internal package
  gets its third-party packages from its own member's tree.
- **An internal package that no package of the member declares is not in its
  tree.** Importing it fails.
- **An internal package that states another platform than the machine's is left
  out,** as a package manager leaves out an optional dependency that does not
  fit.

## A member held as a package

A packaged member is laid out like its checkout, without the source.

- **Each of its packages lies in the folder it has in the member,** unpacked from
  the artifact.
- **Its tree is made from its own lockfile too.** The build record carries the part
  of the lockfile that its packages need to run.
- **It lies under `.polygit/`,** outside every checkout.

For a workspace that holds `a` and `c` as source and `b` as a package:

```
.polygit/
  packages/
    b/                      the package of b, no source
      node_modules/
        ms/                 2.1.2, from the lockfile of b
        @poly/c  ->  c
a/                          checkout
  node_modules/
    ms/                     2.1.1, from the lockfile of a
    typescript/             7.0.2
    @poly/b  ->  .polygit/packages/b
c/                          checkout
  node_modules/
    chalk/                  2.4.1, from the lockfile of c
    typescript/             5.9.3
```

## The workspace root holds nothing

The root of a workspace holds `.polygit/` and the members. It has no `package.json`
and no `node_modules`.

Node looks for a package in every directory above the file that imports it. A
package placed at the root could therefore be imported by every member below it,
declared or not. With nothing there, an import that a member's own tree cannot
answer fails.

The root holds no configuration either. A file such as `tsconfig.base.json` beside
the repositories, which a member extends as `../tsconfig.base.json`, works on the one
machine that has it and nowhere else. Each member that used such a file takes its
settings into its own configuration.

## What this gives

- **The same alone and in the polyrepo.** A member gets the same third-party
  packages in the same places.
- **One copy of each internal package.** A packaged member that depends on a member
  held as source is linked to that checkout, like everyone else.
- **Third-party packages are the same in every mix.** Which members are held as
  source changes no member's tree, only where its internal links lead.
- **Nothing committed in a member names a path outside it.** A package's own
  `package.json` names packages and ranges. Only polypack knows where anything lies,
  and it writes that into no file of a member.

It does not make a package declare what it imports. Inside a member that is as
loose as the member's own package manager leaves it. The check when a package is
packed is what catches an import the package does not declare. See
`builds.spec.md`.

## Files are kept once

polypack keeps every file of a third-party package once on a machine, and places it
into each tree without copying it. A further workspace, a worktree set or a preview
therefore costs little disk and little time.

A package with an install script is the exception. Its script may change its
files, so each tree gets a copy of its own.

## Internal names never go through a registry

Nothing in a workspace looks an internal name up. polypack fetches the package of each
packaged member itself, from the registry for a stable version and from the build
service for a snapshot, and verifies its checksum.

A name that is never looked up cannot be answered by the wrong registry.

This holds for a public package too. A workspace never takes an internal package
from the public registry.

## When a tree is made again

A member's tree is decided by content, like a build. polypack makes it again when the
member's lockfile has changed, or the internal packages it declares, or where one
of those lies. No timestamp decides.

polypack also makes the tree again when a link of its own to an internal package no
longer leads to that package's place. That is what a member's package manager
leaves behind when it is run by hand. polypack checks those links each time it brings
the workspace up to date.

## Checked after every install

- Every third-party file that was placed has the checksum its member's lockfile
  gives.
- Every packaged member has the checksum of its build record.
- Every internal name leads to one place, from every tree.
- The workspace root holds no `node_modules`.

A difference is an error and not a warning.

## What the editor is given

polypack generates nothing for the editor. Every member keeps its own configuration,
committed, and an editor uses it as it would in a clone of that member alone.

- **Another package is seen through what is installed.** A package held as source
  is linked into place, so the editor reads the built declarations in its checkout.
  A packaged one is read from the declarations in its package.
- **A new workspace shows no errors.** The built files of every member held as
  source are fetched, so the declarations are there before anything is built.
- **A change in one member shows in the others once it is built,** not while it is
  typed. polypack can build a member whenever one of its files is saved.
- **Go-to-definition leads to source** where the source is held and the member's
  build writes declaration maps. Whether it does is the member's choice.
- **There is no `tsconfig.json` at the workspace root.** Nothing needs one.

## What polypack generates for the browser

No bundler is involved. The workspace root is served as static files, and a
generated import map tells the browser where each bare import leads. It lies under
`.polygit/`.

```json
{
  "imports": { "@poly/a": "/a/.dist/index.js" },
  "scopes": {
    "/a/": {
      "@poly/b": "/.polygit/packages/b/.dist/index.js",
      "nanoid": "/a/node_modules/nanoid/index.browser.js"
    },
    "/.polygit/packages/b/": {
      "@poly/c": "/c/.dist/index.js",
      "nanoid": "/.polygit/packages/b/node_modules/nanoid/index.browser.js"
    }
  }
}
```

- **One scope per package.** A package's directory is mapped to where each of its
  dependencies really is. Two packages can so get different versions of one name,
  as they do in Node.
- **Real paths only.** A file is reachable under one URL, so the browser loads one
  copy of it. A path through a link would be a second URL and a second copy.
- **Read from what is installed,** after the install, so the map cannot disagree
  with it. It starts at the internal packages and follows what each package
  declares, because no one root holds everything.
- **A package's `exports` are followed with the conditions a browser asks with,**
  so a package's browser build is chosen where it has one.
- **The top level maps every internal package,** so a page can import any of them.

The result is that Node and the browser resolve every declared import to the same
package, in every mix.

## When a member's dependencies change

A change to a member's dependencies is made the member's own way, with its own
package manager, and changes the member's lockfile in the same commit. polypack never
writes a lockfile. It installs what the lockfile says.

- **A developer runs the package manager by hand,** as in the repository alone:
  `pnpm add zod`, for example. No polypack command stands in for it.
- **By hand, the version is the developer's to get right.** The member states it.
  pnpm started through corepack runs the stated version, and pnpm 12 does not run
  as another version than the stated one. pnpm 10 and npm can. A push checks the
  lockfile with the stated version.
- **The package manager may then install the tree its own way,** with a copy from
  the registry where polypack had linked an internal package. In perfect-memory that
  is `@nakedjs/server-core`, which is then no longer the checkout of naked-json.
- **polypack puts the tree right afterwards.** The next time it brings the workspace up
  to date, it makes the member's tree again, from the lockfile as it then is.
- **Until then the member runs with the copy.** `ppack status` names a member whose
  tree is not the one polypack made.

## A script run by hand

A developer runs a member's scripts with its own package manager too: `pnpm test`
in heidi, for example. The script has to run in the tree polypack made.

- **npm runs a script and does not look at the tree.**
- **pnpm can install before it runs a script,** where it finds a tree it did not
  make itself. pnpm 12 does so unless it is told otherwise, and pnpm 10 does not.
  The tests of heidi would then run with a copy of `@perfect-memory/embedded` from
  the registry, and not with the checkout of perfect-memory.
- **A member that uses pnpm turns that off itself.** It says
  `verifyDepsBeforeRun: false` in its own `pnpm-workspace.yaml`. pnpm then runs the
  script in the tree as it is.
- **`warn` does as well.** pnpm then says before every script that the tree is not
  its own, and leaves it alone. perfect-memory says `warn` today.
- **`ppack status` names a pnpm member that says neither.** Nothing is refused: polypack
  puts the tree right afterwards, as it does after an install by hand.
- **Cloned alone, such a member no longer installs by itself before a script.**
  After a pull that changes its lockfile, the developer runs `pnpm install`.

## Rejected

- **One committed lockfile for the whole workspace.** It cannot fit more than one
  mix of source and package.
- **One install over the whole workspace,** by one package manager with a pin for
  every dependent. It gives a third-party package at one version one set of
  dependencies, and two members' lockfiles can rightly differ there. It also lays
  packages out its own way, so a member can work alone and fail in the polyrepo.
- **One strict install per member, from a converted lockfile.** It is strict and
  saves disk by itself. But a member that leans on its own package manager's layout
  works alone and fails in the polyrepo, and the conversion may not be exact.
- **Running the member's own package manager for the install.** It copies every
  file into every tree, and it fetches every internal package from the registry
  only for polypack to replace it. A packaged member has no checkout to run it in.
- **A polypack command for changing a member's dependencies.** Its links would never
  break. But it is one more command to learn, the member's own package manager run
  by hand would break them all the same, and a member is worked on with its own
  tools.
- **A note of pnpm's own that polypack writes into the tree,** so that pnpm's check
  before a script passes. No member would say anything. But pnpm's note differs
  from one pnpm version to the next, and polypack would have to follow each.
- **Leaving pnpm's check before a script on.** No member would say anything. But
  a script run by hand would run with copies from the registry.
- **Resolving internal names through the registry.** Snapshots are not in the
  registry, and a name that is looked up can be answered by the wrong one.
- **Paths in a member's own `package.json`.** They would fix one workspace layout
  into a repository that must also install on its own.
- **A workspace root that holds packages.** Every member could then import them,
  declared or not, and the mistake would show only on the build service.
- **A package for the compiler options that a few members took from a file in the
  workspace root.** The members would stay in step. But each would depend on a new
  member for eight lines, and a member is responsible for its own configuration.
- **`paths` to another member in a `tsconfig.json`.** Committed in a member they
  are paths to another repository, and the member no longer works alone. Generated,
  they need a configuration that polypack writes into the member.
- **Project references to another member in a committed configuration.** They name
  a neighbouring checkout that another developer does not have.
- **A `tsconfig.json` that polypack generates in every member held as source,** with
  references to the others, and the member's own configuration under another name.
  The editor then reads the other members from source, and shows a change while it
  is typed. But every member has to rename its configuration for polypack, a member
  cloned alone has none, and the member's own build command no longer fits.
- **An export condition that points at a member's source files.** A package would
  then have to carry its source, which is exactly what is withheld.
- **An import map with one entry per name.** It cannot give two dependents
  different versions of the same package.
- **Import map entries that go through links.** The same file would be loaded
  twice, under two URLs.
