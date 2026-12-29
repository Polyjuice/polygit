# How members are built, and when

The detail behind two sections of `polygit.idea.md`, "A member works on its own" and
"Every member builds itself". It says what a member is to polypack, how polypack
finds its
packages, how a build is decided, and what makes the result reliable. The same rules
run in a workspace and on the build service.

All of this is polypack's part. pgit knows none of it.

## Terms

| Term | Meaning |
|---|---|
| **Member** | One repository of the polyrepo. |
| **Package** | The root of a member, or a folder that the member lists as a package. A member holds one or more. |
| **Reads** | A member reads a package of another member when one of its own packages needs it to run or to build, directly or through other packages, third-party ones included. |
| **Build** | One run of a member's own `build` script. |
| **Built files** | What a build writes into the member's checkout: the files git ignores there, apart from installed packages. |
| **Fingerprint** | A hash of everything one build is made from. |
| **Stamp** | The fingerprint of a member's last build in a workspace, with the list of the files that build wrote. polypack keeps it outside the member. |

## A member works on its own

A member is an ordinary repository. Cloned alone, without pgit or polypack, it installs,
builds and tests with its own commands. It does not have to know that it is part of a
polyrepo.

- **Its tools, its configuration, its build and its tests are its own.** polypack asks
  for no file name, no layout and no name in them. The two settings it asks for
  are in the table below: where its package manager finds our packages, and for
  pnpm that it does not install before a script.
- **polypack decides when a member is built, and nothing about how.**
- **polypack writes nothing into a member** but what the member's own install and build
  write there: installed packages and built files.
- **A member names nothing outside itself except packages.** No path leads to
  another repository, or to the folder above it, from a dependency or from a
  configuration. A member that reaches outside does not work on its own either.
  A repository becomes a member only once this holds. See `polygit.idea.md`.
- **Alone, a member takes the other members' packages from the registry,** at
  stable versions, by the ranges it declares. Every range it declares is met by a
  published version, so every committed state of a member installs alone.
- **What spans members is worked out, and committed nowhere.** The order members
  build in, which packages have changed, and where each member lies in a workspace
  are results. A hand-kept copy of a result goes stale, and nothing notices.

| A member states, in the ordinary way | polypack works out |
|---|---|
| which of its folders are packages, in the list its own package manager reads | |
| `"private": true` on a package that is not published | |
| `"access": "public"` on a package that people outside install | |
| the name of each package | that one which another member depends on has a scope, or is public |
| where its package manager finds our packages, in its own `.npmrc` | |
| where it uses pnpm, that pnpm does not install before it runs a script | |
| its package manager and the exact version of it, as `packageManager` in its root `package.json` | |
| which versions of Node each package runs on, as `engines.node` | that the polycommit's one Node is among them |
| each package's dependencies, in its `package.json` | the order members build in, and which build at the same time |
| the exact third-party versions it gets, in its lockfile | the third-party set of a polycommit |
| its `build` script and its `test` script | when each is run |
| `files` and `exports` | what each package contains |
| | which packages have changed |

## Which packages there are

A member's packages are:

- its root, where the root has a `package.json`;
- every folder the member lists as a package, in the list its own package manager
  reads. For npm that is `workspaces` in the root `package.json`. For pnpm it is
  `pnpm-workspace.yaml`. A pattern in the list means what that package manager
  takes it to mean.

A package marked `"private": true` is not published and is not built for anyone
else. The root of a member that only holds other packages is usually marked so.

- **The list is stated, because it cannot be worked out.** A folder with a
  `package.json` can be a package, a fixture, an example or a parked experiment.
  Which it is, is a decision, and only the member can make it. A member with
  several packages keeps this list anyway, to install on its own.
- **A folder that is not listed is not a package,** whatever it holds.
- **A forgotten entry does no harm.** The package is not published. Whatever depends
  on it fails to install, because the name is then neither an internal package of
  the polycommit nor a third-party package.
- **A name belongs to one package.** Two packages of a polyrepo cannot have the same
  name, in one member or in two. A member that keeps a copy of another member's
  package gives it up and depends on the package. polypack refuses a push that gives
  two packages one name, and names both.

## The build

- **A member is built by the `build` script of its root `package.json`,** run in
  its root, the way the member's own package manager runs it.
- **One build builds the whole member.** Which of its packages it builds, in what
  order and with which compiler is the member's business. The script may skip what
  is already up to date.
- **A member without a `build` script has nothing to build.** Its packages are made
  of its committed files. A configuration that several members share is such a
  member.
- **A member chooses its own tools.** A compiler is an ordinary build-time
  dependency, named by a package or once by the member's root, and pinned by the
  member's lockfile like any other. Two members can be on different compilers.
