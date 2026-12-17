# How packages are built, and when

The detail behind one section of `polygit.idea.md`, "Every package builds itself".
It says how pgit finds the packages of a polyrepo, how each is built, how a build is
decided, and what makes the result reliable. The same rules run in a workspace and
on the build service.

## Terms

| Term | Meaning |
|---|---|
| **Member** | One repository of the polyrepo. |
| **Package** | The root of a member, or a folder that the member lists as a package. A member holds one or more. |
| **Reads** | A package reads another when it needs it to run or to build, directly or through other packages. |
| **Build command** | What turns a package's source into the files of its artifact. |
| **Fingerprint** | A hash of everything one build is made from. |
| **Stamp** | The fingerprint of a build, kept beside its built files in a workspace. |

## What a repository states, and what is worked out

Nothing that can be worked out from the repositories is committed to any of them. A
hand-kept copy repeats what the repositories already say, and nothing notices when
the two stop agreeing.

| A repository states | pgit works out |
|---|---|
| which of its folders are packages, in the `workspaces` list of its root `package.json` | |
| `"private": true` on a package that is not published | |
| each package's dependencies, in its `package.json` | the order of builds, and which can run at the same time |
| its compiler, as a build-time dependency, and its build configuration | its build command |
| a `build` script, only where a build is more than the compiler | |
| `files` and `exports` | what its artifact contains |
| | which packages have changed |

So none of these is committed anywhere: a script that builds a member's packages one
after another, a project file that names other packages, a path to another package,
a list of what has changed.

## Which packages there are

A member's packages are:

- its root, where the root has a `package.json`;
- every folder that this root `package.json` lists under `workspaces`.

A package marked `"private": true` is not published and is not built for anyone
else. The root of a member that only holds other packages is usually marked so.

- **The list is stated, because it cannot be worked out.** A folder with a
  `package.json` can be a package, a fixture, an example or a parked experiment.
  Which it is, is a decision, and only the member can make it. A member with
  several packages keeps this list anyway, to install on its own.
- **A folder that is not listed is not a package,** whatever it holds. Its files
  count as files of the member that lie outside every package.
- **A forgotten entry does no harm.** The package is not built and not published.
  Whatever depends on it fails to install, because the name is then neither an
  internal package nor in the third-party set.
- **A name belongs to one package.** Two packages of a polyrepo cannot have the same
  name, in one member or in two.

## The build command

- **A package built by the TypeScript compiler states nothing.** It has a build
  configuration, `tsconfig.build.json`, and names its compiler among its build-time
  dependencies. Its command follows: that compiler, on that configuration, in the
  package's directory.
- **A package whose build is more than its compiler states a `build` script** in its
  `package.json`. The script replaces the worked-out command, for that package only.
- **A package with neither has nothing to build.** Its artifact is made of its
  committed files. A build configuration that several members share is such a
  package.
- **Every package has its own compiler.** The compiler is an ordinary build-time
  dependency, pinned per package in the third-party set like any other. Two packages
  can be on different compiler versions, and an upgrade touches one at a time.
- **pgit never runs one compiler over several packages.**
- **pgit installs, and a build command only builds.** The exact versions of
  everything installed come from the polycommit.
- **A build starts from nothing.** The built files of an earlier build are removed
  first, as they are absent on the build service. A file whose source was deleted
  cannot stay behind in a package.

A stated script has a cost, because pgit cannot know what it reads.

- It is fingerprinted by every built file of the packages it reads, so it is built
  again whenever any of those changes.
- The compiler's list of the files it read cannot be checked for it.

## Order

- **A package is built after every package it reads that is also held as source.**
  This includes one it reaches only through a package that is not held as source.
  With `a` and `c` held as source and `b` between them as a package, `c` is built
  before `a`. The other way round, the declarations of `c` are missing when `a` is
  compiled, and the compiler can accept code in `a` that is wrong.
- **What a package needs for building counts like what it needs to run.** A package
  that names another internal package among its build-time dependencies is built
  after it. A third-party build-time dependency, such as the compiler, is an input
  of the build already, and an internal one is no different. A shared build
  configuration and a code generator are such packages.
- **Packages that do not read each other are built at the same time.**
- **Packages may not read each other in a circle.** A circle that closes only
  through a build-time dependency is one too: neither package can be built first.
  It is refused before anything is built. The rule is on packages. Two members may
  each hold a package that the other's needs.

## The fingerprint

The fingerprint of a build is a hash of:

- the package's own files, as git names their content;
- the files of its member that lie outside every package, such as a configuration
  that several of its packages share;
- its build command;
- the recorded third-party packages it reaches, with their checksums, its compiler
  among them;
- the versions of Node and of pgit;
- the platform, for a package that differs by platform;
- for every internal package it reads, the name of what the build reads of it.

The rules behind it:

- **Content, never time.** No timestamp is part of a fingerprint. A file saved again
  unchanged changes nothing. A changed file is a change whatever its timestamp says.
- **Uncommitted content has a fingerprint too.** In a workspace the files are taken
  as they are, committed or not. Equal content gives the fingerprint that a commit
  of it would give.
- **What git ignores is not an input.** Built files, installed packages and the
  configuration generated for the editor are ignored, so they never count. A build
  must not depend on an ignored file, which the build service does not have.
- **A dependency counts by its built files, not by its source.** A change that
  leaves a package's built files as they were stops there.
- **A dependency counts by what is read of it.** A compiler reads only the
  declarations and the manifest of a dependency. A package built by its compiler is
  therefore fingerprinted by those, and a change to the implementation of a
  dependency does not build it again. A package with a stated script is
  fingerprinted by all the built files of what it reads.
