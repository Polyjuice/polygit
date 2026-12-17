# Versions, builds and releases

The detail behind `polygit.idea.md`: what a polycommit records, how packages are
built on demand, how a version is chosen, and what publishing and releasing do. A
reason is given wherever a rule is not obvious. Channels, pull, push and merging are
in `channels.spec.md`.

## Terms

| Term | Meaning |
|---|---|
| **Polyrepo** | The shared set of member repositories, together with the meta-repository that records how they fit together. It has branches, a main line and releases. |
| **Workspace** | One copy of a polyrepo on one machine: a folder holding the `.polygit/` checkout, the members held as source, the other members as installed packages, and the generated root. A worktree set and a preview are workspaces too. |
| **Polycommit** | A commit in the meta-repository. It names the exact commit of every member. |
| **Package** | What a member publishes: a directory with a `package.json` that is not marked private. A member holds one or more. |
| **Artifact** | A package as built at one polycommit. |
| **Digest** | The identity of an artifact's content, independent of the version it carries. |
| **Build service** | pgit running on a server that holds the source of every member. It builds artifacts on request and is the only thing that publishes. |
| **Build record** | The permanent note of one build: the fingerprint of its inputs, its digest, version and checksum. |
| **Snapshot version** | An automatic prerelease version such as `3.5.0-dev.9f3a2c1`. Named from the digest. Lives in the build service's cache, never in the registry. |
| **Stable version** | A plain semver version such as `3.5.0`. Created only by `pgit publish` or `pgit release`. The only kind in the registry. |
| **Release line** | A branch of the meta-repository whose polycommits may be published and released, such as `main`. |
| **Tested** | Said of a polycommit that CI has built and whose tests passed. The newest tested polycommit of a branch is its cold tip. See `channels.spec.md`. |
| **Release** | An immutable name on a tested polycommit in which every member has a stable version. |

A workspace is to a polyrepo what a clone is to a git repository. The package
manager's own word "workspace" is narrower: a root `package.json` that links local
packages. Here the word always means the whole folder.

Artifacts, digests and versions belong to a package. Most members hold one package,
and this document then says "member" for both. Where a member holds several, what
is said here about building, versions and publishing holds for each of its packages.

## What a polycommit records

For each member:

| Field | Meaning | Used for |
|---|---|---|
| `path`, `remote` | where the member sits in the workspace, and where it is cloned from | clone and pull |
| `commit` | the exact revision | checkout as source; the input to the build |
| `branch` | where a developer continues working | landing after checkout; never the build |

Once for the whole polycommit:

- The **toolchain coordinate**: the exact versions of Node, the package manager,
  each protection tool with its settings, and pgit.
- The **third-party set**: every third-party package that any member needs to run or
  to build, each with its exact version and checksum, and for every dependent the
  version that each of its dependencies resolves to. A package's compiler is one of
  its build-time dependencies. See `workspace-root.spec.md`.

Two polycommits with the same member commits and a different compiler for some
package are different builds of that package, and the record says so.

## What determines an artifact

An artifact's content is a function of three things and nothing else:

1. the member's commit: the package's own files, and the files its member shares
   between its packages;
2. the toolchain coordinate, and the package's build command;
3. the artifacts of the packages it depends on, internal and third-party, its
   compiler among them.

These three are the **inputs** of a build. One hash names them all, the build's
**fingerprint**. `builds.spec.md` says what goes into it and how a build is decided
from it. Four things follow.

- **An artifact is well defined before it is built.** This is what allows building
  on demand: asking later gives the same result as building at once.
- **A member can need building although its own commit did not change**, when the
  toolchain changed or a dependency's artifact changed. Usually the build gives the
  same digest, and then there is no new version.
- **A build reads a dependency only through its declarations and its manifest**,
  never through the form of its code. Protection rewrites code and leaves
  declarations alone. So a member builds to the same output against a dependency's
  protected package as against that dependency's source. This is what lets a
  developer's rebuild match the build service's bytes in a mixed workspace. A
  package that states its own build script is the exception: what it reads of a
  dependency is not known.
