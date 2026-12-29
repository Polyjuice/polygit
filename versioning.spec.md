# Versions, builds and releases

The detail behind `polygit.idea.md`: what a polycommit records, how packages are
built on demand, how a version is chosen, and what publishing and releasing do. A
reason is given wherever a rule is not obvious. Channels, pull, push and merging are
in `channels.spec.md`.

Nearly all of this is polypack's part. The polycommit and the meta-repository are
pgit's, and polypack asks pgit for them.

## Terms

| Term | Meaning |
|---|---|
| **Polyrepo** | The shared set of member repositories, together with the meta-repository that records how they fit together. It has branches, a main line and releases. |
| **Workspace** | One copy of a polyrepo on one machine: a folder holding the `.polygit/` checkout, the members held as source, the other members as installed packages, and the generated root. A worktree set and a preview are workspaces too. |
| **Polycommit** | A commit in the meta-repository. It names the exact commit of every member. |
| **Package** | What a member publishes: a directory with a `package.json` that is not marked private. A member holds one or more. |
| **Artifact** | A package as built at one polycommit. |
| **Digest** | The identity of an artifact's content, independent of the version it carries. |
| **Build service** | polypack as services of our villages, hosted in Agent Village extensions. One extension answers requests, keeps the build records and publishes. Builders build and test. It builds artifacts on request and is the only thing that publishes. It also keeps every third-party package that a build has used. |
| **Builder** | A village service of the build service, hosted in an extension. It holds the source of every member and builds and tests, for one platform. |
| **Build record** | The permanent note of one build: the fingerprint of its inputs, its digest, version and checksum. |
| **Builder image** | The fixed set of tools that native code is compiled with on one platform: the C and C++ compiler, CMake, Python, the platform's SDK and the Node headers, at exact versions. It has a name. |
| **Snapshot version** | An automatic prerelease version such as `3.5.0-dev.9f3a2c1`. Named from the digest. Lives in the build service's cache, never in the registry. |
| **Stable version** | A plain semver version such as `3.5.0`. Created only by `ppack publish` or `ppack release`. The only kind in the registry. |
| **Registry** | The polyrepo's own, private registry: villaccio, run by our own cluster. It holds every stable version of our packages, and answers for no other name. |
| **Public registry** | The registry that people outside the polyrepo install from. It holds the stable versions of public packages. |
| **Public package** | A package that people outside the polyrepo install. |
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

A member is known by its path. The folder it lies in need not carry the name of its
repository.

Every member lies inside the workspace root. A repository that lies anywhere else
on a machine is not part of the polyrepo, whatever depends on it.

### A member whose repository differs between branches

Two repositories can hold the same packages: a product, and a research variant of
it that is developed apart. A name belongs to one package, so both cannot be
members side by side.

- **They are one member.** One branch of the polyrepo names one repository as the
  member's remote, and another branch names the other. A developer picks one by
  picking the branch.
- **Inside one polycommit a name still belongs to one package.**
- **A workspace that changes branch moves the checkout to the other repository's
  commit.** One checkout can hold the history of both.
- **A push goes to the repository that the branch names.**
- **Each builds to its own content.** The digests differ, so the snapshot versions
  differ, and nothing of one is ever served as the other.
- **Only a release line publishes.** A variant on another branch is installed as
  snapshots, and takes no stable number of the package.
- **Source is held and withheld per repository.** A developer who can clone one of
  the two holds the member as source on that branch, and as a package on the other.
- **pgit does not merge the two,** unless they share history. See
  `channels.spec.md`.

Once for the whole polycommit:

- The **toolchain coordinate**: the exact versions of Node, each protection tool
  with its settings, and polypack, and for each platform the builder image that
  native code is compiled on.
- The version of pgit that goes with it. It is no input of a build. A workspace
  runs a pgit and a polypack that fit each other.

Native code is compiled with what the builder image holds, and with nothing else.

- **An image is named, and never changed.** New tools are a new image, with a new
  name.
- **A new image is a new polycommit.** It changes the inputs of the members that
  compile native code for that platform, and of no other member.
