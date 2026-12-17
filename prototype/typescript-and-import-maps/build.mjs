// Building TypeScript members: as the build service would, and as a workspace would.
// Shared with ../editor/.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listFiles, sha512 } from "../lib/polyrepo.mjs";

export const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

/** Run the compiler that the workspace root installed. */
export const tsc = (lab, root, tscArguments) =>
  lab.run(join(root, "node_modules", ".bin", "tsc"), tscArguments, { cwd: root });

/**
 * The build service, reduced to its essentials. A member is built from its recorded
 * commit, against the packages of the members it depends on, with its own tsconfig.
 */
export function buildArtifact(lab, member, thirdParty) {
  const buildOnce = (label) => {
    const mix = { name: `${member.name}-${label}`, source: new Set([member.name]) };
    const root = lab.generateWorkspace(mix, thirdParty, { area: "builds", only: [member.name, ...member.needs] });
    lab.install(root);
    tsc(lab, root, ["-p", join(member.name, "tsconfig.json")]);
    return join(root, member.name);
  };
  const directory = buildOnce("first");
  // The digest ignores the version, so it can be taken from a pack under the declared one.
  const digest = lab.digestOf(lab.pack(directory, member.declared));
  const version = lab.versionFor(member, digest);
  const first = lab.pack(directory, version);
  const second = lab.pack(buildOnce("again"), version); // a rebuild after eviction
  return {
    digest,
    version,
    integrity: sha512(first),
    tarball: lab.store(member, first, version),
    files: [...lab.filesOf(first).keys()],
    rebuildIsIdentical: sha512(first) === sha512(second),
  };
}

/**
 * Generated for TypeScript, outside the members: one project per member held as source.
 * Each extends the member's own tsconfig and adds what only the workspace knows: which
 * of the member's dependencies are also held as source. Returns the project to build.
 * `configuration` is the name of the file the member commits its own settings in.
 */
export function generateTypeScriptProjects(members, mix, root, configuration = "tsconfig.json") {
  const directory = join(root, ".polygit", "typescript");
  const sources = members.filter((member) => mix.source.has(member.name));
  for (const member of sources) {
    writeJson(join(directory, `${member.name}.json`), {
      extends: `../../${member.name}/${configuration}`,
      compilerOptions: { tsBuildInfoFile: `./${member.name}.tsbuildinfo` },
      references: member.needs.filter((name) => mix.source.has(name)).map((name) => ({ path: `./${name}.json` })),
    });
  }
  writeJson(join(directory, "tsconfig.json"), {
    files: [],
    references: sources.map((member) => ({ path: `./${member.name}.json` })),
  });
  return join(".polygit", "typescript", "tsconfig.json");
}

/** How the files a member built in a workspace differ from the files in its package. */
export function differencesFromPackage(lab, member, root) {
  const packaged = lab.filesOf(member.artifact.tarball);
  const differing = [...packaged.keys()].filter((file) => {
    if (file === "package.json") return false;
    const built = join(root, member.name, file);
    return !(existsSync(built) && readFileSync(built).equals(packaged.get(file)));
  });
  const built = existsSync(join(root, member.name, ".dist"))
    ? listFiles(join(root, member.name, ".dist"), ".dist").filter((file) => /\.(js|d\.ts)$/.test(file))
    : [];
  return [
    ...differing.map((file) => `differs: ${file}`),
    ...built.filter((file) => !packaged.has(file)).map((file) => `not in the package: ${file}`),
  ];
}