- **What a package needs for building counts whole.** A tool or a configuration
  acts through all of its files, not through declarations. A build-time dependency
  is therefore fingerprinted by all its files, and so is everything it needs to
  run.
- **The same in both places.** The build service and a workspace use the same
  rules. An unchanged checkout therefore has the fingerprint of the build the
  service made.

## Deciding at the moment of need

When something needs a package that is held as source, pgit brings it up to date.

1. It does the same first for every package this one reads.
2. It works out the fingerprint.
3. If the stamp beside the package's built files carries that fingerprint, nothing
   happens.
4. Otherwise, if the build service has a build with that fingerprint, its built
   files are fetched.
5. Otherwise the build command runs, and the stamp is written.

- **Nothing triggers a build.** No event has to arrive, so none can be missed. A
  file watcher may start this earlier. Nothing depends on it.
- **A new workspace builds nothing.** Every package the build service has already
  built is fetched. Only what a developer changes is built on their machine.
- **A fetched build is the one a build in the workspace gives.** Both come from the
  same command on the same inputs.
- **Nothing is ever sent the other way.** A build made in a workspace is used in
  that workspace only.
- **A package that has opted in to protection is built in the workspace, not
  fetched.** Its package is protected, and source runs plain. See
  `protection.idea.md`.
- **A program started without pgit runs whatever was last built.**

## On the build service

The service builds one package at a time, alone. A build has:

- the package's own files at the member's recorded commit;
- the files of its member that lie outside every package;
- the packages it depends on, installed as packages.

No other package of the same member is there, and no other member. The build has no
network and a clean environment.

A build command is code from a member, and it runs on the one machine that holds
all the source. Building each package alone is what keeps one member's build from
reading another member's source.

## Packages that differ by platform

A package with native code is compiled for one operating system and one processor
at a time.

- **It states the platforms it supports,** in the `os` and `cpu` fields of its
  `package.json`.
- **The build service builds it once for every platform it states,** on a builder
  of that platform. The platform is part of the fingerprint of such a build.
- **Each build gives a package of its own,** named after the package and the
  platform, such as `burpanet-nodejs-darwin-arm64`. It holds the files compiled
  for that platform, and states the one platform it fits.
- **The main package picks the right one.** It carries the package's own name and
  holds what is the same on every platform. It names the per-platform packages as
  optional dependencies, at their exact versions, and loads the one that fits the
  machine. An install brings that one and skips the others.
- **They are published together, at one version,** as a lockstep group. See
  `versioning.spec.md`.
- **Nothing is compiled when a package is installed.** No internal package has an
  install script. So no package carries native source, every compiled file has a
  digest, and a machine that only installs needs no compiler.
- **A workspace fetches the build for its own platform,** like any other build. A
  developer who changes native source builds it on their own machine, for their own
  platform.
- **A package that states no platform builds to the same files on every machine.**
  The machine is no part of its fingerprint.

## An undeclared dependency fails

A worked-out order is only right if every dependency is declared. So no declaration
is taken on trust. Each of these makes an undeclared dependency fail.

- **The workspace root holds no package.** See `workspace-root.spec.md`.
- **The package manager gives a package only what it declares.**
- **The compiler's list of the files it read.** Each must be the package's own, an
  installed package, or the built files of a package it reads. A path into the
  package beside it is refused.
- **The imports in the built files,** checked when a package is packed. Each must
  stay inside the package or name a dependency declared for run time. An import of
  a build-time dependency is refused.
- **The build configuration.** Every file it is made of must belong to the package's
  member. A configuration shared between members has to be a package that they
  declare.
- **On the build service, what is not declared is not there.**

A build that fails one of these is refused, in a workspace as on the service, also
when the compiler accepted it.

A workspace stays weaker than the service in two ways. What a stated script reads
is not checked, and a build is not confined to its own files. Nothing built in a
workspace is installed by anyone else, so the harm ends at a build that later fails
on the service.

## Rejected

- **One compiler run over all packages held as source,** such as TypeScript's build
  mode across a workspace. It needs one compiler version for every package, covers
  only TypeScript, and builds a package differently in a workspace than the build
  service does.
- **A build tool on top,** such as Turborepo or Nx. The build service has to name a
  build by its inputs anyway, and a second tool would bring a second definition of
  the same build. Bazel and Nix are reliable, but every member would have to
  describe its build again in their files.
- **A hand-kept build order:** a script that builds a member's packages one after
  another, or a project file that lists them. It repeats what the packages'
  dependencies say, and nothing checks that it still agrees.
- **The member as the unit of building.** A member would always build as a whole,
  two members could not use each other's packages in both directions, and the
  member's own script would be a hand-kept order again.
- **Every folder with a `package.json` as a package.** Fixtures, examples and copies
  have one too. Each would have to be marked private, and a forgotten mark would
  publish it for good.
- **A `build` script in every package.** For a package built by its compiler the
  script is a result, not a decision. The right command also depends on pgit's own
  conventions, such as the name of the build configuration.
- **The build command kept in pgit's configuration.** It takes the decision away
  from the member.
- **Deciding by timestamps.** A checkout, a copy or a restore changes them without
  changing content, and content can change under an old one.
- **Deciding by file-watcher events.** Events are missed whenever nothing is
  watching.
- **Fingerprinting a dependency by its source.** Every change would build
  everything above it, also when the built files came out the same.
- **Compiling native code when a package is installed.** The package would carry
  its native source, the compiled files would be covered by no digest, and every
  machine would need a compiler.
- **Build-time dependencies that count for tests only.** A package could then name
  a sibling for its tests and be named by it. But no internal package could be a
  tool or a configuration for another, and an internal build-time dependency would
  mean something else than a third-party one.
- **Trusting the declared dependencies.** A missing declaration would give a wrong
  order that works by luck on one machine.
