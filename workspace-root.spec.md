# The generated workspace root

The detail behind two lines of `polygit.idea.md`: "one copy of each internal
package" and "third-party packages resolve identically in every mix". It says what
pgit writes at the root of a workspace so that pnpm installs the same thing
whichever members are held as source.

## Why the root is generated

A lockfile says, among other things, which packages are local. Every mix of source
and package therefore has a different lockfile, and no single committed one can
serve all workspaces.

What all mixes share is recorded in the polycommit. The root of a workspace is
generated from that record and from the developer's choice of source members. It is
never committed.

## What the polycommit records about third-party packages

- **For every dependent, the exact version that each of its dependencies resolves
  to.** A dependent is a member, or a third-party package at one version.
- **For every third-party package at a version, its checksum.**

It is recorded per dependent and not per package name, because two dependents can
rightly hold different versions of the same package.

## What pgit generates

**`package.json`** at the root depends on every member, so each can be reached from
the workspace root: a member held as source through the workspace, a packaged member
through its tarball.

**`pnpm-workspace.yaml`** lists the members held as source as the workspace's
projects, and carries every pin as an override:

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
overrides:
  "@poly/a": "link:./a"
  "@poly/b": "file:./.polygit/packages/poly-b-0.4.0-dev.d5b22ad.tgz"
  "@poly/c": "link:./c"
  "@poly/a>ms": "2.1.1"
  "@poly/b>ms": "2.1.2"
  "@poly/c>chalk": "2.4.1"
  "chalk@2.4.1>supports-color": "5.4.0"
```

Paths are relative to the workspace root, so a workspace can be moved.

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
  present does nothing. A member held as source brings what it needs to build. A
  packaged member brings only what it needs to run.
- **The members stay untouched.** A member's own `package.json` names packages and
  ranges, never paths. Only the generated root knows where anything is.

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

A difference is an error and not a warning. The pins are what make the install
right; the check is what makes a wrong one loud.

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