- **Uncommitted edits are outside the function.** The guarantee is for a clean tree.

## Content identity

The **digest** is a hash over the artifact's files, their paths and their bytes, with
the `version` field of its `package.json` left out.

The tarball checksum cannot do this job. The version is inside the tarball, so the
checksum changes whenever the name changes and cannot say whether the content did.
The checksum is kept for what it is good at: proving that an installed package is
the one that was built.

**The version is a name for content, not part of it.** It is stamped into the
package when the package is packed. One content can therefore carry two names: the
snapshot version it got when it was first built, and the stable version it got when
it was published.

## Building on demand

A push builds nothing by itself. An artifact is built the first time someone needs
it: a developer who pulls, or CI when it tests a polycommit.

**The request.** A developer's pgit asks the build service for a member at a
polycommit. Only a pushed polycommit can be asked for, because the service must be
able to fetch it and the member commits it names.

**The lookup.** The service works out the fingerprint of that build. If a build
record with the same fingerprint exists, the artifact is served from the cache. Two polycommits
that do not differ in a member's inputs therefore share one build of it.

**The build.** Otherwise the service builds: first any dependencies that are not
built yet, then the member itself against them. It runs the pipeline (build,
protect if the member has opted in, pack), computes the digest, assigns the
version, writes the build record, and puts the artifact in the cache. Several
requests for the same build wait for one build.

**The build record** holds the inputs, the digest, the version and the tarball
checksum. It is written once and kept for good. It is small.

**One tarball per version.** The same content packed by two versions of a tool can
differ in bytes, although its digest is the same. So when a build gives a digest
that already has a version, the new tarball is thrown away and the existing one
stands. A version has one tarball and one checksum.

**The cache** holds the artifacts and has a size limit. The least recently used are
dropped first. A dropped artifact is built again when someone next asks, from the
inputs of the build that first produced it. The rebuild must give the recorded
digest and checksum. If it does not, the service refuses to serve it and reports
the mismatch.

**A build that fails** is recorded as failed, with its inputs. This includes a
member whose own commit did not change but which no longer builds against a changed
dependency. The requester is told which member failed and why, and is shown no code
from a member whose source they are not given.

**What the requester gets** is the artifact with its version and checksum. pgit
writes both into the generated workspace root, so the installer verifies what it
installs.

**CI is an ordinary requester.** Testing a polycommit asks for every member whose
inputs changed. This leaves every cold tip built for everyone who follows the cold
channel.

## Between pushes

The build service can only build what is pushed. While a developer has edits that
are not pushed, the workspace is **provisional**: packaged members that depend on an
edited member were built before the edit, and now run against the edited code. A
change can therefore compile in the workspace and still break a packaged member,
which only a build of that member shows. After the push, those members can be
requested at the new polycommit and are then built against the change.

## How a version is assigned

A member declares a version in its own `package.json`, like any npm package. The
declared version is a person's statement of which compatibility line the member is
on. Numbers are given at two moments.

### At a build, automatically

The first rule that applies decides.

| # | When | Version |
|---|---|---|
| 1 | A stable version of the member has this digest | that stable version; the package comes from the registry |
| 2 | A snapshot of the member has this digest | that snapshot |
| 3 | Otherwise | a new snapshot: the declared version, `-dev.`, and a prefix of the digest |

A build never creates a stable version and never puts anything in the registry.

### At publishing, deliberately

Publishing a member gives its content a stable version: the same content, with the
same digest, under a stable number, in the registry. A member whose content already
has a stable version keeps it, and nothing is published for it.

The number is:

- the declared version, if no version with that number exists;
- otherwise the next free patch number on the declared version's `major.minor` line.

| Declared | Already published | Publishing creates |
|---|---|---|
| `3.5.0` | `3.4.1`, `3.4.2` | `3.5.0` |
| `3.5.0` | `3.5.0`, `3.5.1` | `3.5.2` |
| `3.5.0`, content unchanged since `3.5.1` | `3.5.0`, `3.5.1` | nothing; the member stays at `3.5.1` |

