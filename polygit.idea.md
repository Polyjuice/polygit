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
Source is committed, held, withheld and built by member. Versions and publishing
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
10. **Every member works on its own.** Its tools, its configuration, its build and
    its tests are its own, and it does not have to know that it is part of a
    polyrepo. No build runs across members.
11. **Products for the outside.** A package that people outside install goes to
    the public registry too, as the same file.

## The polycommit

A polycommit records:

- the members: the path and origin of each repository;
- the exact commit of each member, and the branch a developer lands on there;
- the toolchain: Node, the protection tools, polypack itself, and for each platform
  the builder image that native code is compiled on;
- the version of pgit that goes with it.

Third-party packages are not in it. Each member's own lockfile names the exact ones
the member gets, and the polycommit names the commit that holds that file.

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

- **The build service** is polypack on our own machines. Its builders hold the
  source of every member. A developer's polypack asks it for a member at a
  polycommit. If nobody has asked before, it builds the package then, records the
  result, and keeps it in a cache.
- **It is made of village services,** hosted in Agent Village extensions like
  the other services of our cluster. One answers the requests, keeps the records
  and hands out the packages. Builders build and test. See "What it is built on".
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

## A member works on its own

A member is an ordinary repository. Cloned alone, without pgit or polypack, it
installs, builds and tests with its own commands. It does not have to know that it
is part of a polyrepo.

- **Its tools, its configuration, its build and its tests are its own.** polypack
  asks for no file name, no layout and no name in them, and for two settings: where
  its package manager finds our packages, and for pnpm that it does not install
  before a script.
- **polypack writes nothing into a member** but what the member's own install and
  build write there.
- **A member names nothing outside itself except packages.** No path leads from it
  to another repository.
- **Its own lockfile decides its third-party packages,** and its own package
  manager's layout decides where they lie, in the polyrepo as when it is cloned
  alone.
- **Every committed state of a member installs alone.** A range it declares for
  another member's package is always met by a published version. A member that
  starts to use something new raises its range once that is published.
- **What spans members is worked out, and committed nowhere.** The order members
  build in, which packages have changed and where each member lies in a workspace
  all follow from what the repositories already say. A hand-kept copy would go
  wrong without anyone noticing.

## How a repository comes in

A repository becomes a member once it works on its own: nothing in it reaches
another repository by a path, and it installs alone.

- **Its paths become ranges first.** A dependency such as `link:../x` or
  `file:../x`, and a path into another repository in a configuration, give way to
  a package and a range that a published version meets. heidi takes
  `@perfect-memory/embedded` through `link:../perfect-memory/engine-embedded/main`
  today.
- **Repositories come in from the bottom.** One that reaches nobody can come
  first, and then one that reaches only members. burpanet reaches no other
  repository in its dependencies. Two `paths` in its `tsconfig.base.json` lead
  into `functional` and `rescriber`, and go first. naked-json reaches only
  burpanet.
- **Until it comes in, a repository works as it does today,** outside the
  polyrepo. A member can use a package of it only as a third-party package, which
  that repository publishes itself.
- **Two repositories that reach each other are untangled before either comes
  in.** Members may not read each other in a circle. heidi and
  perfect-memory-research do today, and so do flow and sir-drawalot.
- **There is no state in between.** A member with a path does not exist.

## Every member builds itself

polypack decides when a member is built. How is the member's business.

- **Its own script, its own tools.** A member is built by the `build` script of its
  root `package.json`, and tested by its `test` script. Two members can be on
  different compilers. polypack never runs one build across members.
- **The same build in both places.** A workspace builds a member with the script
  the build service runs.
- **What cannot be worked out is stated once.** A member lists which of its folders
  are packages, because a folder can as well be a fixture or an example.
- **A build is decided by what it is made from.** Every build has a fingerprint of
  all its inputs. A member is built when something needs it and no build with its
  fingerprint exists. No timestamp and no file-watcher event decides anything.
- **Members build in the order they need each other,** and those that do not need
  each other build at the same time. Two members may not need each other in a
  circle.
