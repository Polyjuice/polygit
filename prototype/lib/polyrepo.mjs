// Shared by the prototypes: a tiny polyrepo in a work directory, and the generated
// workspace root that makes every mix of source and package install the same.
// The design is in workspace-root.spec.md.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

const EXACT_VERSION = /^\d+\.\d+\.\d+(-[\w.]+)?$/;

export function parseArguments(argv, usage) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (!argv[index].startsWith("--") || argv[index + 1] === undefined) throw new Error(usage);
    parsed[argv[index].slice(2)] = argv[index + 1];
  }
  return parsed;
}

export function listFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(directory, entry.name), join(prefix, entry.name))
      : [join(prefix, entry.name)],
  );
}

export const sha512 = (file) =>
  `sha512-${createHash("sha512").update(readFileSync(file)).digest("base64")}`;

/** Dependencies of a member: runtime always, build-time only when asked for. */
export const edgesOf = (edges, withDevelopment) => [
  ...Object.entries(edges.dependencies ?? {}),
  ...(withDevelopment ? Object.entries(edges.devDependencies ?? {}) : []),
];

function fitsThisMachine(entry) {
  const fits = (allowed, actual) =>
    !allowed?.length ||
    (allowed.some((value) => value.startsWith("!"))
      ? !allowed.includes(`!${actual}`)
      : allowed.includes(actual));
  return fits(entry.os, process.platform) && fits(entry.cpu, process.arch);
}

/**
 * @param here       directory of the prototype: holds members/ and recorded-third-party.json
 * @param work       directory to build everything in
 * @param members    [{ name, pkg, stable }]; `stable` marks content that has a stable version
 * @param sourcePin  how a member held as source is pinned: "link" or "workspace"
 * @param paths      how generated files refer to checkouts and tarballs: "relative" or "absolute"
 */