### What the rules give

- **A version number means one content, for good.** A number is never reused.
- **People decide minor and major. Patch numbers take care of themselves.**
- **A commit that leaves the artifact's files alone** (documentation, tests, CI
  configuration) gives the same digest. It gets the existing version, and
  publishing creates nothing for it.
- **A toolchain upgrade that changes the output** changes the digest and gives a new
  version, although the member's commit is the same. This is why names come from the
  digest and not from the commit.
- **After publishing, later builds of unchanged content carry the stable version,**
  by rule 1.

Two consequences of stamping are worth knowing.

- The `package.json` in a member's source can show a lower patch number than the
  newest published version. The declared version is the line, not the latest
  number. pgit shows the real one.
- Code that reads its own version sees the declared version when run from source
  and the built version when run from a package. Nothing else differs between the
  two.

A snapshot's place in semver order means nothing. Inside a workspace every internal
package is pinned exactly, so nothing resolves by order. Snapshots are not in the
registry, so no outside install or range ever picks one up.

## The three commands

Each means what its name means elsewhere in the npm world.

| Command | What it does | What it never does |
|---|---|---|
| `pgit version <package or path> <minor\|major\|x.y.z>` | Raises the declared version in the package's `package.json` and commits it in its member. | Publish anything. |
| `pgit publish <package or path>` | Gives the package a stable version in the registry, and first does the same for every package it depends on that lacks one. Builds whatever is not built yet. | Commit anything. |
| `pgit release <name>` | Publishes every member that lacks a stable version, in dependency order, then gives the polycommit its immutable name. | Commit anything, or run `pgit version`. |

`pgit publish` and `pgit release` act on a polycommit, never on a working folder,
and the build service does the work. The polycommit must be on a release line and
be tested. By default it is the cold tip of that line. A polycommit that CI skipped
is tested first, and a failure stops everything before anything is published.

Both commands are safe to run again after an interruption. Members that already got
their stable version are skipped.

A release does not run `pgit version` because that would commit to members, and the
polycommit released would then not be the one tested. The only number that can be
chosen without a person is the patch number, and publishing assigns that without a
commit.

### What `version` and `publish` are given

Both take one package, or a folder.

| Given | Means |
|---|---|
| a name, such as `burpanet-cli` | that one package |
| a path, such as `./burpanet` | every package under that folder that has changed |

- **A name and a path are told apart by their form,** because a member and one of
  its packages can have the same name. A path starts with `./`.
- **A package has changed when its content has no stable version.** The digest
  says so, and nobody keeps a list of what changed. `pgit version` acts in a
  workspace, so it first brings the packages under the path up to date.
- **With a path, an unchanged package is left alone** by both commands.
- **`pgit publish` with a path** publishes every changed package under it, and
  first the packages those depend on that lack a stable version, wherever they are.
- **`pgit version` with a path** raises `minor` or `major` in every changed package
  under it, each from its own number. An exact number is given to one package or to
  a lockstep group.
- **Two things cannot be detected, and are stated.** Whether a package is published
  at all is its `"private"` mark. Whether a change is minor or major is what
  `pgit version` is told.

## Releases

- **A release contains only stable versions.** For every member whose content has
  none, the release creates one. It never contains a snapshot.
- **A member whose content already has a stable version keeps it.** burpanet 3.4.1
  stays 3.4.1 through every release in which burpanet did not change.
- **A release changes no commit.** It gives stable names to content that was already
  built and tested.
- **Everything is published before the release is recorded.** The record lists the
  version, checksum and digest of every member. It is written once and kept in the
  meta-repository.
- **The name of a release is a list of contents, never an npm version.** Someone
  outside the polyrepo who uses burpanet sees burpanet's semver and nothing else.
- **Checking out a release** is checking out its polycommit with the versions its
  record lists. A developer without any source gets every member from the registry.

## Dependencies between members

