# Protection: making a package hard to read

Most developers hold some members only as packages, because the source of those
members is withheld to prevent theft. A package still contains code. By default it
is the member's compiled output, which is readable JavaScript close to its source.

**Protection** is a step in building a package that makes the code harder to read:
minification or obfuscation. It is always opt-in, per member. A member that has not
asked for it is never minified or obfuscated.

## What it is, and what it is not

- **It changes how the code reads, not what it does.** A protected package and the
  member's source are the same program.
- **It is part of building the package.** The build service applies it to every
  package it builds for the member. A stable version has the same content as the
  snapshot it was created from, so protection cannot be added at publishing.
- **It never applies to source.** A developer who holds a member as source runs it
  plain. That is the fast path, and they can read the code anyway.
- **It is not the access boundary.** What keeps source away from a developer is that
  they cannot clone the repository and that nothing they receive contains it.
  Protection only raises the cost of reading what they do receive. It does not stop
  a package that runs on someone's machine from being copied and run.

## Opt-in, per member

A member declares its level in its own repository. Declaring nothing means none.

| Level | What the package contains | What it costs |
|---|---|---|
| none (the default) | the compiled output, as built | nothing |
| `terser` | minified code with shortened names | some build time; a stack trace still maps back to the exact line |
| `javascript-obfuscator` | obfuscated code | more build time; the code can become larger and slower; a stack trace can map back less precisely |

Nothing turns protection on except the member's own declaration. A restricted
repository does not, and there is no setting for the whole polyrepo. An owner who
withholds source and also wants the package hard to read asks for it.

The reasons it is not a default:

- **Every level above none costs build time,** and the first person to need a new
  build waits for it.
- **Heavier levels blur crash reports.**
- **Most members gain nothing from it.**
- **The owner is the one who knows** whether the compiled form is worth protecting.

## The same output every time

A build that was dropped from the cache must come out identical when it is built
again, and `ppack verify` rebuilds a package to compare its content with the
recorded digest. So protection has to give the same output for the same input,
every time.

- The protection tools, their exact versions and their settings are part of the
  polycommit's toolchain coordinate.
- A tool that needs a random seed gets one derived from the package's name, never a
  fresh one.
- A new version of a protection tool is a toolchain change like any other. It can
  change the output, and the member then gets a new version.

A developer who holds a protected member as source can rebuild the protected package
to check it. That is a check, not how they run the code.

## Source maps stay private

A stack trace from protected code is unreadable by itself. Every build of a
protected member therefore keeps a **private source map** from the protected code
back to the original.

- **The map is never in the package.** It would hand the source straight back.
- **It is stored where only those who may read the member's source can reach it.**
- **Error reports are translated on the server side,** never on the machine where
  the code ran.
- **A protected build without its map is not a finished build.** Without the map, a
  crash report from that build could not be read.

How long a map is kept is in `versioning.spec.md`.

## Invariants

- **Always opt-in.** A member is minified or obfuscated only if it declares a level.
- **Same behaviour.** Protection changes how code reads and nothing else.
- **Same output every time.** A protected package can be rebuilt byte for byte from
  its recorded inputs.
- **Every package of a protected member is protected,** snapshot and stable version
  alike.
- **Source runs plain.** Protection is never applied to a member held as source.
- **The map is kept, and never handed out.**

## Rejected

- **Protection by default for members whose repository is restricted.** It would
  spend build time and crash-report quality on members whose owners did not ask for
  it. The owner opts in.
- **One protection level for the whole polyrepo.** It pays the same costs on members
  that gain nothing.
- **Protecting only stable versions.** The snapshot is the same content under
  another name, and it would hand out what the stable version hides.
- **Source maps inside packages,** for readable stack traces on the spot. They
  return the source. Traces are translated from the private map.
- **A fresh random seed for each build.** The same inputs would give different
  packages, and nothing could be rebuilt or verified.
- **Protecting code that runs from source,** so that development and delivery look
  identical. It slows development and changes nothing in behaviour.
- **Treating protection as the access control.** Access to repositories and packages
  is the boundary. Protection only raises the cost of reading what was handed out.

## See also

- `polygit.idea.md`: why source is withheld, and the build service.
- `versioning.spec.md`: the toolchain coordinate, what is kept and for how long, and
  how a stack trace is translated.
