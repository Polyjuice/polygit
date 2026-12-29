# polygit

Git-like version control across multiple repositories.

Polygit treats a collection of git repositories as a single unit, enabling synchronized branching, checkout, and commit operations across all member repos.

**Command:** Both `polygit` and `pgit` work identically. Examples use `pgit` for brevity.

## Key Features

- **Polycommits**: Versioned snapshots of exact commits across all member repositories
- **Unified branching**: Create/checkout branches in all repos simultaneously
- **Worktree sets**: Git worktrees spanning all member repos
- **Preview worktrees**: Auto-merge multiple feature branches for testing parallel work
- **Claude conflict resolution**: AI-powered merge conflict resolution using Claude Agent SDK

## Installation

```bash
npm install -g polygit
```

This installs both `polygit` and `pgit` commands.

## Quick Start

```bash
# Initialize a polyrepo in a directory containing git repos
cd my-projects
pgit init

# Create a branch across all repos
pgit branch feature/new-feature

# Switch all repos to that branch
pgit checkout feature/new-feature

# Check status of all repos
pgit status

# Commit a snapshot of current state
pgit commit -m "Synchronized commit"
```

## Commands

### clone

Clone an existing workspace from its **meta-repository** (the remote for `.polygit/`):

```bash
pgit clone <meta-repository> [directory]
pgit clone --branch <branch-or-tag> <meta-repository> [directory]
```

This creates `<directory>/.polygit`, clones the recorded member repositories,
and checks out their exact saved revisions, even if their remote branches have
advanced. Without a directory argument, the repository name is used. A destination
must be absent or empty. The selected metadata branch remains attached; members
start at their recorded commits. Use `pgit checkout <branch>` to switch to member
development branches afterward.

If a member cannot be restored, clone returns a nonzero exit status and keeps the
metadata and any completed clones. After resolving the issue, retry with
`pgit checkout <polycommit-sha>` from the new workspace.

### init

Initialize a polygit repository.

```bash
pgit init [--name <name>] [member...]
```

Creates a `.polygit/` directory that tracks the state of all member repositories.

Without names, every git repository directly in the directory becomes a member.
With names, exactly those folders do. Name them where the directory also holds
second checkouts of a repository, or repositories that are not part of the polyrepo:

```bash
pgit init burpanet flow rescriber
```

### status

Show the status of all member repositories.

```bash
pgit status
```

Displays branch, uncommitted changes, and sync state for each member.

### commit

Create a polycommit (synchronized snapshot).

```bash
pgit commit -m "message"
```

Records the current branch and commit of each member repository.

Commit file changes inside each member first: a polycommit records existing commits,
not uncommitted edits. If any member cannot be read, capture fails and preserves the
previous snapshot.

### checkout

Checkout a branch or polycommit across all repos.

```bash
pgit checkout <ref>
```

If the ref is a branch name, switches all repos to that branch. If it's a polycommit, restores the exact state recorded in that commit.

Historical checkout uses the configuration and commit SHAs from that polycommit,
with detached member HEADs; it does not rewind development branches. Missing member
commits cause an error rather than falling back to current branch tips. A failure
during checkout returns a nonzero exit status and reports that some members may
already have switched.

Missing member repositories are cloned automatically from the URLs in the target
snapshot. Missing commit objects are fetched as needed, first through a
`polygit/commits/<SHA>` snapshot tag if available, otherwise by requesting the SHA.
Servers that do not permit direct SHA requests must provide the snapshot tag.
Member URLs must be absolute paths or repository URLs, not relative local paths.
Existing non-repository directories and symlinks are never overwritten, and
repositories absent from the target snapshot are not deleted.

```bash
pgit checkout <ref> --offline  # Fail if a repo or commit is unavailable locally
```

`--offline` disables member cloning and fetching. The target metadata ref must
already be available locally in either mode. Member revisions must have been
published to their recorded origins before another machine can restore them.

### pull

Pull every member from the upstream of the branch it is on.

```bash
pgit pull
```

Each member is fetched from its own remote, and its branch is brought up to what
its upstream has. The members are pulled several at a time, and one that cannot be
pulled does not hold up the others. The report lists every member under one of
four headings:

| Heading | Meaning |
|---|---|
| Pulled | the branch was moved forward, or merged with its upstream |
| Already up to date | the upstream had nothing new |
| Nothing to pull from | the member is not on a branch, its branch follows no branch of a remote, or it has no origin |
| NOT pulled | the upstream has commits that could not be taken; the exit status is then nonzero |

A pull never rebases and never discards anything:

- A member with nothing of its own is moved forward.
- A member with commits of its own is merged with its upstream, by an ordinary git
  merge. The merge commit is made in that member and is not pushed.
- A merge that would conflict is not started. pgit tries it first without touching
  the checkout (this needs git 2.38 or newer), names the files that conflict, and
  leaves the member as it is. Merge it by hand.
- Uncommitted changes are kept. Where they are in the way of an incoming commit,
  that member is left as it is.

A pull changes no polycommit. Run `pgit commit` afterwards to record where the
members are now.

This is the pull of a workspace that has no meta-repository to follow: every member
follows its own origin. In a workspace whose `.polygit` has a remote, `pgit pull`
refuses. Fetch in `.polygit` and use `pgit checkout <polycommit>` there.

### order

Show which member reads which, and the order the members build in.