- **Every image that a build has used is kept for good,** so that a dropped
  snapshot can be made again to the recorded bytes.
- **A platform has an image before a member can state it.** A push of a package
  that states a platform the polycommit names no image for is refused.
- **An image holds the Node headers that native code is compiled against,** each at
  an exact version: those of the polycommit's Node, and of every further Node
  that a member compiles for. It holds those further Nodes themselves too.
- **A member can so build and test for more Node versions than the one.**
  perfect-memory compiles every addon against the headers of Node 22.19.0, 24.18.1
  and 26.3.1, and loads each under that Node. Which versions a member's `build`
  compiles for, and which its `test` starts, is the member's business.
- **polypack itself runs every script under the polycommit's one Node.**
- **A version that the image lacks fails the build.** It comes with a new image.
- **A developer's own machine is not an image.** See `builds.spec.md`.

Every member has to admit that Node. A package says which versions of Node it runs
on in the `engines.node` field of its `package.json`. A package that says nothing
admits every version.

- **A change of the coordinate to a Node that a package shuts out is refused,** and
  names the package. heidi says `22.19.x`. While it does, the polyrepo stays on
  Node 22.19.
- **A push that narrows a range so that it shuts the polycommit's Node out is
  refused** too.
- **A member that needs a newer Node waits for the polyrepo,** and one that lags
  holds the others back until it widens its range.

Third-party packages are not recorded in the polycommit. Each member's own lockfile
says which the member gets, and the polycommit names the commit that holds that
file. A different compiler for a member is a change to its lockfile, and so a new
commit of that member. So is a different version of its package manager, which the
member states in its root `package.json`.

## What determines an artifact

An artifact's content is a function of three things and nothing else:

1. the member's commit, its `build` script and the version of its package manager
   included;
2. the toolchain coordinate;
3. the artifacts of the packages its member depends on, internal and third-party,
   its tools among them.

A member is built as a whole, by its own script, and each of its packages is packed
from what that build wrote.

These three are the **inputs** of a build. One hash names them all, the build's
**fingerprint**. `builds.spec.md` says what goes into it and how a build is decided
from it. Four things follow.

- **An artifact is well defined before it is built.** This is what allows building
  on demand: asking later gives the same result as building at once.
- **A member can need building although its own commit did not change**, when the
  toolchain changed or a dependency's artifact changed. Usually the build gives the
  same digest, and then there is no new version.
- **A build must not depend on the form of a dependency's code.** It may use the
  dependency's declarations, its manifest and what it exports. Protection rewrites
  code and leaves those alone. So a member builds to the same output against a
  dependency's protected package as against that dependency's source. This is what
  lets a developer's rebuild match the build service's bytes in a mixed workspace.
  polypack cannot check it, because how a member builds is its own business. A member
  that copies another package's code into its own built files breaks it.
- **Uncommitted edits are outside the function.** The guarantee is for a clean tree.

## Content identity

The **digest** is a hash over the artifact's files, their paths and their bytes, with
the `version` field of its `package.json` left out. The order in which that file
lists dependencies is left out too, because a package manager can write them in an
order that changes from one packing to the next. So are the numbers at which it
names packages of its lockstep group, which are stamped like its own. The package
does not say which of its dependencies those are, so the build record does.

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

**The request.** A developer's polypack asks the build service for a member at a
polycommit. Only a pushed polycommit can be asked for, because the service must be
able to fetch it and the member commits it names.

**The answer comes at once.** It is the artifact, or that the artifact is being
built and when to ask again. No request is held open while a build runs: a build
takes minutes, and a request through the village has seconds.

**The lookup.** The service works out the fingerprint of that build. If a build
record with the same fingerprint exists, the artifact is served from the cache. Two polycommits
that do not differ in a member's inputs therefore share one build of it.

**The build.** Otherwise the service builds: first any dependencies that are not
built yet, then the member itself against them. It runs the pipeline (build,
protect if the member has opted in, pack), computes the digest, assigns the
version, writes the build record, and puts the artifact in the cache. Several
requests for the same build get one build. A builder does the building. The
extension that answers requests keeps the record and the artifact.

