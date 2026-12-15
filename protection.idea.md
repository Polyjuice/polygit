# Protection — shipping a product without its source

Some members are delivered to people who may build and run them but not read them.
The published package is all such a developer receives, so for those members the
published bytes are not merely compiled output — they are the deliverable, and how
legible they are is a product decision. **Protection** is the publish-time transform
that decides that legibility: none, minification, or obfuscation. It exists because a
polygit workspace is normally mixed — most developers lack source for some members —
and a product's authors may want "lacks source" to also mean "cannot trivially read
the source back out of the package."

## It is a publish-time transform, not a second way to build

Protection does not change what a program *does*; it changes how its shipped form
*reads*. This distinction is what lets it coexist with polygit's invariants.

The identical-build invariant is, precisely, that a polycommit is **reproducible**:
the publishable artifact can be regenerated, byte for byte, from the recorded commit
and toolchain. Protection is part of that artifact's recipe, so it must be
deterministic — but it is a property of the *published* member, not of running from
source. A developer holding a member as source runs it **unprotected**: that is the
fast path, and protection would only cost time and legibility they are entitled to.
The same developer can still *reproduce* the protected artifact on demand — that is
how `pgit verify` confirms their source matches the registry — but reproduction is a
check, not how they run day to day. A developer without the source runs the
protected package. Both observe the same behaviour; only the representation they hold
differs, which is the no-source case working as intended.

## Opt in, per member, because it is not free

Protection is absent by default and chosen per member:

- **none** — the default. Most internal packages gain nothing from protection and
  should not pay for it.
- **terser** — minified and name-mangled. The floor for a shipped product: compact,
  deterministic, and it still symbolicates precisely.
- **javascript-obfuscator** — for the few products whose compiled form is itself
  worth protecting.

Every step up costs something real: build time, and — more subtly — **symbolication
fidelity**. A stack trace from a minified build maps back to the exact original line;
heavier transforms blur that, so a reported frame may resolve only to the start of a
transformed region. Uniform protection would spend that cost on members that do not
need it, which is why it is opt-in rather than a workspace-wide switch.

## The maps are kept, and never shipped

Every protected version retains a **private source map**, keyed to that exact
version. It is how a stack trace in an error report is translated back to original
positions. Shipping the map — the ordinary web habit of serving `.js.map` beside the
code — would hand the source straight back and undo the protection entirely, so the
map is stored as a restricted build artifact and symbolication is done by us from it,
never in the user's browser. Retaining the map is not optional for a protected
member: without it, a crash from the field is unreadable.

## Determinism is a hard requirement

A protection tool that varies its output between runs — javascript-obfuscator
randomises unless pinned — would make the same commit produce different artifacts and
break reproducibility and `pgit verify` outright. So the protection tool, its version
and its seed are part of the polycommit's **toolchain coordinate**, the seed derived
from something stable (the package identity) rather than chosen fresh each run. A
change to a protection tool's version is a toolchain change, and therefore a reason
the published bytes may differ and the version may bump — correctly.

## Protection is not the access boundary

If "no source" is a genuine security boundary rather than a convenience, the control
that enforces it is the registry granting per-package read access independently of
repository access — not the obfuscator. Obfuscation raises the cost of reading
shipped code; it never substitutes for actually withholding it. This matters because
ordinary compiled output is readable JavaScript: whether that is acceptable, or
whether such members must obfuscate and must also guard against map and
build-log leakage, is the one open question below and the thing that decides how much
of this the default should force.

## Invariants

- **Behaviour-preserving.** Protection changes representation only; a protected
  member and its source build the same program.
- **Reproducible.** The protected artifact regenerates byte-for-byte from the commit
  and the pinned toolchain; the protection tool, version and seed are recorded.
- **Opt-in and absent by default.** A member declares its level; silence means none.
- **Maps retained, never shipped.** Every protected version keeps a private map for
  symbolication; no map is served to users.
- **A publish concern.** Protection is applied when publishing (in CI); source mode
  runs unprotected and reproduces protected bytes only to verify.

## Rejected

- **Uniform, workspace-wide obfuscation.** Pays build-time and symbolication cost on
  members that gain nothing, and makes every crash report harder to read.
- **Shipping source maps for nice production stack traces.** Returns the source to
  the user and defeats protection; traces are symbolicated from the retained private
  map instead.
- **Non-deterministic obfuscation** (a fresh random seed per run). Breaks
  reproducibility and `pgit verify`.
- **Obfuscating in source mode too, to make dev and prod "identical".** Slower
  development for no gain; artifact-level reproducibility already guarantees the
  published bytes, and behaviour is identical regardless.
- **Treating obfuscation as the access control.** The registry's per-package access
  is the boundary; obfuscation only raises the cost of reading what was shipped.

## Open questions

- **Is "no source" a security boundary or a convenience?** If a boundary: plain
  compiled output may be unacceptable (it is readable JavaScript), obfuscation
  becomes the default for such members rather than an option, and map storage and CI
  failure reports must be guarded so they do not leak the code they describe. If a
  convenience: the terser floor is enough and the obfuscator is a rarely used option.
  Everything above is written to work either way; this answer only moves the default.

## See also

- `versioning.spec.md` — Symbolication, and the toolchain coordinate in the lock.
- `build-and-publish.spec.md` *(not yet written)* — the build → protect → pack →
  publish → record → store-map pipeline, the `protect` field, and map storage.
