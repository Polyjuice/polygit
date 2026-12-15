# Versioning, releases and the lock entry

Detailed mechanics behind `polygit.idea.md`. Timeless: it describes how the scheme
works, not what has been built. Where a rule has a reason that is not obvious, the
reason is given; where an alternative was weighed, it is named.

## The lock entry is the polycommit

A polycommit *is* the lock. There is no second lockfile. It is a commit in
`.polygit/` carrying two tracked documents — the membership (`config.json`) and the
recorded state (`state.json`) — and, by reference, the toolchain and the pinned
third-party dependency set. Git supplies its history, branching, diff and review for
free; a polycommit on a branch is a moving line of development, a polycommit under a
tag is a fixed point.

For each member the recorded state carries:

| Field | Meaning | Used by |
|---|---|---|
| `commit` | the exact revision | source mode checkout |
| `version` | the published npm version built from that revision | package mode install |
| `integrity` | checksum of the published tarball | the identical-build proof |
| `branch` | where a human develops this member | landing after checkout, never the build |

The toolchain coordinate (Node, the compiler, the protection tools and their exact
versions) and the root lockfile that fixes every third-party dependency are recorded
once per polycommit, because they are shared across members and are as load-bearing
for reproducibility as any member commit. Two polycommits with identical member
commits but different compilers are different builds, and the lock must say so.

## A package version names a commit, not a branch

Every published version corresponds to exactly one member commit. The correspondence
is recorded in both directions: a tag in the member repository (`burpanet@3.4.1`) and
the commit embedded in the published package (npm's own `gitHead`). A branch is never
the referent of a version — it moves, and a version must not.

## Publish only what actually changed

The question is never "are there new commits?" but "would the published bytes
differ?" The test is mechanical: build the member, pack it, and compare the result
against the last published version's integrity.

- **Identical bytes → no new version.** The next polycommit pairs the newer `commit`
  with the unchanged `version`; the recorded `integrity` proves they coincide, so a
  developer without source still gets the right bytes. This is what keeps burpanet
  3.4.1 from being reissued across workspace releases in which burpanet did not
  change.
- **Different bytes → a new version.** A source change, a dependency bump that
  reaches the output, or a compiler upgrade all qualify, and all are correct.

The comparison is on *published* content, so files excluded from the package (tests,
fixtures, local config) never force a version. A member whose commit changed for
docs or CI alone produces no new version at all.

## Snapshots carry development between releases

Because the normal workspace is mixed — most developers lack source for some members
— *every* pushed polycommit, on any branch, must be installable from the registry
alone. A member that changed therefore publishes a **snapshot version** at each
pushed polycommit, not only at releases: a prerelease identifier derived from the
member's own commit, for example `3.5.0-dev.20261215.ab12cd3`, under a `dev`
dist-tag so it is never the default install. Derivation from the member's commit (not
from the polycommit) means an unchanged member yields the same snapshot identifier
and is still not republished.

A snapshot is as reproducible as a release; the only difference is intent and
retention. Releases are kept indefinitely; branch snapshots may be pruned, which is
what makes an old feature-branch polycommit eventually unbuildable for a developer
without that member's source — an accepted, documented consequence, not a defect.

## A release names a tested combination

A release is an immutable tag on a polycommit (`2026.12.0`). It is minted by CI, only
after every member it names is published, and it is a bill of materials, never an npm
version. Checking out a release reconstructs exactly the combination that was built
and tested together. Nothing outside the workspace ever needs to know release
numbers; an outside consumer of burpanet sees only burpanet's semver.

The ordering is strict and exists to keep a release honest: members publish, *then*
the polycommit records their versions, *then* the tag is applied. No release can
point at a version that is not on the registry.

## Between products, ranges; within a group, exact

Internal dependencies between loosely coupled products are declared as ordinary
semver **ranges** in the member's own `package.json` (`"@org/util": "^1.2"`). The
member thus builds standalone from the registry like any npm package, and a new
`util` release does not force a new burpanet. The exact combination is fixed not by
the dependency declaration but by the **root lockfile** in the polycommit, so source
and package developers resolve the identical set.

Exact pinning is confined to a **lockstep group** — members that always change and
release together and share one version. Within such a group, and only there, internal
dependencies may be pinned to the exact shared version, because there the coupling is
real and the duplication cost does not arise.

## One instance per internal package

The identical-build invariant requires that there be a single resolved copy of each
internal package across the workspace, regardless of how each member was obtained. A
packaged member B that depends on package C resolves to C whether C is installed from
the registry or held as source; if C is source, B uses that source.

This is a property of the **generated workspace root**, which pgit writes from the
polycommit — never of any member. The member names C as a package; the root maps that
name to a local linked directory or to a registry version. In a no-bundler ESM
world, once the name resolves to a single location, both Node resolution and the
browser import map point every dependent at the same place; only the content behind
the name differs between source and package, and the invariant guarantees that
content is equal.

## Symbolication

Every protected version retains a **private source map**, keyed by that exact
version, stored as a restricted build artifact alongside — but never inside — the
published package. A stack trace arriving in an error report identifies the member
and version; the matching map translates each frame back to original file, line and
column. Minified output maps back precisely; heavier transforms map back more
coarsely, which is one reason protection is opt-in per member rather than uniform.

## Rejected

- **A separate lockfile beside the polycommit.** Two sources of truth that drift;
  the polycommit already is the lock, with history git maintains.
- **Versioning snapshots from the polycommit identifier.** It would give an unchanged
  member a new snapshot every polycommit, defeating publish-on-change. Snapshots are
  keyed to the member's own commit.
- **Recording only commits and deriving versions later.** A version must be fixed at
  publish and embedded in the artifact; deriving it after the fact cannot be trusted
  to match what was published.