**The build record** holds the inputs, the digest, the version and the tarball
checksum, and for a package of a lockstep group the packages it names at the
group's number. It is written once and kept for good. It is small.

**One tarball per version.** The same content packed by two versions of a tool can
differ in bytes, although its digest is the same. So when a build gives a digest
that already has a version, the new tarball is thrown away and the existing one
stands. A version has one tarball and one checksum.

**The cache** holds the artifacts and has a size limit. The least recently used are
dropped first. A dropped artifact is built again when someone next asks, from the
inputs of the build that first produced it. The third-party packages among them
are kept by the service, so the rebuild does not wait on the public registry. The
rebuild must give the recorded digest and checksum. If it does not, the service
refuses to serve it and reports the mismatch.

**A build that fails** is recorded as failed, with its inputs. This includes a
member whose own commit did not change but which no longer builds against a changed
dependency. The requester is told which member failed and why, and is shown no code
from a member whose source they are not given.

**What the requester gets** is the artifact with its version and checksum. polypack
verifies the checksum before it puts the package in place.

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

For a package of a lockstep group, rule 1 asks for the group's number: one stable
version that names the content of every package of the group. See "Between the
packages of one member".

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
  number. polypack shows the real one.
- Code that reads its own version sees the declared version when run from source
  and the built version when run from a package. Nothing else differs between the
  two.

A snapshot's place in semver order means nothing. Inside a workspace every internal
package is pinned exactly, so nothing resolves by order. Snapshots are not in the
registry, so no outside install or range ever picks one up.

## The three commands

They are polypack's commands. Each means what its name means elsewhere in the npm
world.

| Command | What it does | What it never does |
|---|---|---|
| `ppack version <package or path> <minor\|major\|x.y.z>` | Raises the declared version in the package's `package.json` and commits it in its member. | Publish anything. |
| `ppack publish <package or path>` | Gives the package a stable version in the registry, and first does the same for every package it depends on that lacks one. Builds whatever is not built yet. | Commit anything. |
| `ppack release <name>` | Publishes every member that lacks a stable version, in dependency order, then gives the polycommit its immutable name. | Commit anything, or run `ppack version`. |

`ppack publish` and `ppack release` act on a polycommit, never on a working folder,
and the build service does the work. The polycommit must be on a release line and
be tested. By default it is the cold tip of that line. A polycommit that CI skipped
is tested first, and a failure stops everything before anything is published.

Both commands are safe to run again after an interruption. Members that already got
their stable version are skipped.

A release does not run `ppack version` because that would commit to members, and the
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
  says so, and nobody keeps a list of what changed. `ppack version` acts in a
  workspace, so it first brings the packages under the path up to date.
- **With a path, an unchanged package is left alone** by both commands.
- **`ppack publish` with a path** publishes every changed package under it, and
  first the packages those depend on that lack a stable version, wherever they are.
- **`ppack version` with a path** raises `minor` or `major` in every changed package
  under it, each from its own number. An exact number is given to one package or to
  a lockstep group.
- **A package in a lockstep group is raised with its group,** whichever of them is
  named.
- **Three things cannot be detected, and are stated.** Whether a package is
  published at all is its `"private"` mark. Whether it is also published outside
  is its `"access"` mark. Whether a change is minor or major is what `ppack version`
  is told.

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
- **Inside a workspace the ranges choose nothing.** polypack links every internal
  package, either to its source checkout or to one exact artifact. This is also what makes snapshots usable at all, since a
  prerelease version never satisfies an ordinary range.
- **A declared range is always met by a published version.** A push is refused
  where a member declares an internal dependency with a range that no stable
  version in the registry meets. Every committed state of a member therefore
  installs alone, and the member's own package manager can always bring its
  lockfile up to date.
- **A member that starts to use something new in another member raises its range
  afterwards.** Inside the polyrepo it gets the current build whatever its range
  says, so both changes can go in one push. The range is raised once the new
  version is published. Until then it admits a version the member no longer works
  with, and polypack cannot see that.
- **A new package is published before another member declares it.** Packages of
  one member can depend on each other at once.