```bash
pgit order
```

It reads what the members themselves say, each time it runs, and keeps no record.
It changes nothing and builds nothing.

- **A member's packages** are its root, where the root has a `package.json`, and
  the folders in the list that its own package manager reads: `workspaces` in the
  root `package.json`, or `packages` in `pnpm-workspace.yaml`. Patterns are
  followed. A folder that is not listed is not a package.
- **A member reads another** when one of its packages names one of the other's
  packages among its dependencies, of any kind. A dependency stated by path, such
  as `file:../burpanet/burpanetjs`, is followed into the member the path leads to.
  Any other is followed by its name.
- **The order** is given in steps. The members of one step read nothing of each
  other and can build at the same time.
- **A circle** is a set of members that read each other, so that none could be
  built first. It is shown as one step, and the exit status is then nonzero.

The report also lists what it could not follow: a name that more than one member
holds, a path that leads to no member, and the members that hold no package.

It does not read lockfiles, so a package of another member that only a third-party
package asks for is not seen. It does not read paths in other configuration, such
as `paths` in a `tsconfig.json`.

### branch

Manage branches across all repos.

```bash
# Create a branch in all repos
pgit branch <name>

# List branches (coming soon)
pgit branch --list
```

### log

Show polycommit history.

```bash
pgit log
```

### worktree

Manage worktree sets across all member repositories.

```bash
# Create a new worktree set
pgit worktree add <name> [ref]

# List worktree sets
pgit worktree list

# Remove a worktree set
pgit worktree remove <name>
```

Removal refuses uncommitted changes, including untracked files. Commit or stash
your work before removing a worktree set or preview.

### preview

Manage preview worktrees that auto-merge multiple feature branches.

```bash
# Create a preview worktree
pgit preview add <name> <base> <feature>...

# List preview worktrees
pgit preview list

# Update/refresh a preview worktree
pgit preview update [name]

# Remove a preview worktree
pgit preview remove <name>
```

#### Examples

```bash
# Merge two features onto main
pgit preview add my-preview main feature/auth feature/api

# Use rebase strategy instead of merge
pgit preview add my-preview main feature/auth feature/api -s rebase

# Use Claude AI to resolve conflicts
pgit preview add my-preview main feature/auth feature/api -s claude
```

#### Options for `preview add`

- `-s <strategy>`: Merge strategy: `merge` (default), `rebase`, or `claude`
- `-o <spec>`: Per-member override (format: `member:base=branch,features=f1,f2`)
- `--uncommitted <mode>`: Default for uncommitted changes: `include` (default) or `discard`

#### Options for `preview update`

- `-s <strategy>`: Override merge strategy
- `--no-uncommitted`: Discard all uncommitted changes
- `--uncommitted`: Include all uncommitted changes
- `--uncommitted-for <member>`: Include uncommitted only for specific members
- `--dry-run`: Show what would be merged without making changes

By default, uncommitted changes are included (uses the setting from `preview add`).

## Preview Worktrees

Preview worktrees solve the problem of testing multiple parallel feature branches together. This is especially useful when:

- Multiple developers (or AI agents) are working on separate features
- You need to test how features interact before merging to main
- You want an auto-updated environment that combines work from multiple branches

Previews use detached worktrees, so source branches remain unchanged and multiple
previews can share a base that is also checked out in your main workspace. Refresh
rebuilds from the current local base and feature branches. Merge or edit-restoration
conflicts return a nonzero exit status; stashed edits remain available for recovery.

### Example Workflow

```bash
# Create a preview worktree combining two features
pgit preview add test-integration main feature/auth feature/api

# Work in the preview worktree
cd .worktrees/test-integration

# After making changes to feature branches, refresh:
pgit preview update

# When done, remove the preview
cd ..
pgit preview remove test-integration
```

### Merge Strategies

1. **merge** (default): Standard git merge with merge commits
2. **rebase**: Rebase features onto base (fails on conflicts)
3. **claude**: Use Claude AI to automatically resolve merge conflicts

## Claude Conflict Resolution

When using `--strategy claude`, polygit uses the Claude Agent SDK to automatically resolve merge conflicts.

### Setup

1. Install the Claude Agent SDK (included as a dependency)

2. Configure your API key in `~/.polygit/config.json`:

```json
{
  "anthropicApiKey": "sk-ant-..."
}
```

Or set the `ANTHROPIC_API_KEY` environment variable.

### How It Works

When a merge conflict occurs:
1. Polygit reads the file with conflict markers
2. Sends the content to Claude with instructions to resolve
3. Claude analyzes both sides and produces a merged version
4. The resolved content is written back and staged

## Configuration

### Global Configuration

`~/.polygit/config.json`:

```json
{
  "anthropicApiKey": "sk-ant-..."
}
```

### Repository Configuration

`.polygit/config.json`:

```json
{
  "name": "my-polyrepo",
  "members": [
    { "path": "./repo-a" },
    { "path": "./repo-b" }
  ]
}
```

## How It Works

Polygit uses a `.polygit/` directory (itself a git repository) to track the synchronized state of all member repositories. Each "polycommit" is actually a commit in this meta-repository that records:

- The current branch of each member
- The current commit SHA of each member
- Any additional metadata

This approach provides:
- Full git semantics for the polyrepo
- Ability to checkout any historical synchronized state
- Branch and merge operations at the polyrepo level

## License

MIT