- **What is not declared is not there.** The worked-out order is only right if
  every dependency is declared. On the build service a member is built alone, with
  the packages it declares and nothing else.
- **Native code is built per platform, by the build service.** A member keeps
  its compiled files in one package per platform, ordinary packages that state
  the platform they fit. The service fills each on a builder of that platform.
  Nothing is compiled when a package is installed.

An editor is given nothing by polypack. It uses each member's own configuration, and
sees a change in another member once that member is built.

Details are in `builds.spec.md`.

## The same result either way

This is the invariant the rest exists to protect, so it is stated exactly.

- **An artifact depends only on recorded things:** the member's commit, the
  toolchain, and the artifacts of the packages it depends on. The build service
  builds it once. Anyone holding that member's source can build it again and get the
  same content. `ppack verify` does exactly that and compares the content digest
  with the recorded one.
- **Running from source differs only in form.** A member that has opted in to
  protection (see `protection.idea.md`) is protected in its package and plain when
  run from source. Its behaviour is the same.
- **One copy of each internal package.** However a member is held, the whole
  workspace resolves each internal package to a single place. A packaged member that
  depends on a member held as source uses that source.
- **Third-party packages resolve identically in every mix.** A member gets what its
  own lockfile names, never what a developer's machine happens to choose. It gets
  the same when it is cloned alone.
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

Members held as source are linked, not installed. A member is built again only when
what it is made from has changed, and independent members build at the same time. A
member the build service has already built is fetched instead of built, so a new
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
enter the registry. Three commands of polypack do this, and each means what its
name means elsewhere:

- **`ppack version`** raises the number in a member's `package.json` and commits it
  there. It says "new features" or "breaking". It publishes nothing.
- **`ppack publish`** gives one member its stable version in the registry, together
  with the members it depends on that lack one. This is how a product is released
  on its own schedule.
- **`ppack release`** names the polycommit and publishes every member that lacks a
  stable version. A release contains only stable versions, never a snapshot.

`ppack version` and `ppack publish` take one package by name, or a path, which means
every package under it that has changed. What has changed is known from content, so
nobody keeps a list of it.

Publishing and releasing need no commit in any member. They give stable names to
content that was already built and tested. People decide minor and major with
`ppack version`; patch numbers are assigned automatically.

A build that changes nothing publishes nothing. A commit that touches only
documentation, tests or CI configuration produces no new version. A compiler upgrade
that changes the output does.

Packages that truly are one thing share a version as a **lockstep group**, and are
published together. The packages of one member say so by naming each other with
`workspace:*`, or in a member that uses npm with an exact version. The default is
independent.

Many members hold products that people outside the polyrepo install. Such a
**public package** says so in its `package.json`.

- **Its stable versions go to the public registry too,** as the same file. Nothing
  else ever leaves the polyrepo. A release sends out every public package that
  changed.
- **It depends only on public packages,** or nobody outside could install it.
- **Its name has to be ours on the public registry.**
- **Someone outside installs by ranges.** The exact result is promised inside the
  polyrepo only.

A package's name is its own choice, with one limit. A package that another member
depends on, and that is not public, has a scope. A stock package manager can send
only a scope to our registry.

Details are in `versioning.spec.md`.

## Two tools: pgit and polypack

Two tools do the work.

- **pgit knows git.** It holds the meta-repository and the members' checkouts. It
  clones, pulls and pushes, keeps the branches and the two channels, and reverts.
  It does not know what a package is.
- **polypack knows packages.** It reads every member's `package.json` and
  lockfile, installs each member from them, links the internal packages in, works
  out the order, and builds, tests, packs and publishes. On a server it is the
  build service.
- **Pull is one command, and push is one command.** `pgit pull` and `pgit push`
  call polypack as part of what they do. Nobody runs two tools to get the latest
  of every repository, or to hand it on.
- **A member that holds no package is pgit's alone.** swift-dockkit is pulled and
  pushed like any member, and polypack has nothing to say about it.

pgit knows four things about the other side, and nothing more.

- **A member can be absent.** polypack holds it as a package instead. To pgit that
  is a normal state, and not a clone that failed.
