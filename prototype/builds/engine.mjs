// What pgit would do to build packages, reduced to its essentials. The same code decides
// in a workspace and on the build service, so both give a build the same fingerprint.
//
// Nothing here is told which packages exist, in which order they build or how. All of
// that is read from the repositories or worked out from them.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { edgesOf, sha512 } from "../lib/polyrepo.mjs";
import { specifiersIn } from "../typescript-and-import-maps/import-map.mjs";

/** Stands in for pgit's own version. The rules in this file are an input of every build. */
const RULES = "prototype-1";

/** Written beside the built files of a package: which inputs they were built from. */
const STAMP = ".pgit-build.json";

// Fixed identity and dates, and none of the user's git configuration.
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

const hashOf = (...parts) => createHash("sha256").update(parts.join("\0")).digest("hex");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const safe = (name) => name.replace("@", "").replace("/", "-");

export const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

/** Run a command without waiting for it, so that several builds can run at once. */
function execute(command, commandArguments, cwd, env = {}) {
  return new Promise((settle) => {
    const child = spawn(command, commandArguments, {
      cwd,
      env: { ...process.env, CI: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => settle({ code: 1, stdout, stderr: String(error) }));
    child.on("close", (code) => settle({ code, stdout, stderr }));
  });
}

/**
 * @param lab    the shared helpers of ../lib/polyrepo.mjs
 * @param here   directory of the prototype: holds repos/ and recorded-third-party.json
 * @param work   directory to build everything in
 * @param repos  [{ name, stable }]; `stable` lists the packages whose content has a stable version
 */
export function createPolyrepo({ lab, here, work, repos }) {
  const git = (gitArguments, cwd, env = {}) => lab.run("git", gitArguments, { cwd, env: { ...GIT_ENV, ...env } });

  /** Every package of every repository, private ones included. Filled in by prepare(). */
  const everyPackage = [];
  /** Folders that hold a package.json and are not packages, because their repository does not list them. */
  const unlisted = [];
  /** The packages that are published. */
  const packages = [];
  /** The build service: every build it has made, by fingerprint and by package name. */
  const service = { byFingerprint: new Map(), byName: new Map() };
  /** Every build command that was run, for counting. */
  const stepsRun = [];
  let thirdParty;

  const byName = (name) => everyPackage.find((pkg) => pkg.name === name);
  const repoOf = (pkg) => repos.find((repo) => repo.name === pkg.repo);

  // -------------------------------------------------------------------------------------
  // What the repositories say: the parameters
  // -------------------------------------------------------------------------------------

  function createOrigins() {
    for (const repo of repos) {
      repo.origin = join(work, "origins", repo.name);
      cpSync(join(here, "repos", repo.name), repo.origin, { recursive: true });
      git(["init", "--quiet", "--initial-branch=main"], repo.origin);
      git(["add", "--all"], repo.origin);
      git(["commit", "--quiet", "--message", `Initial ${repo.name}`], repo.origin);
      repo.commit = git(["rev-parse", "HEAD"], repo.origin);
    }
  }

  /**
   * How a package is built. A package with a TypeScript build configuration and a compiler
   * among its build-time dependencies needs to say nothing: its command follows. A package
   * whose build is more than its compiler states a `build` script.
   */
  function stepOf(manifest, hasBuildConfiguration) {
    if (manifest.scripts?.build) return { kind: "script", command: manifest.scripts.build };
    if (hasBuildConfiguration && manifest.devDependencies?.typescript) {
      return { kind: "typescript", command: "tsc -p tsconfig.build.json --listFiles" };
    }
    return { kind: "none", command: "" };
  }

  /**
   * The packages of a repository at a commit: its root, and the folders that the root
   * package.json lists under `workspaces`. A folder that is not listed is not a package,
   * whatever it holds.
   */
  function packagesOf(repo) {
    const files = git(["ls-tree", "-r", "--name-only", repo.commit], repo.origin).split("\n");
    const manifestIn = (dir) => {
      const file = dir === "." ? "package.json" : `${dir}/package.json`;
      return files.includes(file) ? JSON.parse(git(["show", `${repo.commit}:${file}`], repo.origin)) : undefined;
    };
    const listed = [manifestIn(".")?.workspaces ?? []].flat().map((folder) => folder.replace(/^\.\//, "").replace(/\/$/, ""));
    if (listed.some((folder) => typeof folder !== "string" || folder.includes("*"))) {
      throw new Error(`${repo.name} lists its packages with a pattern, which this prototype does not read`);
    }
    const folders = files.filter((file) => file.endsWith("/package.json")).map((file) => dirname(file));
    unlisted.push(...folders.filter((dir) => !listed.includes(dir)).map((dir) => `${repo.name}/${dir}`));
    return [".", ...listed]
      .map((dir) => [dir, manifestIn(dir)]) // "." is the root of the repository
      .filter(([, manifest]) => manifest)
      .map(([dir, manifest]) => {
        const has = (name) => files.includes(dir === "." ? name : `${dir}/${name}`);
        return {
          name: manifest.name,
          repo: repo.name,
          dir,
          path: dir === "." ? repo.name : `${repo.name}/${dir}`, // where it sits in a workspace
          manifest,
          private: Boolean(manifest.private),
          stable: Boolean(repo.stable?.includes(manifest.name)),
          configured: has("tsconfig.build.json"),
          ...stepOf(manifest, has("tsconfig.build.json")),
        };
      });
  }

  /** @param known  the third-party record, where it has been read before */
  function prepare(known) {
    createOrigins();
    everyPackage.push(...repos.flatMap(packagesOf));
    for (const pkg of everyPackage) {
      if (everyPackage.filter((other) => other.name === pkg.name).length > 1) throw new Error(`two packages are named ${pkg.name}`);
    }
    packages.push(...everyPackage.filter((pkg) => !pkg.private));
    thirdParty = known ?? lab.recordThirdParty();
    for (const pkg of packages) {
      if (inCircle(pkg)) throw new Error(`${pkg.name} is in a circle: it would have to be built before itself`);
    }
    return { thirdParty };
  }

  const isInternal = (name) => packages.some((pkg) => pkg.name === name);
  /** The internal packages a package names: for running, and with `forBuilding` also for building. */
  const namedBy = (pkg, forBuilding) =>
    Object.keys({
      ...pkg.manifest.dependencies,
      ...pkg.manifest.peerDependencies,
      ...(forBuilding ? pkg.manifest.devDependencies : {}),
    }).filter(isInternal);

  /**
   * Every internal package a build of this one can read, and how much of it. What the
   * package needs to run is read through its declarations. What it needs for building is
   * a tool or a configuration, so that is read whole, with everything it needs to run.
   */
  function readsOf(pkg) {
    const how = new Map();
    const visit = (name, kind) => {
      if (how.get(name) === "whole" || how.get(name) === kind) return;
      how.set(name, kind);
      for (const next of namedBy(byName(name), false)) visit(next, kind);
    };
    for (const name of namedBy(pkg, false)) visit(name, "declarations");
    for (const name of namedBy(pkg, true)) {
      if (!namedBy(pkg, false).includes(name)) visit(name, "whole");
    }
    return how;
  }
  const closureOf = (pkg) => [...readsOf(pkg).keys()].sort();

  /** Whether a package would have to be built before itself, through anything a build needs. */
  function inCircle(pkg) {
    const seen = new Set();
    const reaches = (name) =>
      namedBy(byName(name), true).some((next) => next === pkg.name || (!seen.has(next) && seen.add(next) && reaches(next)));
    return reaches(pkg.name);
  }

  /** Packages with what they depend on first. */
  function inOrder() {
    const ordered = [];
    const visit = (pkg) => {
      if (ordered.includes(pkg)) return;
      for (const name of closureOf(pkg)) visit(byName(name));
      ordered.push(pkg);
    };
    for (const pkg of packages) visit(pkg);
    return ordered;
  }

  /** The recorded third-party packages a package reaches, on every platform. */
  function thirdPartyOf(pkg) {
    const ids = new Set();
    const visit = (name, version) => {
      const id = `${name}@${version}`;
      if (ids.has(id)) return;
      ids.add(id);
      for (const [dependency, pinned] of Object.entries(thirdParty.packages[id].dependencies)) visit(dependency, pinned);
    };
    for (const [name, version] of edgesOf(thirdParty.members[pkg.name] ?? {}, true)) visit(name, version);
    return [...ids].sort().map((id) => `${id} ${thirdParty.packages[id].integrity}`);
  }

  // -------------------------------------------------------------------------------------
  // The fingerprint of a build: everything it is built from
  // -------------------------------------------------------------------------------------

  /** The content of a repository at a commit, as git names it. */
  const treeAt = (repository, commit) => ({ repository, tree: git(["rev-parse", `${commit}^{tree}`], repository) });

  /**
   * The content of a checkout as it is right now: committed or not, tracked or new, and
   * without what git ignores. Equal content gives the same name as a commit of it would.
   */
  function treeOfCheckout(directory) {
    const env = { GIT_INDEX_FILE: join(lab.temporary("index"), "index") };
    git(["read-tree", "HEAD"], directory, env);
    git(["add", "--all"], directory, env);
    return { repository: directory, tree: git(["write-tree"], directory, env) };
  }

  /**
   * A package's own files, and the files of its repository that lie outside every package
   * in a folder. `given` is what a build of it on the service is handed; an empty list
   * stands for the whole repository.
   */
  function sourceOf(pkg, state) {
    const inFolders = everyPackage.filter((other) => other.repo === pkg.repo && other.dir !== ".").map((other) => `${other.dir}/`);
    if (!inFolders.length) return { own: state.tree, shared: hashOf(), given: [] };
    const pathOf = (line) => line.slice(line.indexOf("\t") + 1);
    const outside = git(["ls-tree", "-r", state.tree], state.repository)
      .split("\n")
      .filter((line) => line && !inFolders.some((folder) => pathOf(line).startsWith(folder)));
    return pkg.dir === "."
      ? { own: hashOf(...outside), shared: hashOf(), given: outside.map(pathOf) }
      : {
          own: git(["rev-parse", `${state.tree}:${pkg.dir}`], state.repository),
          shared: hashOf(...outside),
          given: [pkg.dir, ...outside.map(pathOf)],
        };
  }

  /**
   * @param state    the content of the package's repository, from treeAt or treeOfCheckout
   * @param stateOf  name -> { digest, typesDigest } of an internal package this one reads
   */
  function fingerprintOf(pkg, state, stateOf) {
    const { own, shared } = sourceOf(pkg, state);
    return hashOf(
      JSON.stringify({
        rules: RULES,
        node: process.version,
        // What a stated script does is not known, so the machine counts as an input.
        machine: pkg.kind === "script" ? `${process.platform}-${process.arch}` : "any",
        own,
        shared,
        command: pkg.command,
        thirdParty: thirdPartyOf(pkg),
        // The compiler reads only the declarations of what a package needs to run. What a
        // package needs for building counts whole, and a stated script may read anything.
        internal: [...readsOf(pkg)].sort().map(([name, how]) => [
          name,
          pkg.kind === "typescript" && how === "declarations" ? stateOf(name).typesDigest : stateOf(name).digest,
        ]),
      }),
    );
  }

  /** The names for a package's content: all of it, and the part a compiler reads. */
  function digestsOf(tarball) {
    const files = lab.filesOf(tarball);
    const types = createHash("sha256");
    for (const [file, content] of files) {
      let bytes = content;
      if (file === "package.json") {
        const manifest = JSON.parse(bytes.toString("utf8"));
        delete manifest.version;
        bytes = Buffer.from(JSON.stringify(manifest));
      } else if (!file.endsWith(".d.ts")) continue;
      types.update(file).update("\0").update(bytes).update("\0");
    }
    return { digest: lab.digestOf(tarball), typesDigest: types.digest("hex"), files };
  }

  // -------------------------------------------------------------------------------------
  // The generated workspace root
  // -------------------------------------------------------------------------------------

  /**
   * @param present         the packages of this workspace
   * @param sourcePackages  names of the ones held as source; the others are packages
   * @param reachable       also generate the project from which every package is reachable
   * @param leakyRoot       the earlier design, kept as a control: the root depends on every package
   */
  function writeRoot(root, { present, sourcePackages, reachable = true, leakyRoot = false }) {
    const isSource = (pkg) => sourcePackages.has(pkg.name);
    const pin = (pkg) =>
      isSource(pkg) ? `link:./${pkg.path}` : `file:./${relative(root, service.byName.get(pkg.name).tarball)}`;
    const everything = Object.fromEntries(present.map((pkg) => [pkg.name, isSource(pkg) ? "workspace:*" : pin(pkg)]));

    // The root depends on nothing. Node looks for packages in every directory above a
    // file, so whatever the root held would be importable by every package below it,
    // declared or not.
    writeJson(join(root, "package.json"), {
      name: "polygit-workspace-root",
      private: true,
      ...(leakyRoot ? { dependencies: everything } : {}),
    });
    // The place from which every package is reachable sits beside the packages, not above.
    const projects = present.filter(isSource).map((pkg) => pkg.path);
    if (reachable) {
      writeJson(join(root, ".polygit", "all", "package.json"), {
        name: "polygit-all-packages",
        private: true,
        dependencies: everything,
      });
      projects.push(".polygit/all");
    }

    const overrides = {};
    for (const pkg of present) overrides[pkg.name] = pin(pkg);
    for (const [name, edges] of Object.entries(thirdParty.members)) {
      for (const [dependency, version] of edgesOf(edges, true)) overrides[`${name}>${dependency}`] = version;
    }
    for (const [id, entry] of Object.entries(thirdParty.packages)) {
      for (const [dependency, version] of Object.entries(entry.dependencies)) overrides[`${id}>${dependency}`] = version;
    }
    writeFileSync(
      join(root, "pnpm-workspace.yaml"),
      [
        "# Generated from the polycommit. Not committed anywhere.",
        "packages:",
        ...projects.map((project) => `  - ${JSON.stringify(project)}`),
        "overrides:",
        ...Object.entries(overrides).map(([name, target]) => `  ${JSON.stringify(name)}: ${JSON.stringify(target)}`),
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(root, ".npmrc"),
      ["@poly:registry=http://127.0.0.1:1/", "fetch-retries=1", "fetch-retry-mintimeout=100", "fetch-retry-maxtimeout=200", ""].join("\n"),
    );
  }

  /**
   * For the editor only: a tsconfig.json in every package held as source. It extends the
   * committed build configuration and refers to every package this one reads that is also
   * held as source. The build never reads it, and git ignores it.
   */
  function generateEditorConfiguration(workspace) {
    for (const pkg of packages.filter(workspace.isSource)) {
      const directory = join(workspace.root, pkg.path);
      if (!existsSync(join(directory, "tsconfig.build.json"))) continue;
      writeJson(join(directory, "tsconfig.json"), {
        extends: "./tsconfig.build.json",
        compilerOptions: { composite: true },
        references: closureOf(pkg)
          .filter((name) => workspace.sourcePackages.has(name) && byName(name).configured)
          .map((name) => ({ path: relative(directory, join(workspace.root, byName(name).path)) })),
      });
    }
  }

  /** A workspace: the repositories in `source` are cloned, every other package is installed. */
  function createWorkspace({ name, source, leakyRoot = false }) {
    const root = join(work, "workspaces", name);
    mkdirSync(root, { recursive: true });
    for (const repo of repos.filter((entry) => source.has(entry.name))) {
      git(["clone", "--quiet", repo.origin, join(root, repo.name)], work);
      git(["checkout", "--quiet", "--detach", repo.commit], join(root, repo.name));
    }
    const sourcePackages = new Set(packages.filter((pkg) => source.has(pkg.repo)).map((pkg) => pkg.name));
    const workspace = { name, root, source, sourcePackages, isSource: (pkg) => sourcePackages.has(pkg.name) };
    writeRoot(root, { present: packages, sourcePackages, leakyRoot });
    lab.install(root);
    generateEditorConfiguration(workspace);
    return workspace;
  }

  /** Put a checkout back to its recorded commit. */
  function restore(workspace, repoName) {
    const directory = join(workspace.root, repoName);
    git(["checkout", "--quiet", "--force", "--detach", repos.find((repo) => repo.name === repoName).commit], directory);
    git(["clean", "--quiet", "-fd"], directory);
  }

  // -------------------------------------------------------------------------------------
  // One build, and what is checked about it
  // -------------------------------------------------------------------------------------

  /** The files a TypeScript configuration is made of, following `extends`. */
  function configurationFiles(file, seen = []) {
    seen.push(file);
    if (!existsSync(file)) return seen;
    for (const parent of [readJson(file).extends ?? []].flat()) {
      // A package name would be a declared dependency. Only paths are followed here.
      if (parent.startsWith(".")) configurationFiles(resolve(dirname(file), parent), seen);
    }
    return seen;
  }

  /**
   * Run a package's build in a workspace root. Returns whether the command succeeded,
   * its output, and what pgit found wrong with what the build read.
   *
   * @param isSource  which packages are held as source in this root
   */
  async function runStep(pkg, root, isSource) {
    const directory = join(root, pkg.path);
    const realRoot = realpathSync(root);
    const problems = [];
    // A build starts without the files of an earlier one, as it does on the build service.
    rmSync(join(directory, ".dist"), { recursive: true, force: true });
    for (const entry of readdirSync(directory)) {
      if (entry.endsWith(".tsbuildinfo")) rmSync(join(directory, entry));
    }
    // A package without a compiler and without a script has nothing to build. Its files
    // are its package.
    if (pkg.kind === "none") return { compiled: true, output: "", problems };
    stepsRun.push({ name: pkg.name, root });

    if (pkg.kind === "script") {
      const path = `${join(directory, "node_modules", ".bin")}:${process.env.PATH}`;
      const result = await execute("sh", ["-c", pkg.command], directory, { PATH: path });
      return { compiled: result.code === 0, output: `${result.stdout}${result.stderr}`.trim(), problems };
    }

    // The configuration must be made of files of this repository.
    const repository = realpathSync(join(root, pkg.repo)) + sep;
    for (const file of configurationFiles(join(realpathSync(directory), "tsconfig.build.json"))) {
      if (!file.startsWith(repository)) problems.push(`its configuration reads ${relative(realRoot, file)}, outside its repository`);
      else if (!existsSync(file)) problems.push(`its configuration reads ${relative(realRoot, file)}, which does not exist`);
    }

    const [, ...commandArguments] = pkg.command.split(" ");
    const result = await execute(join(directory, "node_modules", ".bin", "tsc"), commandArguments, directory);
    const lines = result.stdout.split("\n").map((line) => line.trim());
    const read = lines.filter((line) => isAbsolute(line) && existsSync(line));
    const output = [...lines.filter((line) => line && !isAbsolute(line)), result.stderr.trim()].filter(Boolean).join("\n");

    // The compiler says which files it read. Each must be the package's own, an installed
    // package, or the built files of a package this one is declared to read.
    const own = realpathSync(directory) + sep;
    const installed = join(realRoot, "node_modules", ".pnpm") + sep;
    const declared = closureOf(pkg)
      .map(byName)
      .filter(isSource)
      .map((other) => join(realRoot, other.path, ".dist") + sep);
    for (const file of read.map((entry) => realpathSync(entry))) {
      if (file.startsWith(own) || file.startsWith(installed) || declared.some((allowed) => file.startsWith(allowed))) continue;
      problems.push(`it reads ${relative(realRoot, file)}, which it has not declared`);
    }
    return { compiled: result.code === 0, output, problems };
  }

  /** Every import in the files of a package must stay inside it or name a declared dependency. */
  function undeclaredImports(files) {
    const manifest = JSON.parse(files.get("package.json").toString("utf8"));
    const declared = new Set([
      manifest.name,
      ...Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies }),
    ]);
    const problems = [];
    for (const [file, content] of files) {
      if (!/\.(js|d\.ts)$/.test(file)) continue;
      for (const specifier of specifiersIn(content.toString("utf8"))) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(specifier)) continue; // node:fs and the like
        if (specifier.startsWith(".")) {
          if (relative(".", join(dirname(file), specifier)).startsWith("..")) {
            problems.push(`${file} imports ${specifier}, which is outside the package`);
          }
          continue;
        }
        const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        if (!declared.has(name)) problems.push(`${file} imports ${name}, which is not among its dependencies`);
      }
    }
    return problems;
  }

  /** Pack a built package as it is, and name its content. The checkout is not changed. */
  function packageOf(pkg, root) {
    const destination = lab.temporary("packed");
    lab.pnpm(["pack", "--pack-destination", destination], join(root, pkg.path));
    const tarball = join(destination, readdirSync(destination).find((entry) => entry.endsWith(".tgz")));
    const { digest, typesDigest, files } = digestsOf(tarball);
    return { tarball, digest, typesDigest, files, problems: undeclaredImports(files) };
  }

  // -------------------------------------------------------------------------------------
  // The build service: one package at a time, alone
  // -------------------------------------------------------------------------------------

  /**
   * Build a package from a commit. It gets its own files, the files of its repository that
   * lie outside every package, and the packages it depends on. No other package of its
   * repository and no other repository is there.
   *
   * @param origin, commit  where to build from; by default the recorded commit
   * @param label           names the build's directory
   * @param keep            whether others may then install and fetch this build
   */
  async function buildOnService(pkg, { origin = repoOf(pkg).origin, commit = repoOf(pkg).commit, label = "first", keep = true } = {}) {
    const state = treeAt(origin, commit);
    const fingerprint = fingerprintOf(pkg, state, (name) => service.byName.get(name));
    const root = join(work, "service", `${safe(pkg.name)}-${label}`);
    const directory = join(root, pkg.repo);
    mkdirSync(directory, { recursive: true });
    const paths = sourceOf(pkg, state).given;
    const archive = execFileSync("git", ["archive", "--format=tar", commit, ...paths], {
      cwd: origin,
      maxBuffer: 64 * 1024 * 1024,
    });
    execFileSync("tar", ["-x", "-C", directory], { input: archive });

    writeRoot(root, {
      present: [pkg, ...closureOf(pkg).map(byName)],
      sourcePackages: new Set([pkg.name]),
      reachable: false,
    });
    lab.install(root);
    const step = await runStep(pkg, root, () => false);
    if (!step.compiled) return { name: pkg.name, fingerprint, failed: true, ...step };
    const packed = packageOf(pkg, root);
    const problems = [...step.problems, ...packed.problems];
    if (problems.length) return { name: pkg.name, fingerprint, failed: true, ...step, problems };

    const declaredVersion = pkg.manifest.version;
    const version = pkg.stable ? declaredVersion : `${declaredVersion}-dev.${packed.digest.slice(0, 7)}`;
    const tarball = lab.pack(join(root, pkg.path), version);
    const record = {
      name: pkg.name,
      fingerprint,
      digest: packed.digest,
      typesDigest: packed.typesDigest,
      version,
      integrity: sha512(tarball),
      tarball: keep ? lab.store({ pkg: pkg.name }, tarball, version) : tarball,
      files: [...packed.files.keys()],
    };
    if (keep) {
      service.byFingerprint.set(fingerprint, record);
      service.byName.set(pkg.name, record);
    }
    return record;
  }

  /** A commit that differs from the recorded one, in a repository of its own. */
  function variantOf(repoName, edit) {
    const repo = repos.find((entry) => entry.name === repoName);
    const origin = join(lab.temporary(`variant-${repoName}`), repoName);
    git(["clone", "--quiet", repo.origin, origin], work);
    edit(origin);
    git(["add", "--all"], origin);
    git(["commit", "--quiet", "--message", "A variant"], origin);
    return { origin, commit: git(["rev-parse", "HEAD"], origin) };
  }

  // -------------------------------------------------------------------------------------
  // A workspace, at the moment something is needed
  // -------------------------------------------------------------------------------------

  /** Put the built files of a build from the service into a checkout. */
  function fetchInto(directory, record) {
    rmSync(join(directory, ".dist"), { recursive: true, force: true });
    const files = lab.filesOf(record.tarball);
    // Built files are the ones git ignores. The others are in the checkout already.
    let ignored = "";
    try {
      ignored = execFileSync("git", ["check-ignore", "--stdin"], { cwd: directory, input: [...files.keys()].join("\n"), encoding: "utf8" });
    } catch {
      // git answers with an error when none of the files is ignored.
    }
    for (const file of ignored.split("\n").filter(Boolean)) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), files.get(file));
    }
  }

  /**
   * Bring every package held as source up to date. Nothing is remembered between calls
   * except the stamp beside each package's built files: every call compares what each
   * package would be built from with what its files were built from.
   *
   * @param fetch        whether a build the service already made is fetched instead of made again
   * @param concurrency  how many builds may run at once
   */
  async function bringUpToDate(workspace, { fetch = false, concurrency = 4 } = {}) {
    const { root } = workspace;
    const trees = new Map();
    const treeOf = (repoName) => {
      if (!trees.has(repoName)) trees.set(repoName, treeOfCheckout(join(root, repoName)));
      return trees.get(repoName);
    };
    const states = new Map();
    const stateOf = (name) => (workspace.sourcePackages.has(name) ? states.get(name) : service.byName.get(name));
    const log = [];
    let running = 0;
    let mostAtOnce = 0;
    const waiting = [];
    const withSlot = async (task) => {
      while (running >= concurrency) await new Promise((free) => waiting.push(free));
      running++;
      mostAtOnce = Math.max(mostAtOnce, running);
      try {
        return await task();
      } finally {
        running--;
        waiting.shift()?.();
      }
    };

    const decide = async (pkg) => {
      const directory = join(root, pkg.path);
      const fingerprint = fingerprintOf(pkg, treeOf(pkg.repo), stateOf);
      const stampFile = join(directory, ".dist", STAMP);
      const stamp = existsSync(stampFile) ? readJson(stampFile) : undefined;
      if (stamp?.fingerprint === fingerprint) return { ...stamp, action: "kept" };

      const known = fetch ? service.byFingerprint.get(fingerprint) : undefined;
      if (known) {
        fetchInto(directory, known);
        const fetched = { name: pkg.name, fingerprint, digest: known.digest, typesDigest: known.typesDigest };
        writeJson(stampFile, fetched);
        return { ...fetched, action: "fetched" };
      }

      const started = Date.now();
      const step = await withSlot(() => runStep(pkg, root, workspace.isSource));
      const ended = Date.now();
      log.push({ name: pkg.name, started, ended });
      if (!step.compiled) return { name: pkg.name, fingerprint, action: "failed", ...step };
      const packed = packageOf(pkg, root);
      const problems = [...step.problems, ...packed.problems];
      if (problems.length) return { name: pkg.name, fingerprint, action: "failed", ...step, problems };
      const built = { name: pkg.name, fingerprint, digest: packed.digest, typesDigest: packed.typesDigest };
      writeJson(stampFile, built);
      return { ...built, action: "built" };
    };

    const settling = new Map();
    const ensure = (pkg) => {
      if (!settling.has(pkg.name)) {
        settling.set(
          pkg.name,
          (async () => {
            // Everything this package reads that is held as source comes first, also what
            // it reaches only through a package that is not held as source.
            const needed = closureOf(pkg).filter((name) => workspace.sourcePackages.has(name));
            const before = await Promise.all(needed.map((name) => ensure(byName(name))));
            const broken = before.find((state) => state.action === "failed" || state.action === "blocked");
            const state = broken
              ? { name: pkg.name, action: "blocked", because: broken.name }
              : await decide(pkg);
            states.set(pkg.name, state);
            return state;
          })(),
        );
      }
      return settling.get(pkg.name);
    };
    await Promise.all(packages.filter(workspace.isSource).map(ensure));
    return { states, log, mostAtOnce };
  }

  /** Run the program of @poly/a from the place where every package is reachable. */
  function runProgram(workspace) {
    const snippet = 'import { report } from "@poly/a"; console.log(JSON.stringify(await report()));';
    return JSON.parse(
      lab.run("node", ["--input-type=module", "--eval", snippet], { cwd: join(workspace.root, ".polygit", "all") }),
    );
  }

  return {
    repos, packages, everyPackage, unlisted, service, stepsRun, git,
    prepare, byName, readsOf, closureOf, inOrder, thirdPartyOf,
    treeOfCheckout, fingerprintOf,
    createWorkspace, restore, generateEditorConfiguration,
    runStep, packageOf, buildOnService, variantOf,
    bringUpToDate, runProgram,
  };
}