- **A member that waits before it takes new versions exempts our own packages.**
  Many members take no third-party version that is younger than some days. Such a
  member names our packages as exempt, or its package manager refuses a version of
  ours that was just published.
- **So the ranges are kept true by a check at publishing.** A member gets a stable
  version only if every internal dependency it declares is, in the same polycommit,
  at a stable version that satisfies the declared range. Otherwise an outside user
  could not install the combination that was built. This is why publishing a member
  first publishes what it depends on. When a range no longer fits, publishing is
  refused until the dependent's owner changes the range in a commit of their own.
- **A lockstep group** is a set of packages that share one declared version and are
  published as a unit. When any package of the group gets a new stable version,
  every package of the group is published at that version, including the unchanged
  ones. Dependencies inside the group are stamped to that exact version and are
  left out of the digest. This is the only place exact pinning is used, and the
  only case where unchanged content gets a new stable version.

### Between the packages of one member

pnpm lets a package name another package of its member without a version, as
`workspace:`. A published package has a version there. npm has no such form, and a
member that uses npm says the same with an exact version.

- **`workspace:*` means exactly this one, so the two packages are in one lockstep
  group.** In perfect-memory, `@perfect-memory/type` names
  `@perfect-memory/numeric` this way. The two are published together, at one
  number, and `type` is published naming `numeric` at that number.
- **A group is everything that is joined this way,** through any number of
  packages. A member whose packages all name each other with `workspace:*` is
  published whole, at one number.
- **The packages of a group declare one version.** A push is refused where two of
  them differ, and names each package with its number. `ppack version` with an
  exact number writes that number into all of them.
- **A group has a stable version when one number names the content of every
  package of it.** Where none does, the whole group gets a new number. A package
  of a group can so hold content that has a number already, and get another.
- **polypack writes the number in.** When pnpm packs, it writes the version that the
  other package declares, and npm packs the number that the source has.
  Publishing gives numbers without a commit, so the
  declared number can be behind the one the group gets. Left as packed,
  `@perfect-memory/type` 1.0.1 would name `@perfect-memory/numeric` 1.0.0.
- **Nothing else in the package changes.** polypack writes the package's own number
  and the group's into `package.json`. Every other byte stays as it was packed,
  and where the declared number is the one given, nothing is written.
- **`ppack version` raises every package of the group,** in their `package.json`
  files. In a member that uses pnpm nothing else changes: pnpm's lockfile holds no
  number of the member's own packages.
- **A raise with nothing else changed publishes nothing.** The numbers are left
  out of the digest, so the content of the group still has its stable version.
- **`workspace:^` and `workspace:~` are ranges like any other.** They are published
  as pnpm writes them, as `^` or `~` of the version that the other package
  declares. The two packages keep their own numbers, and the check at publishing
  holds for the range.
- **Such a range follows a raise at once.** When the named package is raised to
  1.1.0, pnpm writes `^1.1.0`, which is new content for the package that names
  it. Where the named package has not changed otherwise, it keeps its old number,
  no published version meets the range, and publishing is refused until it
  changes too. None of our repositories uses `workspace:^` or `workspace:~`.
- **In a member that uses npm, an exact version means what `workspace:*` means.**
  A published package that names another published package of its member at one
  exact number is in one lockstep group with it. In agent-village-goodies,
  `@agent-village/jira` names `@agent-village/jira-contracts` as `0.0.1`.
- **A range there is a range like any other.** The packages of burpanet name each
  other with `^1.2.12`, and keep their own numbers.
- **The exact number is the one that the named package declares.** A push is
  refused where it is another. npm takes the package from the member only where
  the number fits, and otherwise asks the registry for it.
- **In such a member `ppack version` also writes the new number where the packages
  name each other,** and has the member's npm bring the lockfile up to date, in
  the same commit. npm's lockfile holds the number of each of the member's own
  packages. npm does this without asking the registry.
- **Only published packages count.** A package marked `"private"` is in no group.

## Public packages

Some packages are installed by people outside the polyrepo. burpanet is one. Such a
package is in two registries: the private one, like every package, and the public
one.