- **A member states its package manager and the exact version of it,** as
  `"packageManager": "pnpm@10.33.3"` in its root `package.json`. polypack and the
  build service run exactly that version, for the script and for packing. Two
  members can be on different versions. A push of a member that does not state it
  is refused.
- **What a member's root declares for building serves its packages.** What a
  package needs to run, it declares itself.
- **polypack never runs a build across members.**
- **polypack installs, and a build only builds.** Inside the polyrepo the exact version
  of every third-party package comes from the member's lockfile, and the build of
  every internal package from the polycommit. A build that installed something
  would get around that.
- **An install runs no script of the member's own packages.** A package manager
  runs `install`, `postinstall` and `prepare` for a member's own packages, and
  node-gyp where one of them has a `binding.gyp`. polypack runs none of these when it
  makes the tree. Everything a member compiles or generates is made by its `build`
  script, so it has a fingerprint, and others fetch it. perfect-memory compiles
  ten native addons at install today, such as `shared/existence`, and moves that
  into `build`.
- **A build needs no network.**
- **A package manager's own check of the tree is off for a script that polypack runs.**
  pnpm can check, before it runs a script, that it made the installed tree itself,
  and install again where it did not. polypack made the tree. For a script that a
  developer runs by hand, the member turns the check off itself. See
  `workspace-root.spec.md`.
- **A build writes only files that git ignores.** Anything else would change what
  the member is made of, and with it the fingerprint of the very build that wrote
  it. Such a build is refused.
- **A build must not depend on the form of another package's code.** It may read
  another package's declarations, its manifest and what it exports. Protection
  changes the form of code and nothing else.
- **A member is tested by its `test` script,** in the same way.

## Order

- **A member is built after every member it reads that is also held as source.**
  This includes one it reaches only through a member that is not held as source.
  With `a` and `c` held as source and `b` between them as a package, `c` is built
  before `a`. The other way round, the built files of `c` are missing or old when
  `a` is built, and a compiler can accept code in `a` that is wrong.
- **What a package needs for building counts like what it needs to run.** A member
  with a package that names an internal package among its build-time dependencies
  is built after that package's member. A shared configuration and a code generator
  are such packages.
- **Members that do not read each other are built at the same time.**
- **Members may not read each other in a circle.** Neither could be built first. It
  is refused before anything is built. Inside a member, its packages may need each
  other in any way its own build can handle.

## The fingerprint

The fingerprint of a build is a hash of:

- the member's files, as git names their content, its `build` script and its
  lockfile among them;
- the versions of Node and of polypack;
- the platform and its builder image, for a member with a package that differs by
  platform;
- for every package of another member that it reads, the digest of that package as
  it is packed from its member's build.

The rules behind it:

- **Content, never time.** No timestamp is part of a fingerprint. A file saved again
  unchanged changes nothing. A changed file is a change whatever its timestamp says.
- **Uncommitted content has a fingerprint too.** In a workspace the files are taken
  as they are, committed or not. Equal content gives the fingerprint that a commit
  of it would give.
- **What git ignores is not an input.** Built files and installed packages are
  ignored, so they never count. A build must not depend on an ignored file, which
  the build service does not have.
- **Third-party packages count through the lockfile.** It is one of the member's
  files, and it names each package by its checksum, the member's tools among them.
- **The package manager counts through the root `package.json`,** which states its
  exact version. Two versions of pnpm can pack one package differently.
- **A dependency counts by its package, not by its source.** A change that leaves
  a member's packages as they were builds that member and nothing else. A change
  to its tests is one.
- **A dependency counts whole.** polypack does not know what a member's script reads of
  a package, so every file of the package counts, its README among them.
- **Every member that reads a changed package is built once,** also one that
  reaches it only through others. Nothing stops at a reader whose own packages
  came out the same, because the members above it read the changed package too.
- **A dependency counts as built, before protection.** A package held as source and
  the same package held protected therefore give one fingerprint.
- **The same in both places.** The build service and a workspace use the same
  rules. An unchanged checkout therefore has the fingerprint of the build the
  service made.

## Deciding at the moment of need

When something needs a member that is held as source, polypack brings it up to date.

1. It does the same first for every member this one reads.
2. It works out the fingerprint.
3. If the member's stamp carries that fingerprint, nothing happens.
4. Otherwise, if the build service has a build with that fingerprint, its built
   files are fetched into the checkout, in place of the files the build before
   wrote.
5. Otherwise the member's `build` script runs, and the stamp is written.

- **Nothing triggers a build.** No event has to arrive, so none can be missed. A
  file watcher may start this earlier. Nothing depends on it.