- **A member declares internal dependencies as ordinary semver ranges** in its own
  `package.json`, such as `"@org/util": "^1.2"`. They are published as written. The
  member therefore installs on its own from the registry like any package, and a new
  version of a dependency does not force a new version of its dependents.
- **Inside a workspace the ranges choose nothing.** The generated workspace root
  pins every internal package, either to the path of its source checkout or to one
  exact artifact. This is also what makes snapshots usable at all, since a
  prerelease version never satisfies an ordinary range.
- **So the ranges are kept true by a check at publishing.** A member gets a stable
  version only if every internal dependency it declares is, in the same polycommit,
  at a stable version that satisfies the declared range. Otherwise an outside user
  could not install the combination that was built. This is why publishing a member
  first publishes what it depends on. When a range no longer fits, publishing is
  refused until the dependent's owner changes the range in a commit of their own.
- **A lockstep group** shares one declared version and is published as a unit. When
  any member of the group gets a new stable version, every member of the group is
  published at that version, including the unchanged ones. Dependencies inside the
  group are stamped to that exact version and are left out of the digest. This is
  the only place exact pinning is used, and the only case where unchanged content
  gets a new stable version.

## Third-party packages and the toolchain

The third-party set is the same for every mix of source and package. A workspace
installs the part of it that it needs, at exactly the recorded versions: a packaged
member brings its runtime dependencies, and a source member also brings what it
needs to build, its compiler included. Changing which members are held as source never changes what a
dependent gets for a third-party name. How a workspace is made to install exactly
this is in `workspace-root.spec.md`.

A change to the third-party set or to the toolchain coordinate is a new polycommit
like any other change. It changes the inputs of the members it touches, and they
are built again when next needed.

## What is kept

| Thing | Where | For how long |
|---|---|---|
| A stable version's package | the registry | for good |
| A build record | the build service | for good |
| A release record | the meta-repository | for good |
| A snapshot's package | the build service's cache | until dropped; rebuilt on request |
| The private source map of a stable version | restricted storage | for good |
| The private source map of a snapshot | with the cached package | until dropped; rebuilt with it |

A stable version also records its origin: the member commit and the polycommit it
was first built at, in the package's registry metadata and as a tag in the member's
repository.

A version has one origin commit. In the other direction several commits can share a
version, and it is the build records that say which version belongs to a commit.

### Symbolication

A member that has opted in to protection has a private source map for each of its
versions. The map is keyed by the version and is never inside the package. A stack
trace in an error report names a member and a version, and the map for that version
translates each frame back to the original file, line and column. A stable version
has the same content as the snapshot it was created from, so it has the same map.

## Rejected

- **Building and publishing every pushed polycommit.** Most builds would never be
  installed. The servers would be loaded, and the registry would fill with versions
  nobody asked for.
- **Snapshots in the registry.** A registry keeps what it is given and slows down as
  a package's version list grows. Snapshots belong in a cache that can drop them.
- **A release that contains snapshot versions.** A snapshot's name says nothing
  about compatibility, and snapshots can be dropped. What a release names should be
  permanent and readable.
- **Raising the version as the trigger for publishing.** A raise made early would
  turn the very next change into a stable version. And a release could not create
  missing versions without committing to every changed member.
- **Writing the published number back into member repositories.** It would create a
  new commit, and so a new polycommit, for every release. The polycommit released
  would not be the one tested, and the build service would need to commit to every
  repository.
- **A git tag in the member as the trigger for publishing.** Publishing is asked for
  through pgit and recorded where every developer can see it. A tag in a member is
  invisible to everyone who lacks that member's source.
- **Snapshot names taken from the member's commit.** One commit can build to
  different content under a different toolchain or a changed dependency, and the
  two would collide on one name. Several commits can also build to the same content,
  which would then get several names.
- **Snapshot names taken from the polycommit.** An unchanged member would get a new
  version at every polycommit.
- **The tarball checksum as the test for change.** It contains the version, so it
  changes whenever the name does.
- **A developer's machine building what others install.** Its toolchain is not
  controlled, and the developer may not hold the source of what depends on the
  change.