- **A package states that it is public,** with `"publishConfig": { "access":
  "public" }` in its `package.json`. It is a decision, so it is stated and not
  worked out. A package that does not state it stays in the private registry.
- **A stable version of a public package is in both registries.** `ppack publish`
  and `ppack release` send it to both, and neither is finished before both have it.
  So a release sends every changed public package out.
- **Only stable versions leave the polyrepo.** A snapshot never does.
- **Both registries hold the same file,** with one checksum.
- **A public package depends only on public packages.** Every internal package it
  needs to run has to be public too, or nobody outside could install it. Otherwise
  publishing is refused. What it needs only for building does not count, because
  an install from outside does not bring it.
- **A per-platform package says for itself that it is public,** like any package.
  A public package that names a private one is refused, as above.
- **The public registry is sent to first.** It can refuse for reasons of its own,
  and nothing sent there can be taken back. A refusal leaves nothing published. If
  the private registry fails afterwards, running the command again completes it.
- **A number taken in either registry is taken.** Versions that reached the public
  registry before the package joined the polyrepo count.
- **A public version cannot be withdrawn.** It can only be marked as deprecated.
- **Only the build service can publish to the public registry.** No developer
  holds that right.

### The first time

The line in a `package.json` can be added by anyone who may commit to the member,
and a public version cannot be taken back. So the line alone sends nothing out.

- **A package goes public only after one of its owners has confirmed it,** by
  name, with `ppack allow-public <package>`. The command publishes nothing.
- **It is confirmed once.** Every later version goes out without asking.
- **Until then nothing of it is published.** `ppack publish` and `ppack release` stop
  before they publish anything, and name every package that waits for its owners.
- **Each package is confirmed by its own owners,** also when it is the publishing
  of another package that asks for it.
- **A path confirms nothing.** The command takes one package name, and the package
  has to state that it is public.
- **A per-platform package is confirmed by name,** like any package.
- **The confirmation is recorded in the meta-repository,** with who gave it, where
  every developer can read it.

### Names

- **A package's name is its own choice,** with one limit: a package that another
  member depends on, and that is not public, has a scope. burpanet keeps its name
  by being public. `flow-core`, which agent-village-flow depends on, gets a scope
  or becomes public.
- **The limit is the package manager's.** A stock npm or pnpm can send a scope to
  a second registry, and nothing finer. Our registry answers only our names. So
  a private name without a scope would be asked for at the public registry, in a
  member that is cloned alone.
- **A package that no other member depends on can do without a scope,** public or
  not. Nobody looks its name up.
- **A push is refused where a member depends on a package of another member that
  has no scope and is not public.** It names both packages.
- **The name of a public package has to be ours on the public registry.** Before a
  package goes there for the first time, the build service checks that the name is
  free or already belongs to the polyrepo's account. Otherwise it refuses.
- **Inside a workspace polypack looks no internal name up at all.** See
  `workspace-root.spec.md`. What a package is called changes nothing there.
- **Alone, a member installs with its own package manager, which looks names up.**
  It sends a scope to the registry that the member names for it in its `.npmrc`,
  and every other name to the public registry.
- **Our registry answers only our names.** For any other name it says that there
  is no such package. It fetches nothing from the public registry, and keeps
  nothing of it.
- **A scope goes to one registry, whole.** A member cannot take one package of a
  scope from our registry and its neighbours from the public one.
  perfect-memory-research holds its own `@duckdb/node-bindings` and takes
  `@duckdb/node-api` from the public registry. Its own package is so not
  published, or gets another scope.
- **A member that depends on a private package names our registry for its
  scope,** in its own `.npmrc`. A push is refused where it does not, because the
  member would not install alone.
- **npm writes our registry's address into the lockfile for each package of
  ours.** So the address of the registry has to last.

### What an install from outside gets

Someone outside installs a public package with their own package manager, by its
ranges. The polycommit pins nothing for them.

- **Internal dependencies** resolve to stable versions inside the declared ranges.
  The check at publishing makes sure that the combination that was built and tested
  is one of them.
- **Third-party dependencies** resolve the same way. So a public package is
  published only if the version its member's lockfile gives each third-party
  package it needs to run is inside the range it declares.