- **polypack is asked before a workspace moves.** A pull moves no checkout until
  polypack has the packages of the absent members at the new polycommit. A pull
  so happens whole, or not at all.
- **polypack is asked before a push.** Its checks can refuse the push: a range
  that no published version meets, a lockfile left behind, a circle between
  members.
- **polypack hands pgit what is to be kept for everyone:** that a polycommit is
  tested, a release, the confirmation that a package may go public. pgit keeps it
  in the meta-repository, and moves the cold tip when a polycommit is tested.

The polycommit names the version of both tools, so a workspace runs a pgit and a
polypack that fit each other.

polypack has a part for each package manager that its members use.

- **Most of it is the same for all of them:** the order, what has changed,
  building when first needed, the build service.
- **A part says what differs:** which packages a member holds, what they name, and
  how they are installed, packed and published.
- **The first two parts are for npm and pnpm.**
- **A member whose package manager has no part yet is left alone by polypack.**
  village-keeper is a Rust repository, and always-on holds Swift packages beside
  its npm packages. pgit pulls and pushes them all the same.

polypack records which version belongs to which commit, and it is also what
produces the package. If something else built the package, the record would be a
claim that nothing checks. polypack runs one fixed pipeline (build, protect, pack,
record, and for a stable version publish) and calls each member's own configured
tools for the steps.

Only the build service builds what other people install, and only it publishes. A
developer's machine never does, because a version must map to one commit built by
one known toolchain.

Who may do what follows from what each act changes.

- **Raising a version** is an ordinary commit in the member. Whoever may commit
  there may do it.
- **Publishing a member** is for that member's owners.
- **Making a package public** is for that member's owners too. One of them
  confirms it once, by name. The line in `package.json` alone sends nothing out.
- **Releasing** is for a small named group, because a release names a combination
  for good, on everyone's behalf.

The build service does the publishing. Whether the one who asked for it may is the
village's answer: the build service asks the village's access check, and the
registry asks it again at its own door.

A release publishes whatever the cold tip holds. A member's declared version
therefore has to be right for what is on the branch: a new major is raised in the
same change that breaks compatibility, not before it.

## What it is built on

- **Each member's own package manager and lockfile** say what the member gets and
  how it is laid out.
  - The member states the package manager's exact version, and polypack and the
    build service run that one.
  - polypack makes that tree itself, for every member separately, and links the
    internal packages in. See `workspace-root.spec.md`.
  - A developer changes a member's dependencies with that package manager, by
    hand. Where it leaves a copy from the registry in place of a link, polypack
    makes the tree again the next time it brings the workspace up to date.
  - A script run by hand runs in the tree polypack made. pnpm can install before a
    script, and a member that uses pnpm turns that off in its own settings.
  - It keeps each file once on disk and places it into every tree, so a further
    workspace, worktree set or preview costs almost nothing.
- **villaccio** is the registry. It is Verdaccio's registry as an Agent Village
  extension, run by nodes of our own cluster and reached at a burpanet name.
  - Private packages lie with no outside service, and there is no registry
    machine to set up or look after.
  - Of our packages it holds only stable versions.
  - Who may read or publish a package is the village's answer, by package and by
    caller. It knows nothing about repositories, and nothing is served to a
    caller the village does not know.
  - It answers only our names. It fetches nothing from the public registry and
    keeps nothing of it. A member sends it the scopes of our private packages,
    and asks the public registry for everything else.
  - It has access to Perfect Memory and Heidi, and holds a database of all
    packages.
  - It also holds packages of ours from repositories outside the polyrepo. To the
    polyrepo those are third-party packages.
