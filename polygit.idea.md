# Polygit: many repositories used as one

Polygit lets a set of separate git repositories be developed, versioned and built as
if they were one monorepo. The repositories stay separate, and nobody needs the
source of all of them.

Two words name its two sides.

- A **polyrepo** is the shared thing: the member repositories together with a small
  meta-repository that records how they fit together. It has branches, a main line
  and releases, and it is the same for everyone.
- A **workspace** is one copy of a polyrepo on one machine: a folder that holds the
  meta-repository's checkout (`.polygit/`), the members held as source, and the
  other members as installed packages. A workspace is to a polyrepo what a clone is
  to a git repository.

A **member** is one repository of the polyrepo. It holds one **package** or several,
and lists them itself.
Source is committed, held and withheld by member. Building, versions and publishing
go by package. Most members hold one package, and the text then says "member" for
both.

Everything rests on one record. A **polycommit** is a commit in the meta-repository
that names the exact commit of every member repository. Everything a build depends
on is recorded there, so the package for any member at any polycommit is well
defined before anyone has built it. A build service builds it the first time someone
needs it. Every member can therefore be held in two ways, as source or as a package,
and a workspace builds to the same result whichever way each member is held.

## Why not one real monorepo

- There are about a hundred repositories. Some are standalone products (burpanet,
  inkslinger, rescriber), as loosely coupled to the rest as React is to Facebook.
  They have their own users, their own release rhythm and their own version numbers.
- Most developers do not have the source of every repository. Source is withheld to
  prevent theft. Typically 5 to 40 of the hundred are missing for a given developer,
  who must still build and run everything. Every developer can install every
  package; not every developer can clone every repository.