- **The same result is promised inside the polyrepo only.** An install from outside
  can pick a newer version inside a range, and nobody has tested that combination.
  This is what a range means everywhere.

## Third-party packages and the toolchain

Each member's own lockfile says which third-party packages the member gets: the
exact version and checksum of each, and for every dependent the version that each
of its dependencies resolves to. Inside the polyrepo a member gets exactly that, as
it does when it is cloned alone.

- **The lockfile is the member's own,** in the form its package manager writes.
  polypack reads it and never writes it.
- **A member decides for its own packages,** and for the third-party packages they
  reach. Two members can hold different versions of one third-party package. They
  can also give the same version of it different dependencies.
- **What a lockfile says about an internal package is not followed,** nor what it
  says about the packages reached through one. Inside the polyrepo the polycommit
  decides which build of an internal package is used, and that package's own
  member decides what it gets.
- **The same in every mix.** A package gets what its member's lockfile says,
  whether the member is held as source or as a package. A source member also
  brings what it needs to build, its compiler included. For a packaged member the
  build record carries what its packages need to run, taken from that lockfile.
- **A member with dependencies has a lockfile, and it covers everything the member
  declares,** internal packages too. Without that the member would not install the
  same way twice alone either. A push that leaves the lockfile behind is refused.
  It is the check the member's own package manager makes.
- **A change of a third-party version is a commit in the member,** made the
  member's own way. It gives a new polycommit like any other change.
- **The third-party set of a polycommit** is all of this together. It is worked
  out from the member commits and recorded nowhere else.

A change to the toolchain coordinate is a new polycommit too. A new Node or a new
polypack changes the inputs of every member, and they are built again when next
needed. A new builder image changes the inputs of the members that compile native
code for its platform.

### Where third-party packages are kept

The build service keeps every third-party package that a build has used, for good.
A build can so be made again, and a workspace installed, after a version is
withdrawn from the public registry.

- **A file is kept under the checksum its lockfile gives.** Two members that name
  the same file share it.
- **The service fetches a file once,** from where the member's package manager
  would take it, and verifies the checksum. After that it takes the file from its
  own store. It fetches before a build starts. The build itself has no network.
- **It keeps what the lockfile names for every platform,** not only what it
  installs for its own build. The lockfile of perfect-memory names
  `@esbuild/linux-x64` and `@esbuild/darwin-arm64`. A build on Linux installs the
  first, and a workspace on a Mac needs the second.
- **A workspace takes a file from the service where the service has it,** and
  otherwise from where the member's package manager would take it. The second
  holds for a dependency that a developer has added and not yet pushed.
- **The build service asks by checksum, never by name.** So no name can be
  answered with the wrong package there.
- **A package of ours from outside the polyrepo is given to those who may read it
  in the registry,** and to nobody else.
- **What an install script fetches for itself is not kept.**
- **A member's package manager is kept the same way,** at every version that a
  build has run.

### A package of ours from outside the polyrepo

A package can be ours and still come from a repository that is not a member. To the
polyrepo it is a third-party package.

- **Its own repository builds and publishes it,** by its own means. polypack neither
  builds it nor gives it a version.
- **A member declares a range for it, and the member's lockfile pins it,** like any
  third-party package. No path leads to its repository.
- **It can lie in the private registry,** beside the internal packages. Its name is
  not an internal name.
- **Where it asks for a package that the polyrepo holds, it gets the polyrepo's
  build.** A workspace has one copy of each internal package, whoever asks for it.
  The range it declares for that package chooses nothing inside a workspace.
- **Nothing builds it again when an internal package it uses changes.** It runs
  against what the polyrepo holds. Only the tests of the members that use it show a
  break.
- **Nobody but the build service publishes under an internal name.** The private
  registry refuses it, so a repository outside cannot bring in a second package
  under a name the polyrepo holds.

## What is kept