- **A new workspace builds nothing.** Every member the build service has already
  built is fetched. Only what a developer changes is built on their machine.
- **A checkout put back to its commit fetches its build again.**
- **A fetched build is the one a build in the workspace gives.** Both come from the
  same script on the same inputs.
- **Built files are handed only to those who hold the member's source.** They are
  the build's plain output. Everyone else gets packages.
- **Nothing is ever sent the other way.** A build made in a workspace is used in
  that workspace only.
- **A build in a workspace starts from what is there.** Whether the script builds
  everything or only what changed is the member's business.
- **A program started without polypack runs whatever was last built.**

## On the build service

The build service is village services, hosted in Agent Village extensions. One
extension answers requests and keeps the records. The builders build and test, and
this section is about them.

- **A builder is a village service,** hosted in an extension like the other
  services of the cluster.
- **A build script reads what its process can read.** So the village process that
  hosts a builder holds nothing that a build script must not read.

A builder builds one member at a time, alone. A build has:

- the member's files at its recorded commit, and nothing from an earlier build;
- the packages its packages depend on, installed as packages.

No other member is there. The build has no network and a clean environment. Its
third-party packages come from the service's own store, which keeps each of them
for good. See `versioning.spec.md`.

- **The builder has no route out while a build runs.** The network is cut for the
  machine. It is not a sandbox around the script. What a build needs is put there
  before it starts.
- **A build that downloads something fails.** perfect-memory's build has node-gyp
  download the Node headers today. On the service it takes them from the builder
  image.
- **In a workspace nothing cuts the network.** A build that downloads works there,
  and only the service shows it.

When the script has run, the service takes what it wrote as the member's built
files, and packs each published package from them, with the member's own package
manager. Packing can change a manifest: pnpm writes a version where the source says
`workspace:`. What is published is the manifest in the package, with the numbers
that publishing gives: the package's own, and that of the packages in its lockstep
group. Every other byte of the package stays as it was packed. See
`versioning.spec.md`.

A build script is code from a member, and it runs on a machine that holds all the
source. Nothing confines it to the files it is given.

- **Build scripts are trusted.** Only people who may commit to a member write its
  script, and they are our own.
- **Building each member alone keeps a build from reading another member by
  mistake.** A path into another repository is not there, so such a build fails.
- **It does not stop a script that sets out to.** Another member's source lies
  elsewhere on the same machine. Whoever may commit to a member can, through its
  build script, read source they are not given.

## Packages that differ by platform

Native code is compiled for one operating system and one processor at a time. A
member keeps its compiled files in packages of their own, one for each platform.

- **A per-platform package is an ordinary package of the member.** It states the
  one platform it fits, in the `os` and `cpu` fields of its `package.json`, and
  its `files` say what it holds. perfect-memory has
  `@perfect-memory/native-darwin-arm64` and `@perfect-memory/native-linux-x64`.
- **polypack makes no package up,** and needs no list of the files that are compiled.
- **The member's build fills the package that fits the machine it runs on.** The
  others stay as they are committed: a `package.json` and nothing compiled.
- **The build service builds the member once for every platform that one of its
  packages states,** on a builder of that platform. The platform is part of the
  fingerprint of such a build.
- **From each builder polypack takes the packages that fit its platform.** A package
  that states no platform comes out the same on every builder. A difference is an
  error.
- **A package that needs compiled files names the per-platform packages as
  optional dependencies.** An install brings the one that fits the machine and
  skips the others. Which package loads the files, and how, is the member's
  business. In perfect-memory `@perfect-memory/native` does it.
- **Named with `workspace:*`, they are one lockstep group** with the package that
  names them, and are published together at one version. In a member that uses
  npm an exact version says the same. See `versioning.spec.md`.
- **Nothing is compiled when a package is installed.** No published package has an
  install script, or carries a `binding.gyp`, which a package manager takes for
  one. So no package carries native source, every compiled file has a digest, and
  a machine that only installs needs no compiler.
- **The builder runs the image that the polycommit names for its platform.** The
  compiler, CMake, Python, the SDK and the Node headers come from the image and
  from nowhere else. See `versioning.spec.md`.
- **A member can compile for more Node versions than the polycommit's one,** where
  its native code fits one line of Node at a time. The image holds the headers of
  each, and each Node itself for the member's tests. Nothing is downloaded during
  a build.
- **A workspace fetches the build for its own platform,** like any other build,
  and leaves the packages of other platforms out. A developer who changes native
  source builds it on their own machine, for their own platform, with the
  compiler that machine has.
- **What a developer's machine compiled stays in that workspace.** It is served to
  nobody. Everyone else gets the service's build of the pushed commit.