A monorepo gives everyone all the source, under one history and one version. Git
submodules and manifest tools (Google's `repo`, `west`, gitgrip) pin or drive many
repositories at once, but none of them can let a package stand in for a repository
that is absent.

## What it has to deliver

1. **Exact checkout.** Every member at a recorded commit, so a build can be repeated
   without picking up anything unintended.
2. **A private npm registry** that holds the official versions.
3. **With or without source.** Each internal dependency resolves either to a
   checked-out repository or to a package.
4. **The same result** whichever way each member is held.
5. **Fast.** Code runs straight from source. Nothing is published first.
6. **One step** to clone, pull or push across all repositories.
7. **New members arrive by themselves** on the next clone or pull.
8. **No waste.** Nothing is built, published or stored unless someone needs it.
9. **Early or tested, by choice.** A developer follows a branch as it is pushed, or
   only as far as it has passed CI.
10. **Every member builds its own way,** with its own command and its own compiler
    version. No build runs across members.

## The polycommit

A polycommit records:

- the members: the path and origin of each repository;
- the exact commit of each member, and the branch a developer lands on there;
- the toolchain: Node, the package manager, the protection tools, and pgit itself;
- the exact third-party packages, compilers among them, and which version of each
  every dependent gets.

That is everything needed to build every member. The commit is the only exact
coordinate. A branch moves, so it says where a developer continues working and is
never what a build resolves through.

## Two ways to hold a member

- **Source.** The repository is checked out under the workspace root, linked into
  the workspace and built locally.
- **Package.** The member's packages are installed, built from the recorded commit.
  No source is present.

Which members a developer holds as source is a local choice and is never committed.
By default it is every repository they are able to clone. A repository they cannot
clone is held as a package, and that is a normal state, not an error.

The mixed workspace is the normal case. All members as source and all members as
packages are only its two ends, and work the same way.

## Built when first needed

A push publishes nothing, and by itself it builds nothing. Most combinations of
member and polycommit are never installed by anyone, so building them all would
load the servers and fill the disks for no one's benefit.

- **The build service** is pgit running on a server that holds the source of every
  member. A developer's pgit asks it for a member at a polycommit. If nobody has
  asked before, it builds the package then, records the result, and keeps it in a
  cache.
- **A build is done once.** Every later request for the same thing is served from
  the cache.
- **The cache has a size limit.** Anything dropped from it can be built again, and
  the rebuild must match the recorded result or it is refused.
- **CI is an ordinary requester.** Testing a polycommit asks for whatever changed,
  which leaves that polycommit built and ready for everyone else.

This has two costs. The first person to need a member at a new polycommit waits for
its build. And nothing shows that a polycommit builds until something asks for it.
Both fall on the hot channel only (see "Hot and cold"). Everything on cold was built
when CI tested it.

## Every package builds itself

How a package is built is its member's business. pgit decides only when.

- **Its own command, its own compiler.** A package is built by the compiler it names
  among its dependencies, or by a build script it states where its build is more
  than the compiler. Two packages can be on different compiler versions. pgit never
  runs one build across packages.
- **The same build in both places.** A workspace builds a package with the command
  the build service uses.
- **Nothing that can be worked out is committed.** The order packages build in, what
  can run at the same time and which packages have changed all follow from what the
  repositories already say. A hand-kept copy would go wrong without anyone noticing.
- **What cannot be worked out is stated once.** A member lists which of its folders
  are packages, because a folder can as well be a fixture or an example.
- **A build is decided by what it is made from.** Every build has a fingerprint of
  all its inputs. A package is built when something needs it and no build with its
  fingerprint exists. No timestamp and no file-watcher event decides anything.
- **What is not declared is not there.** The worked-out order is only right if
  every dependency is declared. An undeclared one therefore makes the build fail,
  in a workspace and on the build service.
- **Native code is built per platform, by the build service.** A package with
  native code comes as one package per platform, and its main package picks the one
  that fits the machine. Nothing is compiled when a package is installed.

Details are in `builds.spec.md`.

## The same result either way

This is the invariant the rest exists to protect, so it is stated exactly.

- **An artifact depends only on recorded things:** the member's commit, the
  toolchain, and the artifacts of the packages it depends on. The build service
  builds it once. Anyone holding that member's source can build it again and get the
  same content. `pgit verify` does exactly that and compares the content digest
  with the recorded one.
- **Running from source differs only in form.** A member that has opted in to
  protection (see `protection.idea.md`) is protected in its package and plain when
  run from source. Its behaviour is the same.
- **One copy of each internal package.** However a member is held, the whole
  workspace resolves each internal package to a single place. A packaged member that
  depends on a member held as source uses that source.
- **Third-party packages resolve identically in every mix.** They come from the set
  the polycommit records, never from what a developer's machine happens to choose.
- **Node and the browser resolve alike.** No bundler is involved. A generated
  import map gives every package the same dependencies in a browser that it has in
  Node.
- **What is delivered is always made of built packages,** never of a developer's
  working folder.

The guarantee holds for a pushed polycommit and a clean working tree. While a
developer has edits that are not pushed, the workspace is **provisional**: packaged
members that depend on the edited member were built before the edit. They now run
against the edited code without having been compiled or tested against it, so a
change can compile locally and still break them. Once the edit is pushed, those
members can be built against it on request.
The build service and CI are the only places where a change is built and tested
against members the developer cannot see.

## Fast

Members held as source are linked, not installed. A package is built again only when
what it is made from has changed, and independent packages build at the same time. A
package the build service has already built is fetched instead of built, so a new
workspace compiles nothing. Running code never waits for a publish. Git operations
run across members in parallel.

## Versions and releases

Two kinds of name answer two different questions.

- A **package version** belongs to one member. It is semver, and it says what
  changed in that product and whether it is compatible. It changes only when the
  member's package content changes, so burpanet 3.4.1 stays 3.4.1 through any number
  of releases in which burpanet did not change.
- A **release** belongs to the polyrepo. It is an immutable name, such as
  `2026.12.0`, on a tested polycommit, and it says which combination was built and
  tested together. It is never an npm version. A Linux distribution works the same
  way: one release name, and every package in it keeps its own version.

A package built on demand gets an automatic **snapshot** version, named from its
content. Snapshots live in the build service's cache and never enter the registry.

An official, **stable** version is created only on purpose, and only stable versions
enter the registry. Three commands do this, and each means what its name means
elsewhere:

- **`pgit version`** raises the number in a member's `package.json` and commits it
  there. It says "new features" or "breaking". It publishes nothing.
- **`pgit publish`** gives one member its stable version in the registry, together
  with the members it depends on that lack one. This is how a product is released
  on its own schedule.
- **`pgit release`** names the polycommit and publishes every member that lacks a
  stable version. A release contains only stable versions, never a snapshot.

`pgit version` and `pgit publish` take one package by name, or a path, which means
every package under it that has changed. What has changed is known from content, so
nobody keeps a list of it.

Publishing and releasing need no commit in any member. They give stable names to
content that was already built and tested. People decide minor and major with
`pgit version`; patch numbers are assigned automatically.

A build that changes nothing publishes nothing. A commit that touches only
documentation, tests or CI configuration produces no new version. A compiler upgrade
that changes the output does.

Members that truly are one thing may share a version as a **lockstep group**. The
default is independent.

Details are in `versioning.spec.md`.

## pgit builds and publishes

The tool that records which version belongs to which commit is also the tool that
produces the package. If something else built the package, the record would be a
claim that nothing checks. pgit runs one fixed pipeline (build, protect, pack,
record, and for a stable version publish) and calls each member's own configured
tools for the steps.

Only the build service builds what other people install, and only it publishes. A
developer's machine never does, because a version must map to one commit built by
one known toolchain.

pgit is also the package tooling, despite its name. It reads and writes
`package.json`, generates the workspace root, drives the package manager, and raises
a member's version. There is no second tool to keep in step with it.

Who may do what follows from what each act changes.

- **Raising a version** is an ordinary commit in the member. Whoever may commit
  there may do it.
- **Publishing a member** is for that member's owners.
- **Releasing** is for a small named group, because a release names a combination
  for good, on everyone's behalf.

The build service does the publishing, so it is also what checks the permission.

A release publishes whatever the cold tip holds. A member's declared version
therefore has to be right for what is on the branch: a new major is raised in the
same change that breaks compatibility, not before it.

## What it is built on

- **pnpm** is the package manager that pgit drives.
  - It keeps each file once on disk and links it into place, so a further
    workspace, worktree set or preview costs almost nothing.
  - A member can only import what its own `package.json` declares. An undeclared
    import fails in the workspace, not later for whoever installs the package.
  - Its overrides can pin any dependency of any dependent, which is what the
    generated workspace root needs. See `workspace-root.spec.md`.
- **Verdaccio**, self-hosted beside the build service, is the registry.
  - A server is needed for the build service anyway.
  - The registry holds only stable versions, so it stays small.
  - Its access rules go by package name and user group, and know nothing about
    repositories.
  - It keeps copies of the third-party packages it has served, so the recorded
    ones stay installable.
- **burpanet** carries what pgit and the build service say to each other. The build
  service is a burpanet host, and pgit sends it requests. It is what we use between
  processes and machines everywhere else.
- **TypeScript's language server** shows the editor the source of every other
  package held as source, through a configuration that pgit generates. Building is
  not its job. Every package is built by its own compiler.
- **git** names content. The fingerprint of a build uses the names git already has
  for a package's files.

## Withheld source stays withheld

Lacking source is a security boundary, not a convenience. Four things follow.

- **Packages are readable per package, separately from repository access.** That
  separation is the boundary, in the registry and in the build service alike.
- **Nothing that reaches a developer may contain source they are not given.** Not
  the package, not a source map or declaration map, not a report about a member they
  cannot read.
- **Making a package hard to read is always opt-in.** By default a package is the
  member's compiled output, which is readable JavaScript close to its source. A
  member's owner can ask for minification or obfuscation, and it then applies to
  every package of that member, snapshot and stable version alike. See
  `protection.idea.md`.
- **The build service holds all the source.** Apart from the repositories
  themselves it is the one place that does, and it hands out packages only.

Protection raises the cost of reading code. It does not stop a package that runs on
someone's machine from being copied and run.

## Hot and cold

Two needs pull in opposite directions. Developers who work closely together want
each other's commits at once. Developers who work on isolated tasks, who cannot
afford disruption, or who lack the source to fix what breaks, want only what has
passed CI. Both are served from the same branch, through two **channels**.

Every branch of the polyrepo has two tips.

- The **hot** tip is the latest push.
- The **cold** tip is the latest polycommit that passed CI.

The cold tip is always an earlier point on the same history. It can only run behind
the hot tip, so it never needs merging or any other care. CI moves it forward.

A workspace follows one channel, and its developer can switch at any time.

| Channel | Pulls | Pushes to |
|---|---|---|
| hot | the hot tip | hot |
| cold | the cold tip | hot |

- **Every push goes to hot.** Nothing reaches cold except by passing CI.
- **Pushing from cold does not bring hot in.** pgit combines the developer's change
  with the hot tip as it pushes, member by member, and leaves the workspace as it
  was. Only a real conflict in a member the developer changed makes them look at
  the hot version of that member.
- **Cold is already built.** CI built what it tested, so nobody on cold waits for a
  build, and nothing on cold fails to build.
- **A channel is not a branch.** A branch is a separate line of work that someone
  has to merge. A channel is a view of one line, and every branch has both.
- **Stable versions and releases come from tested polycommits only.**

The cost is that one broken push holds the cold tip back for everyone on that
branch until it is fixed or reverted. Developers on cold are delayed, not broken,
and CI says which push broke it.

- **Anyone on the branch can revert a broken push,** with one command and without
  waiting for its author. CI can be set to do it by itself in clear cases.
- **A push is finished when it has reached cold without being reverted,** not when
  it is sent.
- **A revert cannot be forgotten.** While a developer has a push that was reverted
  and has not dealt with it, pgit runs no command for them. They bring the change
  back, give it up, or postpone for one command at a time.

Details are in `channels.spec.md`.

## Clone, pull, push

pgit's git operations act on a whole workspace at once.

- **Clone** creates a workspace from the meta-repository: every member at its
  recorded commit, as source where the developer has access and as a package where
  not. A new workspace starts on the cold channel, where everything is built.
- **Pull** advances to the tip of the workspace's channel. Packaged members are
  fetched at their new commits. On hot they are built first if nobody needed them
  before, and if one does not build, the pull stays where it was and says which. On
  cold they are built already. Members added since the last pull appear by
  themselves. A member that has left the polycommit stays on disk untouched and is
  no longer a member.
- **Push** goes to the hot tip. It sends the members first and the meta-repository
  last, so no polycommit ever names a commit that nobody can fetch. If the hot tip
  has moved on, the two are merged as part of the push. A push changes nothing in
  the workspace.
- **Merging** two polycommits is a three-way merge per member. A member changed on
  one side takes that side. A member changed on both sides gets an ordinary git
  merge in that member, and a person is needed only when it conflicts.

A worktree set or a preview is a complete workspace of its own. Its members resolve
to each other, never to the main checkout.

## Invariants

- **Exact by commit.** A build resolves every member through its recorded commit,
  never through a branch name.
- **One polycommit, one set of artifacts.** An artifact depends only on what the
  polycommit records.
- **Built once, when first needed.** A push by itself builds, publishes and stores
  nothing.
- **A dropped build can always be built again,** and must come out identical.
- **One copy of each internal package** in a workspace, however its members are held.
- **Nothing committed in a member names a path.** A package's `package.json` lists
  internal dependencies as ordinary packages, and its build configuration names no
  other package. What pgit generates from the polycommit decides between source and
  package. No `file:../x` appears in a member.
- **A package is built by its own command,** the same in a workspace and on the
  build service.
- **Nothing that can be worked out from the repositories is committed to any of
  them.**
- **A build is decided by its inputs,** never by a timestamp or an event.
- **An undeclared dependency makes a build fail.**
- **Installing compiles nothing.** Native code is compiled by the build service,
  once per platform.
- **Lacking source is a normal state.** Nothing fails because a developer cannot
  clone a member.
- **Withheld source stays withheld.** Nothing a developer receives contains source
  they are not given.
- **Only the build service builds what others install, and only it publishes.**
- **The registry holds only stable versions.**
- **A version number means one content, for good.** A number is never reused, and
  content that already has a stable version never gets another.
- **A release contains only stable versions,** and creates the ones that are
  missing.
- **A release is immutable and complete.** Everything it names is kept for good.
- **Publishing and releasing change no commit.** The polycommit that was tested is
  the one released.
- **Only a tested polycommit is published or released.**
- **Push is ordered.** Members reach their origins before the meta-repository names
  them.
- **Every push goes to hot.** Only CI moves a cold tip, and only to a polycommit
  that passed.
- **Cold only runs behind hot.** The cold tip of a branch is always a point in the
  history of its hot tip, and the history of a branch is never rewritten.
- **A push changes nothing in the workspace.**
- **A push that builds on a reverted change is stopped.**
- **A developer with a rejection runs no pgit command** until they reopen or
  abandon the change, or postpone, for one command.
- **No commit is ever lost.** A revert adds commits and removes none.
- **A workspace resolves within itself.** This includes worktree sets and previews.

## Rejected

- **Building and publishing on every push.** Most builds would never be installed by
  anyone. The servers would be loaded and the registry filled for nothing.
- **One global version for everything.** It gives unchanged products new numbers,
  and a breaking change in one member would raise every other product's major
  version. The release carries the global name instead.
- **A bare content hash as the version.** It reproduces perfectly and tells a
  product's users nothing about compatibility.
- **A release that contains snapshot versions.** What a release names should be
  permanent and say something about compatibility.
- **Writing the published number back into each member at release.** It needs
  commits in every changed repository, and the polycommit released would no longer
  be the one tested.
- **Pinning internal dependencies to exact versions when publishing loosely coupled
  products.** The published package would then depend on the whole polycommit, and
  one unchanged commit would come out as many packages that differ only in number.
- **`file:../x` in a member.** It fixes a workspace layout into a repository that
  must also build on its own from the registry.
- **Publishing from developer machines.** Their toolchains are not controlled, and
  a version would stop mapping to one commit.
- **Treating "source for everything" as the main case.** Most developers lack some
  source, so the mixed workspace is what the design is built around.
- **The tested line as a branch of its own,** which changes land on through a gate.
  Close collaborators would have to create and merge a branch just to share early,
  and the tested line would itself need managing. A gate would keep one broken push
  from delaying everyone else. That was given up so that cold needs no care.
- **Two origins, one hot and one cold.** Everything on cold is already on hot. A
  second origin would be a second copy of every repository, to say what two tips in
  the meta-repository say.

- **One committed lockfile for all workspaces.** A lockfile says which packages are
  local, so every mix of source and package has its own. The polycommit records the
  resolutions, and each workspace's root is generated from them.
- **One build run across all members,** such as TypeScript's build mode over a whole
  workspace. It forces one compiler version on every product, and builds a package
  differently in a workspace than on the build service.
- **A build order kept by hand,** in a script or a project file. It repeats what the
  packages' dependencies already say.
- **Compiling native code when a package is installed.** The package would carry
  its native source, the compiled files would be covered by no digest, and every
  machine would need a compiler.
- **npm as the package manager.** It copies every package into every workspace, and
  its flat `node_modules` lets a member import what it never declared.
- **A registry where reading a package follows access to its repository.** Withheld
  source depends on the two being separate.

## Open questions

- **How a package with native code says which of its files are compiled per
  platform,** and whether the compiler for them is part of the recorded toolchain.
- **How the build service confines a build** to the files it is given.

## See also

- `versioning.spec.md`: building on demand, content identity, how versions are
  assigned, publishing and releases.
- `channels.spec.md`: the hot and cold tips, what CI does, pull, push and merge, and
  reverting a push.
- `builds.spec.md`: how the packages are found, how each is built, how a build is
  decided, and what makes an undeclared dependency fail.
- `workspace-root.spec.md`: what pgit generates so that every mix installs and
  resolves the same, and what the editor is given.
- `protection.idea.md`: opt-in minification and obfuscation of a member's package.