| Thing | Where | For how long |
|---|---|---|
| A stable version's package | the registry, and for a public package the public registry too | for good |
| A build record | the build service | for good |
| A release record | the meta-repository | for good |
| A snapshot's package | the build service's cache | until dropped; rebuilt on request |
| A third-party package that a build has used | the build service | for good |
| A builder image that a build has used | the build service | for good |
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
  through polypack and recorded where every developer can see it. A tag in a member is
  invisible to everyone who lacks that member's source.
- **Snapshot names taken from the member's commit.** One commit can build to
  different content under a different toolchain or a changed dependency, and the
  two would collide on one name. Several commits can also build to the same content,
  which would then get several names.
- **Snapshot names taken from the polycommit.** An unchanged member would get a new
  version at every polycommit.
- **The tarball checksum as the test for change.** It contains the version, so it
  changes whenever the name does.
- **A range that only an unpublished version meets.** The range would be honest at
  once. But the member would not install alone until that version is published,
  and its own package manager could not change its lockfile in that time.
- **A repository as a member for the sake of one of its packages.** All its packages
  would become internal names, and it would have to build as a whole on the build
  service. One package that members need is published by its repository and used
  as a third-party package.
- **Third-party versions recorded in the polycommit,** apart from the members. A
  member would get one set of packages alone and another in the polyrepo.
- **Native tools that a member brings as packages,** pinned in its lockfile like its
  TypeScript compiler. A member would choose them itself. But no package holds
  Apple's compiler and SDK.
- **A native package for the polycommit's Node only.** Nothing more would be
  compiled or tested. But a package whose native code fits one line of Node would
  lose its users on every other line.
- **Node headers that a member names and the build service fetches before a
  build,** like third-party packages. A member would keep its own pins. But polypack
  would need a declaration of its own to read them from.
- **A native compiler that is not recorded.** A builder would have whatever it has.
  But a dropped snapshot could not be made again to the recorded bytes once a
  builder changes, so every native snapshot would have to be kept for good.
- **A Node of its own for every member,** stated by the member like its package
  manager. No member would hold another back. But a product runs in one process
  under one Node, and its members would be tested under versions they never run
  together on.
- **Third-party packages kept nowhere of ours.** Nothing would be stored. But every
  old build would depend on the public registry keeping every version.
- **A registry that answers every name,** which passes every name that is not
  ours on to the public registry and keeps what it gets. A member could send all
  its names to it, and a private package could do without a scope. It worked
  when it was tried with the registry's own code. But the registry would stand
  between every member and the public registry, for every install.
- **Placing a private package without a scope through polypack alone.** The registry
  would stay as it was. But a member that needs such a package would not install
  when it is cloned alone.
- **A developer's machine building what others install.** Its toolchain is not
  controlled, and the developer may not hold the source of what depends on the
  change.
- **A stable version of a public package that stays private until someone sends it
  out.** A public package that depends on it could then be published although
  nobody outside can install what it was tested with.
- **A release that waits until the owners of every changed public package have
  published it themselves.** Every release would depend on all of them. What a
  release sends out is tested, and its number follows the declared version.
- **A list of public packages kept in the meta-repository.** Whether a package is
  for the outside is a decision about that package, and belongs with it.
- **The line in `package.json` as the only step to going public.** One commit, by
  anyone who may commit to the member, would send code out for good.
- **The releasing group approving a package's first public version.** A member's
  owners would depend on that group to bring out their own product.
- **A scope on every internal name, or on every private one.** A stock package
  manager could then send all our names to our registry by their scope alone.
  But it would rename products that are known by their names. Only a private
  package that another member depends on needs one.
- **A list of our scopes in the meta-repository,** with a push refused under any
  other scope. A stranger could then own no scope that we publish under. But polypack
  would decide what a package may be called.
- **A range where a package says `workspace:*`.** Each package would keep its own
  number, and fewer versions would be made. But the published package would say
  something else than its source, and admit versions it was never built with.
- **No lockstep groups in a member that uses npm.** `workspace:*` would be the one
  way to say it. But a package of such a member could name its per-platform
  packages by a range only, and a range can pair it with a native file from an
  older build.
- **Moving a member to pnpm so that it can say `workspace:*`.** There would be one
  way to say it. But a member's package manager is its own choice.