- **The build service** is village services. Our cluster runs Node processes
  based on the village kernel, and each is a server that runs services. Building
  and testing are server services like the dozens it runs already, and are hosted
  in Agent Village extensions in the same way.
  - One extension answers at a burpanet name of its own, asks the village's
    access check, keeps the build records and the queue, hands out built
    packages, and publishes through the registry's front door like any caller.
  - A builder is such a service too: polypack, with pgit beside it to read the
    polycommits, hosted in an extension. It holds the source, builds and tests.
  - There is a builder for each platform, a Mac among them for native code.
  - A build script is trusted, and reads what its process can read. So the
    village process that hosts a builder holds nothing that a build script must
    not read.
  - The builder is polypack's own. village-keeper, which puts a village on a
    machine, is not it: the keeper makes one whole tree to lay down, and a
    builder makes packages for whoever asks.
  - No request waits for a build. The extension answers at once: with the
    package, or that it is being built and when to ask again.
- **The public npm registry** is where third-party packages come from, and where
  public packages also go. Only the build service can publish there.
  - The build service keeps every third-party package that a build has used, for
    good. A version that is withdrawn from the public registry is so still there
    for an old build and for a new workspace.
- **burpanet** carries what polypack, the build service and the registry say to
  each other. The build service and the registry are burpanet hosts, and polypack
  sends them requests. It is what we use between processes and machines everywhere
  else.
- **git** names content. The fingerprint of a build uses the names git already has
  for a package's files.

## Withheld source stays withheld

Lacking source is a security boundary, not a convenience. Six things follow.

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
- **The builders hold all the source.** Apart from the repositories themselves
  they are the one place that does, and the build service hands out packages
  only.
- **A build script is trusted.** It runs on a builder, and nothing there
  confines it to its own member. So the boundary holds for everyone who receives
  packages. It does not hold against someone who may commit to a member and sets
  out to read another through its build. The builder has no network while a
  build runs, so what a script reads leaves only in the member's own package.
- **The process that hosts a builder holds nothing a build script must not
  read.** Not the registry's key, and not what the village knows about who may do
  what.
- **A public package is given to everyone.** Withholding a member's source keeps
  its source back. It does not keep back what its public packages contain.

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
- **A branch can name another repository for a member.** A product and a research
  variant that hold the same packages are one member, on two branches.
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

pgit acts on a whole workspace at once, and each of these is one command. Where
packages come in, pgit calls polypack as part of it.

- **Clone** creates a workspace from the meta-repository: every member at its
  recorded commit, as source where the developer has access and as a package where
  not. A new workspace starts on the cold channel, where everything is built.
- **Pull** advances to the tip of the workspace's channel. Packaged members are
  fetched at their new commits, by polypack, before any checkout moves. On hot
  they are built first if nobody needed them
  before, and if one does not build, the pull stays where it was and says which. On
  cold they are built already. Members added since the last pull appear by
  themselves. A member that has left the polycommit stays on disk untouched and is
  no longer a member.
- **Push** goes to the hot tip. polypack's checks come first, and can refuse it.
  It sends the members first and the meta-repository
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
- **pgit does not know what a package is.** What concerns packages, it asks
  polypack.
- **Pull is one command, and push is one command,** although two tools do the
  work.
- **A pull happens whole, or not at all.**
- **A member works on its own,** without pgit or polypack, with its own tools,
  configuration,
  build and tests.
- **polypack writes nothing into a member** but what its own install and build
  write.
- **Nothing committed in a member names a path outside it.** A package's
  `package.json` lists internal dependencies as ordinary packages, and no
  configuration reaches into another repository. What polypack generates from the
  polycommit decides between source and package. No `file:../x` appears in a
  member.
- **A member is built by its own `build` script,** the same in a workspace and on
  the build service.
- **A member states its package manager and the exact version of it.**
- **One Node for the whole polycommit,** and every member admits it in its
  `engines.node`.
- **What spans members is worked out,** and committed nowhere.
- **A member gets the third-party packages its own lockfile names,** in every mix
  and when cloned alone, laid out as its own package manager lays them out.
- **A third-party package that a build has used is kept for good,** by the build
  service.
- **Every committed state of a member installs alone.** An internal range is always
  met by a published version.
- **The workspace root holds no package.**
- **A build is decided by its inputs,** never by a timestamp or an event.
- **An undeclared dependency makes a build fail.**
- **Installing compiles nothing.** Native code is compiled by the build service,
  once per platform. An install runs no script of the member's own packages:
  what a member compiles, its `build` script compiles.
