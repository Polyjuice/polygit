# The generated workspace root

The detail behind two lines of `polygit.idea.md`: "one copy of each internal
package" and "third-party packages resolve identically in every mix". It says what
pgit generates in a workspace so that pnpm installs the same thing, an editor sees
the source of the other packages and a browser resolves the same imports, whichever
members are held as source. How the packages are then built is in `builds.spec.md`.

A member is one repository. It holds one package or several, and what is installed,
pinned and built is always a package.

## Why the root is generated

A lockfile says, among other things, which packages are local. Every mix of source
and package therefore has a different lockfile, and no single committed one can
serve all workspaces.

What all mixes share is recorded in the polycommit. The root of a workspace is
generated from that record and from the developer's choice of source members. It is
never committed.

## What the polycommit records about third-party packages

- **For every dependent, the exact version that each of its dependencies resolves
  to.** A dependent is an internal package, or a third-party package at one version.
- **For every third-party package at a version, its checksum.**

It is recorded per dependent and not per package name, because two dependents can
rightly hold different versions of the same package.

## What pgit generates

**`package.json`** at the root depends on nothing. Node looks for a package in every
directory above the file that imports it. Whatever the root depended on could
therefore be imported by every package below it, declared or not.

**`.polygit/all/package.json`** is a project that depends on every package: one held
as source through the workspace, a packaged one through its tarball. It is the
place from which every package can be reached, for instance to run a program. It
sits beside the packages and not above them, so it offers them nothing.

**`pnpm-workspace.yaml`** lists the packages held as source and `.polygit/all` as
the workspace's projects, and carries every pin as an override:

| What is pinned | For whom | To what |
|---|---|---|
| an internal package held as source | every dependent, by name | a link to its checkout |
| an internal package held as a package | every dependent, by name | its tarball |
| a third-party dependency | one dependent | the exact recorded version |

For a workspace that holds `a` and `c` as source and `b` as a package:

```yaml
packages:
  - "a"
  - "c"
  - ".polygit/all"
overrides:
  "@poly/a": "link:./a"
  "@poly/b": "file:./.polygit/packages/poly-b-0.4.0-dev.d5b22ad.tgz"
  "@poly/c": "link:./c"
  "@poly/a>ms": "2.1.1"
  "@poly/a>typescript": "7.0.2"
  "@poly/b>ms": "2.1.2"
  "@poly/c>chalk": "2.4.1"
  "@poly/c>typescript": "5.9.3"
  "chalk@2.4.1>supports-color": "5.4.0"
```

A compiler is pinned like any other third-party dependency, for the package that
builds with it. A package of a member that holds several is listed by its path
inside the member, such as `kit/d`. Paths are relative to the workspace root, so a
workspace can be moved.

## What the pins give

- **One copy of each internal package.** An internal name is pinned once, for every
  dependent. A packaged member that depends on a member held as source is linked to
  that checkout, like everyone else.
- **Snapshots install.** A snapshot version is a prerelease and never satisfies an
  ordinary range such as `^0.4.0`. A pin does not go through the range.
- **Third-party packages are the same in every mix.** Each dependent gets the
  recorded version, even when another dependent is recorded with a different
  version of the same package.
- **A workspace installs only the part it needs.** A pin for a dependent that is not
  present does nothing. A package held as source brings what it needs to build, its
  compiler included. A packaged one brings only what it needs to run. Of packages
  that differ per platform, the record covers every platform and a workspace
  installs its own.
- **A package gets only what it declares.** The package manager links a package's
  declared dependencies into the package's own folder, and the root above it holds
  none. An import of anything else fails.
- **Nothing committed in a member names a path.** A package's own `package.json`
  names packages and ranges. Only what pgit generates knows where anything is, and
  what it generates inside a member is ignored by git.

The lockfile that pnpm writes is a by-product. It is local, it differs from mix to
mix, and it is not committed.

## Internal names never go through a registry

Inside a workspace, pnpm is never asked to look an internal name up. pgit fetches
the tarball of each packaged member itself, from the registry for a stable version
and from the build service for a snapshot. It verifies the checksum and pins the
name to the file.

A name that is never looked up cannot be answered by the wrong registry.

## Checked after every install

- Every third-party package that was installed is in the record, at the recorded
  version and with the recorded checksum.
- Every packaged member that was installed has the checksum of its build record.
- Every internal name resolves to one place for all its dependents.
- The workspace root offers no package. Its `node_modules` holds the package
  manager's own store and nothing else.

A difference is an error and not a warning. The pins are what make the install
right; the check is what makes a wrong one loud.

## What pgit generates for the editor

A package commits its build configuration as `tsconfig.build.json`. That file names
no other package: no `paths` and no project references. A build reads it, and
nothing that is generated. See `builds.spec.md`.

In every package held as source, pgit generates a `tsconfig.json` beside it:

