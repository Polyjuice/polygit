# Polygit — a set of repositories used as one

Polygit lets a collection of separate git repositories be developed, versioned and
built as if they were a single monorepo, without merging them and without giving
everyone every repository. The unit of truth is the **polycommit**: a commit in a
small meta-repository (`.polygit/`) that records, for every member, exactly enough
to reconstruct the whole workspace and build it the same way twice.

## Why not an actual monorepo

The members are not one thing. Some are standalone products — burpanet, inkslinger,
rescriber — as loosely coupled to each other as React is to the rest of Facebook.
They have their own release cadence, their own outside users, their own history. A
real monorepo would force one version and one history on all of them and hand every
developer the entire source. Polygit keeps the repositories independent and lets a
developer hold source for some and consume the rest as published packages, while
still getting a single, coherent, reproducible workspace.

## The polycommit binds four things per member

A polycommit is a snapshot, versioned with full git history in `.polygit/`. For each
member it records:

- the **commit** — what source mode checks out;
- the **published version** — what package mode installs;
- the **integrity** — the checksum proving the two describe the same bytes;
- and, once per polycommit, the **toolchain and root lockfile** — Node, the
  compiler, the obfuscators, and the exact third-party dependency set.

The commit is the only *exact* coordinate. Branches move, so they are recorded for
humans to land on, never as the thing a build resolves to.

## Two materializations, one result

A member can be present two ways:

- **Source mode** — the git repository is checked out, linked into the workspace,
  and built locally. This is the fast path: edit, build incrementally, run, with
  nothing published.
- **Package mode** — the member is installed from the private registry at the
  version the polycommit records. No source is present.

The defining invariant is that these are two projections of the *same* polycommit
and produce the **same build**. A developer typically holds source for a handful of
members and consumes the rest as packages; the common case is 5–40 of roughly 100
repositories absent as source, and every mix in between must work — including all
members as source, and none. Which members are source is a **local, uncommitted**
choice; it never changes what gets built, only how fast and from where.

## One version per product, one name per workspace

Two numbers answer two different questions, and only the first is an npm version.

- The **package version** (per member, semver, keyed to that member's own commit)
  answers *what changed in this product, and is it compatible?* It bumps only when
  the member's published bytes change, so burpanet 3.4.1 stays 3.4.1 across many
  workspace releases instead of being reissued unchanged.
- The **release** (a global, immutable tag on a tested polycommit, e.g.
  `2026.12.0`) answers *which combination was built and tested together?* It is a
  bill of materials, never a package version — the way a Linux distribution names
  one release whose packages each keep their own versions.

Members that genuinely move as one may share a version as a **lockstep group** (as
`react` and `react-dom` do); the default is independent.

## Publish only what actually changed

"Changed" means the *packed output would differ*, not that the repository has new
commits. pgit builds, packs, and compares against the last published version;
identical bytes are never republished. A later polycommit then pairs the newer
commit with the existing version, and the recorded integrity proves they match. A
commit touching only docs, tests or CI yields no new version; a compiler upgrade that
changes output does, and correctly.

## pgit owns build and publish

The tool that records the version↔commit↔integrity binding is the same tool that
produces the artifact — otherwise the binding is a hope, not a guarantee. pgit
*orchestrates* a fixed pipeline (build → protect → pack → publish → record →
store map) and calls each member's configured tools rather than reimplementing them.

Protection — how legibly a member ships to people without its source — is **opt-in
per member** (none by default, `terser`, or `javascript-obfuscator`). It is a
deterministic, behaviour-preserving publish-time transform, and pgit retains a
private source map for every protected version so field crashes can be symbolicated.
Its motivation, invariants and the one open question it turns on are in
`protection.idea.md`.

## Clone, pull, push — and new members arrive on their own

The workspace is the natural unit of every git operation. A clone reconstructs every
member at its recorded coordinate; a pull advances the workspace to a newer, fully
published polycommit; a push publishes members first and the polycommit last, so no
polycommit ever names a commit nobody can fetch. Because the member list lives in the
polycommit, any member added since a developer last synced appears automatically on
their next clone or pull — cloned if they have access, installed from the registry if
they do not.

## Invariants

- **Exact by commit.** A build resolves every member to the recorded commit. A branch
  name is where a human lands, never what a build trusts.
- **Identical builds.** One polycommit produces the same bytes whether a member is
  source or package, for any mix of members, given a clean tree. Uncommitted edits
  are the only licensed difference.
- **One instance per internal package.** However a member is obtained, there is a
  single resolved copy of each internal package across the workspace; a packaged
  member that depends on a package held as source uses *that* source.
- **A member names packages, not paths.** A member's own `package.json` declares
  internal dependencies as ordinary packages; the generated workspace root — not the
  member — decides source versus registry. No `file:../x` ever appears in a member.
- **Only CI publishes.** Versions and releases are minted by CI from a clean,
  pushed polycommit, never from a developer's machine.
- **A release is immutable and complete.** No release tag names a polycommit whose
  members are not all published; a released polycommit's members are retained for as
  long as the release is.
- **Push is ordered.** Members reach their origins before `.polygit` records them.
- **No source is a first-class state, not an error.** A member absent as source and
  installable as a package is a normal, fully supported workspace; restoration does
  not fail because a developer lacks a repository.

## Rejected

- **A single global version for everything.** It reissues unchanged products under
  new numbers, and a breaking change in one member would bump every other product's
  major. The release tag carries the global coordinate instead, without pretending
  to be a package version.
- **A content hash as the version.** Perfectly reproducible and meaningless to the
  product's users; semver carries compatibility intent a hash cannot.
- **Rewriting internal dependencies to exact versions at publish, for loosely
  coupled products.** It makes a published package depend on the whole polycommit, so
  one unchanged member commit comes out as many identical-but-differently-numbered
  packages — the very duplication the per-package version avoids. Exact pinning stays
  *inside* a lockstep group; between products, members depend by range and the root
  lockfile fixes the combination.
- **`file:../x` in member sources.** It bakes a workspace layout into a repository
  that must also build standalone from the registry.
- **Publishing from developer machines.** Reproducibility cannot be guaranteed
  across uncontrolled toolchains, and versions would stop mapping to one commit.

## Open questions

- **Is "no source" a security boundary or a convenience?** It decides the default
  protection level and whether the registry must grant per-package read access
  independently of repository access. Everything else is designed to work either way.
- **Which registry**, and **npm or pnpm** — pnpm supplies workspace linking and
  publish-time rewriting; with npm pgit performs them.
- **Snapshot retention** for feature-branch polycommits, which become unbuildable for
  non-source developers once their members' snapshots are pruned.
- **The pull conflict rule** when two developers' polycommits diverge in member
  state and neither contains the other.

## See also

- `versioning.spec.md` — the detailed, timeless mechanics of versions, releases,
  snapshots and the lock entry.
- `protection.idea.md` — shipping a product without its source: the idea behind
  opt-in minification and obfuscation, and symbolication.