export function createLab({ here, work, members, sourcePin = "link", paths = "relative" }) {
  const PNPM = (process.env.PNPM_CMD ?? "pnpm").split(" ");

  function run(command, commandArguments, settings = {}) {
    try {
      return execFileSync(command, commandArguments, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
        ...settings,
        env: { ...process.env, CI: "1", ...settings.env },
      }).trim();
    } catch (error) {
      const output = `${error.stdout ?? ""}${error.stderr ?? ""}`.trim();
      throw new Error(
        `${command} ${commandArguments.join(" ")}\n  in ${settings.cwd ?? process.cwd()}\n${output}`,
      );
    }
  }

  const pnpm = (pnpmArguments, cwd) => run(PNPM[0], [...PNPM.slice(1), ...pnpmArguments], { cwd });

  // Fixed identity and dates, and none of the user's git configuration, so the member
  // commits come out the same on every run.
  const GIT_ENV = {
    GIT_AUTHOR_NAME: "Prototype",
    GIT_AUTHOR_EMAIL: "prototype@example.invalid",
    GIT_COMMITTER_NAME: "Prototype",
    GIT_COMMITTER_EMAIL: "prototype@example.invalid",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  const git = (gitArguments, cwd) => run("git", gitArguments, { cwd, env: GIT_ENV });

  const temporary = (label) => {
    mkdirSync(join(work, "temporary"), { recursive: true });
    return mkdtempSync(join(work, "temporary", `${label}-`));
  };

  // -------------------------------------------------------------------------------------
  // The polyrepo: member repositories and what the polycommit records
  // -------------------------------------------------------------------------------------

  function createOrigins() {
    for (const member of members) {
      member.origin = join(work, "origins", member.name);
      cpSync(join(here, "members", member.name), member.origin, { recursive: true });
      git(["init", "--quiet", "--initial-branch=main"], member.origin);
      git(["add", "--all"], member.origin);
      git(["commit", "--quiet", "--message", `Initial ${member.pkg}`], member.origin);
      member.commit = git(["rev-parse", "HEAD"], member.origin);
      member.declared = JSON.parse(readFileSync(join(member.origin, "package.json"), "utf8")).version;
    }
  }

  /** Clone a member at its recorded commit. */
  function checkout(member, directory) {
    git(["clone", "--quiet", member.origin, directory], work);
    git(["checkout", "--quiet", "--detach", member.commit], directory);
  }

  /** The files of a member at its recorded commit, without a repository around them. */
  function exportCommit(member) {
    const directory = temporary(member.name);
    const archive = execFileSync("git", ["archive", "--format=tar", member.commit], {
      cwd: member.origin,
      maxBuffer: 64 * 1024 * 1024,
    });
    execFileSync("tar", ["-x", "-C", directory], { input: archive });
    return directory;
  }

  /**
   * The recorded third-party graph: for every dependent, the exact version of each of
   * its dependencies, and a checksum per package. recorded-third-party.json names the
   * versions; the registry supplies each package's own dependency list and checksum.
   *
   *   members   what each member gets for each of its dependencies
   *   tools     build tools of the workspace root, installed when a member is held as source
   *   packages  the version of every further package that is reached through those
   */
  function recordThirdParty() {
    const recorded = JSON.parse(readFileSync(join(here, "recorded-third-party.json"), "utf8"));
    const packages = {};
    const visit = (name, version) => {
      const id = `${name}@${version}`;
      if (packages[id]) return;
      const metadata = JSON.parse(run("npm", ["view", id, "--json"]));
      const dependencies = {};
      packages[id] = {
        integrity: metadata.dist.integrity,
        dependencies,
        optional: Object.keys(metadata.optionalDependencies ?? {}),
        os: metadata.os,
        cpu: metadata.cpu,
      };
      const declared = { ...metadata.dependencies, ...metadata.optionalDependencies };
      for (const [dependency, range] of Object.entries(declared)) {
        // A dependent that asks for one exact version needs no entry in the file.
        const pinned = recorded.packages?.[dependency] ?? (EXACT_VERSION.test(range) ? range : undefined);
        if (!pinned) throw new Error(`${id} depends on ${dependency}, which the record does not cover`);
        dependencies[dependency] = pinned;
        visit(dependency, pinned);
      }
    };
    for (const edges of Object.values(recorded.members)) {
      for (const [name, version] of edgesOf(edges, true)) visit(name, version);
    }
    for (const [name, version] of Object.entries(recorded.tools ?? {})) visit(name, version);
    return { members: recorded.members, tools: recorded.tools ?? {}, packages };
  }

  /**
   * The third-party packages a mix needs on this machine: runtime dependencies of every
   * member, build-time dependencies and build tools only for members held as source, and
   * of the platform-specific packages only the ones for this platform.
   */
  function neededThirdParty(mix, thirdParty) {
    const needed = new Set();
    const visit = (name, version) => {
      const id = `${name}@${version}`;
      const entry = thirdParty.packages[id];
      if (needed.has(id) || !fitsThisMachine(entry)) return;
      needed.add(id);
      for (const [dependency, pinned] of Object.entries(entry.dependencies)) visit(dependency, pinned);
    };
    for (const member of members) {
      for (const [name, version] of edgesOf(thirdParty.members[member.pkg], mix.source.has(member.name))) {
        visit(name, version);
      }
    }
    if (mix.source.size) {
      for (const [name, version] of Object.entries(thirdParty.tools)) visit(name, version);
    }
    return [...needed].sort();
  }

  // -------------------------------------------------------------------------------------
  // Packages: the version is a name for the content, stamped in when it is packed
  // -------------------------------------------------------------------------------------

  function pack(directory, version) {
    const manifestPath = join(directory, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.version = version;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const destination = temporary("packed");
    pnpm(["pack", "--pack-destination", destination], directory);
    return join(destination, readdirSync(destination).find((entry) => entry.endsWith(".tgz")));
  }

  /** The files inside a tarball, as a map from path to bytes. */
  function filesOf(tarball) {
    const directory = temporary("unpacked");
    run("tar", ["-xzf", tarball, "-C", directory]);
    const files = new Map();
    for (const file of listFiles(join(directory, "package")).sort()) {
      files.set(file, readFileSync(join(directory, "package", file)));
    }
    return files;
  }

  /** A hash over the package's files, with the version field left out. */
  function digestOf(tarball) {
    const hash = createHash("sha256");
    for (const [file, content] of filesOf(tarball)) {
      let bytes = content;
      if (file === "package.json") {
        const manifest = JSON.parse(bytes.toString("utf8"));
        delete manifest.version;
        bytes = Buffer.from(JSON.stringify(manifest));
      }
      hash.update(file).update("\0").update(bytes).update("\0");
    }
    return hash.digest("hex");
  }

  /** Snapshot versions are named from the content; a stable version is the declared one. */
  const versionFor = (member, digest) =>
    member.stable ? member.declared : `${member.declared}-dev.${digest.slice(0, 7)}`;

  /** Keep a tarball in the store, which stands in for the build service's cache. */
  function store(member, tarball, version) {
    const kept = join(work, "store", `${member.pkg.replace("@", "").replace("/", "-")}-${version}.tgz`);
    mkdirSync(dirname(kept), { recursive: true });
    cpSync(tarball, kept);
    return kept;
  }

  // -------------------------------------------------------------------------------------
  // The generated workspace root: the only thing that differs between mixes
  // -------------------------------------------------------------------------------------

  function generateWorkspace(mix, thirdParty, settings = {}) {
    const { directory = mix.name, area = "workspaces", pinInternal = true, pinThirdParty = true, only } = settings;
    const root = join(work, area, directory);
    mkdirSync(root, { recursive: true });
    const isSource = (member) => mix.source.has(member.name);
    // `only` limits the workspace to some members: a build needs just one member and
    // what it depends on.
    const present = members.filter((member) => !only || only.includes(member.name));
    const pathTo = (target) => (paths === "absolute" ? target : `./${relative(root, target)}`);
    const tarballOf = (member) => `file:${pathTo(member.artifact.tarball)}`;

    // Source members are cloned at the recorded commit. Packaged members are not on disk.
    for (const member of present.filter(isSource)) checkout(member, join(root, member.name));

    // The root depends on every member, so each is reachable from the workspace root.
    // Build tools are only wanted where something is built from source.
    const manifest = {
      name: "polygit-workspace-root",
      private: true,
      dependencies: Object.fromEntries(
        present.map((member) => [member.pkg, isSource(member) ? "workspace:*" : tarballOf(member)]),
      ),
    };
    if (mix.source.size && Object.keys(thirdParty.tools).length) manifest.devDependencies = thirdParty.tools;
    writeFileSync(join(root, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

    // Overrides pin every name for every dependent, wherever it sits in the graph.
    const overrides = {};
    if (pinInternal) {
      // One copy of each internal package: pinned by name, to the checkout or to the tarball.
      for (const member of present) {
        overrides[member.pkg] = !isSource(member)
          ? tarballOf(member)
          : sourcePin === "workspace"
            ? "workspace:*"
            : `link:${pathTo(join(root, member.name))}`;
      }
    }
    if (pinThirdParty) {
      // Third-party: pinned per dependent, because two dependents may be recorded with
      // different versions of the same package.
      for (const [pkg, edges] of Object.entries(thirdParty.members)) {
        for (const [name, version] of edgesOf(edges, true)) overrides[`${pkg}>${name}`] = version;
      }
      for (const [id, entry] of Object.entries(thirdParty.packages)) {
        for (const [name, version] of Object.entries(entry.dependencies)) overrides[`${id}>${name}`] = version;
      }
    }

    const sources = present.filter(isSource).map((member) => `  - ${JSON.stringify(member.name)}`);
    writeFileSync(
      join(root, "pnpm-workspace.yaml"),
      [
        "# Generated from the polycommit. Not committed anywhere.",
        sources.length ? "packages:" : "packages: []",
        ...sources,
        Object.keys(overrides).length ? "overrides:" : "overrides: {}",
        ...Object.entries(overrides).map(([name, pin]) => `  ${JSON.stringify(name)}: ${JSON.stringify(pin)}`),
        "",
      ].join("\n"),
    );

    // Internal names must never be looked up in a registry. Pointing their scope at a
    // dead address turns any such lookup into a failed install.
    writeFileSync(
      join(root, ".npmrc"),
      [
        "@poly:registry=http://127.0.0.1:1/",
        "fetch-retries=1",
        "fetch-retry-mintimeout=100",
        "fetch-retry-maxtimeout=200",
        "",
      ].join("\n"),
    );
    return root;
  }

  function install(root, extra = []) {
    const started = Date.now();
    pnpm(["install", "--store-dir", join(work, "pnpm-store"), ...extra], root);
    return Date.now() - started;
  }

  /** Third-party packages actually on disk, as `name@version`, read from pnpm's virtual store. */
  function installedThirdParty(root) {
    return readdirSync(join(root, "node_modules", ".pnpm"))
      .filter((entry) => entry.lastIndexOf("@") > 0 && !entry.startsWith("@poly+"))
      .map((entry) => entry.split("_")[0].replaceAll("+", "/"))
      .sort();
  }

  /** Every mix of source and package, from all packages to all source. */
  function mixes() {
    const all = [];
    for (let bits = 0; bits < 2 ** members.length; bits++) {
      const source = members.filter((_, index) => bits & (1 << index)).map((member) => member.name);
      all.push({ name: `source-${source.join("") || "none"}`, source: new Set(source) });
    }
    return all;
  }

  return {
    work, members, sourcePin, paths,
    run, pnpm, git, temporary,
    createOrigins, checkout, exportCommit, recordThirdParty, neededThirdParty,
    pack, filesOf, digestOf, versionFor, store,
    generateWorkspace, install, installedThirdParty, mixes,
  };
}