- **Lacking source is a normal state.** Nothing fails because a developer cannot
  clone a member.
- **Withheld source stays withheld.** Nothing a developer receives contains source
  they are not given.
- **Only the build service builds what others install, and only it publishes.**
- **Building and testing are village services,** hosted in extensions like any
  other.
- **Of our packages the registry holds only stable versions.**
- **A stable version of a public package is in both registries,** as the same file.
- **A public package depends only on public packages.**
- **A package goes public only after one of its owners has confirmed it by name.**
- **A package's name is its own choice.** One that another member depends on,
  and that is not public, has a scope.
- **Our registry answers only our names.**
- **A private name never reaches the public registry:** not from polypack, and not
  from a member cloned alone, which sends the scope of a private package to our
  registry.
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
- **A transition in which a repository comes in with its paths,** and polypack reads
  `link:../x` as a dependency on member x. Every repository could come in at once.
  But polypack would have a second way to find an internal package, the member would
  still not install alone, and the build service would have to lay repositories
  side by side.
- **One tool for git and for packages.** There would be one thing to install, and
  no second tool to keep in step with it. But the git side is useful where nothing
  is a package, the package side changes with every package manager, and each can
  be built and tried by itself.
- **A package tool for each ecosystem.** Each would be small. But a member can
  hold packages of two ecosystems, as always-on does, and the build order is one
  order over all members.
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
  local, so every mix of source and package has its own. Each member keeps its own
  lockfile, and what a workspace installs is generated from those.
- **Third-party versions recorded in the polycommit.** A member would get one set
  of packages alone and another in the polyrepo.
- **One build run across all members,** such as TypeScript's build mode over a whole
  workspace. It forces one compiler version on every product, and builds a package
  differently in a workspace than on the build service.
- **A build order across members kept by hand,** in a script or a project file. It
  repeats what the packages' dependencies already say.
- **Adapting each member to polypack,** with a file name, a layout or a build
  command that polypack chooses. A member has to work alone, the way it did before.
- **Compiling native code when a package is installed.** The package would carry
  its native source, the compiled files would be covered by no digest, and every
  machine would need a compiler.
- **One package manager for the whole polyrepo,** driving one install over a
  workspace. It is stricter, and it catches an undeclared import early. But a
  member is then installed differently in the polyrepo than alone, and where two
  members' lockfiles disagree it cannot follow both.
- **A registry where reading a package follows access to its repository.** Withheld
  source depends on the two being separate.
- **A registry at an outside service,** such as an Azure Artifacts feed. Our own
  cluster holds the registry, so private packages need lie with nobody else.
- **A registry server of its own,** such as Verdaccio run by itself. It is one more
  machine to look after, with a port, a certificate, a configuration and a list
  of users.
- **Builders that are no village services,** programs of their own outside
  every village process. A build script could then reach nothing of a village's
  by construction. But building and testing are server services like the others
  of the cluster, and a second way to host a service would have to be made and
  looked after.
- **village-keeper as the builder.** It already builds every repository from
  pinned commits. But it makes one tree for one machine, by steps in one order,
  and no package, no test result and no record for a member comes out of it.
- **The records of the build service split over several extensions,** one for
  the queue, one for the built packages, one for what is tested. Each would be
  small. But one build record ties the fingerprint, the digest, the version, the
  tested mark and the file together, and it would be split between them.
- **The build service as a part of the registry.** There would be one extension.
  But the registry has to work by itself, and the build service publishes into it
  like any other caller.

## See also

- `versioning.spec.md`: building on demand, content identity, how versions are
  assigned, publishing and releases.
- `channels.spec.md`: the hot and cold tips, what CI does, pull, push and merge, and
  reverting a push.
- `builds.spec.md`: what a member is to polypack, how its packages are found, how a
  build is decided, and what makes an undeclared dependency fail.
- `workspace-root.spec.md`: what polypack generates so that every mix installs and
  resolves the same, and what the editor is given.
- `protection.idea.md`: opt-in minification and obfuscation of a member's package.