```json
{
  "extends": "./tsconfig.build.json",
  "compilerOptions": { "composite": true },
  "references": [{ "path": "../c" }]
}
```

- **It is the file an editor finds,** and it adds the one thing only the workspace
  knows: which of the packages this one reads are also held as source. It refers to
  each of them, also to one that is reached only through a package not held as
  source.
- **Through the references the editor reads those packages from their source.** A
  checkout where nothing is built shows no errors, go-to-definition leads to source,
  and a change typed into one package shows at once in the packages that read it,
  before it is saved.
- **A dependency held as a package is read from its declaration files.**
- **The build never reads it.** What only editing needs, such as `composite`, is
  therefore set here and stays out of the build.
- **git ignores it.** Every member lists it in its `.gitignore`.
- **There is no `tsconfig.json` at the workspace root.** Nothing needs one.

Three things are worth knowing.

- A member cloned without pgit has no `tsconfig.json`. It still builds, from
  `tsconfig.build.json`.
- One language server serves every package in an editor window, whichever compiler
  each package builds with. Where the versions differ, the editor can disagree with
  a package's build, and the build decides.
- A module that a build script generates has no source for the editor to read. The
  editor shows it as missing until the package is built or fetched.

## What pgit generates for the browser

No bundler is involved. The workspace root is served as static files, and a
generated import map tells the browser where each bare import leads.

```json
{
  "imports": { "@poly/a": "/a/.dist/index.js" },
  "scopes": {
    "/a/": {
      "@poly/b": "/node_modules/.pnpm/@poly+b@…/node_modules/@poly/b/.dist/index.js",
      "nanoid": "/node_modules/.pnpm/nanoid@5.0.7/node_modules/nanoid/index.browser.js"
    },
    "/node_modules/.pnpm/@poly+b@…/node_modules/@poly/b/": {
      "@poly/c": "/c/.dist/index.js",
      "nanoid": "/node_modules/.pnpm/nanoid@5.0.9/node_modules/nanoid/index.browser.js"
    }
  }
}
```

- **One scope per package.** A package's directory is mapped to where each of its
  dependencies really is. Two packages can so get different versions of one name,
  as they do in Node.
- **Real paths only.** A file is reachable under one URL, so the browser loads one
  copy of it. A path through a symbolic link would be a second URL and a second
  copy.
- **Read from what is installed,** after the install, so the map cannot disagree
  with it.
- **A package's `exports` are followed with the conditions a browser asks with,**
  so a package's browser build is chosen where it has one.
- **The top level maps every internal package,** so a page can import any of them.

The result is that Node and the browser resolve every import to the same package,
in every mix.

## When a member's dependencies change

A change to a member's dependencies is resolved in the workspace of the developer
who makes it. Only what the record does not cover yet is resolved freshly.
Everything already recorded stays where it is. The new resolutions go into the
polycommit together with the change.

## Rejected

- **One committed lockfile.** It cannot fit more than one mix of source and package.
- **Pinning a third-party package by name alone.** It allows one version per name.
  Two dependents can need different versions of the same package, also within one
  major version.
- **Writing pnpm's lockfile directly.** It would be exact, but it ties pgit to a
  file format that belongs to pnpm. Overrides are documented input, and the check
  after every install catches a wrong result.
- **Resolving internal names through the registry.** Snapshots are not in the
  registry, and a name that is looked up can be answered by the wrong one.
- **Paths in a member's own `package.json`.** They would fix one workspace layout
  into a repository that must also install on its own.
- **A root that depends on every package.** Every package could then import every
  other, declared or not, and the mistake would show only on the build service.
- **`paths` in a `tsconfig.json`.** Committed in a member they are paths to other
  repositories again. Generated into a build configuration they break the build:
  the compiler takes the other package's source into this package's own program.
  Generated into a second, editor-only configuration they work, but every package
  then commits two configurations, each package's `exports` have to be restated as
  paths, and the editor and the build find a package in two different ways.
- **Project references in a committed configuration.** They name a neighbouring
  checkout that another developer does not have.
- **A committed `tsconfig.json` that names no other package,** as the only
  configuration. The editor then knows other packages only through their built
  files: a new checkout is full of errors, and a change in one package shows in the
  others only after it is saved and built.
- **No `tsconfig.json` in a package,** with the generated one kept outside the
  member. The editor works as well, but every other tool that looks for a
  `tsconfig.json` in a package finds none.
- **One configuration for building and for editing.** The references that the
  editor needs differ from workspace to workspace, and a build must not.
- **An export condition that points at a member's source files.** A package would
  then have to carry its source, which is exactly what is withheld.
- **An import map with one entry per name.** It cannot give two dependents
  different versions of the same package.
- **Import map entries that go through `node_modules` links.** The same file would
  be loaded twice, under two URLs.