## An undeclared dependency fails

A worked-out order is only right if every dependency is declared. So no declaration
is taken on trust.

- **The workspace root holds no package.** See `workspace-root.spec.md`.
- **A member's tree holds what its lockfile names and the internal packages its
  packages declare,** and nothing else. An internal package that no package of the
  member declares is not there, so a member cannot use another member unnoticed.
- **The imports in the built files,** checked when a package is packed. Each must
  stay inside the package or name a dependency declared for run time. An import of
  a build-time dependency is refused.
- **On the build service, what is not declared is not there.** A path into another
  repository, a configuration kept outside the member and a package that was never
  declared all fail there.

A package that fails one of these is refused, in a workspace as on the service, also
when its build passed.

Inside a member, a package can reach what another of its packages declared, where
the member's own package manager lays packages out that way. That is how the member
behaves alone. For what a package needs to run, the check at packing catches it.

A workspace is weaker than the service. polypack does not know what a build script
reads, and a build in a workspace is not confined to its member. A member that
reads another member's files directly can build in a workspace that happens to hold
them. It fails on the service, when the push is tested. Nothing built in a
workspace is installed by anyone else, so the harm ends there.

## Rejected

- **One npm and one pnpm for the whole polyrepo,** named by the polycommit. There
  would be one place to upgrade. But every member would move at once, and a member
  cloned alone would run whatever its machine has.
- **A fresh container or virtual machine for every build on the service,** holding
  the member's files and its installed packages and nothing else. Another member's
  source would not be there to be read. But every build would pay for starting
  one, and the scripts are written by our own people.
- **A sandbox around each build,** on the machine that holds everything. It would
  cost little. But one wrong rule shows the source.
- **A build script that is trusted with the network too.** A build that downloads
  would work on the service. But what it downloads is recorded nowhere, and the
  same build could come out differently the next time.
- **One compiler run over all members held as source,** such as TypeScript's build
  mode across a workspace. It needs one compiler version for every member, covers
  only TypeScript, and builds a member differently in a workspace than the build
  service does.
- **A build tool on top,** such as Turborepo or Nx. The build service has to name a
  build by its inputs anyway, and a second tool would bring a second definition of
  the same build. Bazel and Nix are reliable, but every member would have to
  describe its build again in their files.
- **A build order across members kept by hand,** in a script or a project file. It
  repeats what the packages' dependencies say, and nothing checks that it still
  agrees.
- **The package as the unit of building,** each built by a command that polypack works
  out. Builds are finer, and two members can use each other's packages in both
  directions. But a member has to be laid out the way polypack expects, under file
  names that polypack chooses, and its own build script goes unused. It no longer
  builds the same way alone as in the polyrepo.
- **A build configuration that polypack generates inside a member.** See
  `workspace-root.spec.md`.
- **Every folder with a `package.json` as a package.** Fixtures, examples and copies
  have one too. Each would have to be marked private, and a forgotten mark would
  publish it for good.
- **Every package naming its own compiler.** A member that declares its tools once,
  at its root, would have to change for the polyrepo's sake.
- **The build command kept in polypack's configuration.** It takes the decision away
  from the member.
- **Removing a member's built files before every build in a workspace.** From what
  state a member builds is its own business. The build service always starts from a
  clean checkout.
- **Deciding by timestamps.** A checkout, a copy or a restore changes them without
  changing content, and content can change under an old one.
- **Deciding by file-watcher events.** Events are missed whenever nothing is
  watching.
- **Fingerprinting a dependency by its source.** Every change would build
  everything above it, also when the built files came out the same.
- **Fingerprinting a dependency by its declarations alone.** It is right for a
  compiler and saves builds. But polypack would have to know what each member's script
  reads.
- **Checking the files a compiler read.** polypack would have to run the compiler
  itself, with its own options.
- **Per-platform packages that polypack makes,** from one package that states several
  platforms. A member would need no packages of its own for them. But the package
  would have to tell polypack which of its files are compiled, and a member that
  already has such packages would have to give them up.
- **Compiling native code when a package is installed.** The package would carry
  its native source, the compiled files would be covered by no digest, and every
  machine would need a compiler.
- **Running a member's own install scripts once its tree is made,** as its package
  manager would. A member that compiles at install would stay as it is. But every
  machine would compile and need a compiler, and no fingerprint would cover the
  result.
- **Build-time dependencies that count for tests only.** A package could then name
  a sibling for its tests and be named by it. But no internal package could be a
  tool or a configuration for another, and an internal build-time dependency would
  mean something else than a third-party one.
- **Trusting the declared dependencies.** A missing declaration would give a wrong
  order that works by luck on one machine.
