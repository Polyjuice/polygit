#!/usr/bin/env node
// Prototype: what an editor sees in a workspace, under three ways of telling
// TypeScript where the other members are. It drives TypeScript's own language server
// the way an editor does: open a file, ask for errors, go to a definition, type into
// another file without saving.
//
//   node run.mjs [--work <dir>]
//
// The members and the third-party record are those of ../typescript-and-import-maps/.
// Nothing outside --work is written. The only network use is the public npm registry.

import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createLab, parseArguments } from "../lib/polyrepo.mjs";
import { buildArtifact, differencesFromPackage, generateTypeScriptProjects, tsc, writeJson } from "../typescript-and-import-maps/build.mjs";
import { startEditor } from "./lsp.mjs";

const options = parseArguments(process.argv.slice(2), "Usage: node run.mjs [--work <dir>]");
const WORK = resolve(options.work ?? join(tmpdir(), "pgit-editor"));

/** The members of the polyrepo, in dependency order. `needs` are the members each depends on. */
const MEMBERS = [
  { name: "c", pkg: "@poly/c", stable: true, needs: [] },
  { name: "b", pkg: "@poly/b", stable: false, needs: ["c"] },
  { name: "a", pkg: "@poly/a", stable: false, needs: ["b", "c"] },
];

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
const lab = createLab({
  here: join(dirname(fileURLToPath(import.meta.url)), "..", "typescript-and-import-maps"),
  work: WORK,
  members: MEMBERS,
});

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const sourcesOf = (mix) => MEMBERS.filter((member) => mix.source.has(member.name));

// ---------------------------------------------------------------------------------------
// Three ways of telling TypeScript where the other members are. Each takes a freshly
// installed workspace, sets it up, and returns how the workspace is then built.
// ---------------------------------------------------------------------------------------

/** A base config at the workspace root that maps each member held as source to its source files. */
function writePathsBase(mix, root) {
  writeJson(join(root, "tsconfig.base.json"), {
    compilerOptions: {
      paths: Object.fromEntries(sourcesOf(mix).map((member) => [member.pkg, [`./${member.name}/src/index.ts`]])),
    },
  });
}

/** The member commits its build settings as tsconfig.build.json, not as tsconfig.json. */
function renameToBuildConfiguration(mix, root) {
  for (const member of sourcesOf(mix)) {
    renameSync(join(root, member.name, "tsconfig.json"), join(root, member.name, "tsconfig.build.json"));
  }
}

const SETUPS = [
  {
    name: "1. as committed",
    inMember: "tsconfig.json (committed)",
    generated: "build projects, outside the members",
    // The member's own tsconfig.json is all the editor sees. The compiler finds the other
    // members through node_modules. Builds use projects generated outside the members.
    apply(mix, root) {
      const project = generateTypeScriptProjects(MEMBERS, mix, root);
      return () => tsc(lab, root, ["-b", project]);
    },
  },
  {
    name: "2. paths, one config per member",
    inMember: "tsconfig.json (committed, extends the root base)",
    generated: "a base config with paths, at the workspace root",
    // Every member's tsconfig.json extends a generated base that maps the members held as
    // source to their source files. The same config is used to build.
    apply(mix, root) {
      writePathsBase(mix, root);
      for (const member of sourcesOf(mix)) {
        const file = join(root, member.name, "tsconfig.json");
        writeJson(file, { extends: "../tsconfig.base.json", ...readJson(file) });
      }
      // There are no references, so each member is compiled by itself, in dependency order.
      return () => {
        for (const member of sourcesOf(mix)) tsc(lab, root, ["-p", join(member.name, "tsconfig.json")]);
      };
    },
  },
  {
    name: "3. paths, for the editor only",
    inMember: "tsconfig.build.json and tsconfig.json (both committed)",
    generated: "a base config with paths at the workspace root; build projects outside the members",
    // The member's tsconfig.json only checks types, with the generated paths. It builds
    // nothing. Builds use tsconfig.build.json through projects generated outside the members.
    apply(mix, root) {
      writePathsBase(mix, root);
      renameToBuildConfiguration(mix, root);
      for (const member of sourcesOf(mix)) {
        writeJson(join(root, member.name, "tsconfig.json"), {
          extends: ["./tsconfig.build.json", "../tsconfig.base.json"],
          compilerOptions: { composite: false, noEmit: true, rootDir: ".." },
        });
      }
      const project = generateTypeScriptProjects(MEMBERS, mix, root, "tsconfig.build.json");
      return () => tsc(lab, root, ["-b", project]);
    },
  },
  {
    name: "4. references, generated in the member",
    inMember: "tsconfig.build.json (committed), tsconfig.json (generated)",
    generated: "tsconfig.json in every member, and a project at the workspace root",
    // The member's tsconfig.json is generated: it extends tsconfig.build.json and adds
    // references to the dependencies that are also held as source.
    apply(mix, root) {
      renameToBuildConfiguration(mix, root);
      for (const member of sourcesOf(mix)) {
        writeJson(join(root, member.name, "tsconfig.json"), {
          extends: "./tsconfig.build.json",
          references: member.needs.filter((name) => mix.source.has(name)).map((name) => ({ path: `../${name}` })),
        });
      }
      writeJson(join(root, "tsconfig.json"), {
        files: [],
        references: sourcesOf(mix).map((member) => ({ path: `./${member.name}` })),
      });
      return () => tsc(lab, root, ["-b"]);
    },
  },
  {
    name: "5. references, generated outside the members",
    inMember: "tsconfig.build.json (committed), no tsconfig.json",
    generated: "projects with references outside the members, and a project at the workspace root",
    // No member has a tsconfig.json. The editor walks up to the one at the workspace root,
    // which references a generated project for every member held as source.
    apply(mix, root) {
      renameToBuildConfiguration(mix, root);
      const project = generateTypeScriptProjects(MEMBERS, mix, root, "tsconfig.build.json");
      writeJson(join(root, "tsconfig.json"), {
        files: [],
        references: sourcesOf(mix).map((member) => ({ path: `./.polygit/typescript/${member.name}.json` })),
      });
      return () => tsc(lab, root, ["-b", project]);
    },
  },
];

// ---------------------------------------------------------------------------------------
// What the editor is asked
// ---------------------------------------------------------------------------------------

/** Where a definition landed, in words. */
function placeOf(file, realRoot) {
  if (!file) return "nowhere";
  const inWorkspace = file.startsWith(realRoot + sep) ? file.slice(realRoot.length + 1) : file;
  if (inWorkspace.startsWith("node_modules")) return "declaration file of the package";
  if (/\.d\.ts$/.test(inWorkspace)) return "declaration file in the checkout";
  return /^[abc]\/src\//.test(inWorkspace) ? "source" : inWorkspace;
}

const editorFor = (root) => startEditor(join(root, "node_modules", ".bin", "tsc"), ["--lsp", "--stdio"], root);

/** A change to @poly/c that breaks @poly/a: a field of an exported type is renamed. */
function breakingChange(text) {
  const changed = text.replace("readonly text: string", "readonly message: string").replace("return { text:", "return { message:");
  if (changed === text) throw new Error("the breaking change could not be made");
  return changed;
}

async function observe(mix, setup) {
  const root = lab.generateWorkspace(mix, thirdParty, { directory: `${mix.name}-setup-${setup.name[0]}` });
  lab.install(root);
  const build = setup.apply(mix, root);
  const realRoot = realpathSync(root);
  const a = join(realRoot, "a", "src", "index.ts");
  const c = join(realRoot, "c", "src", "index.ts");
  const seen = {};

  // 1. A fresh checkout: installed, nothing built yet.
  let editor = await editorFor(root);
  editor.open(a);
  seen.freshErrors = await editor.errorsIn(a);
  seen.freshDefinitionInC = placeOf(await editor.definitionOf(a, "c.later", 2), realRoot);
  await editor.close();

  // 2. The build of this setup, and whether it gives the files of the packages.
  try {
    build();
    seen.build = "ok";
    seen.differences = sourcesOf(mix).flatMap((member) =>
      differencesFromPackage(lab, member, root).map((line) => `${member.pkg} ${line}`),
    );
  } catch (error) {
    seen.build = [...error.message.matchAll(/error TS\d+[^\n]*/g)]
      .map((match) => match[0].replaceAll(`${realRoot}/`, "").replaceAll(`${root}/`, ""))
      .slice(0, 3).join(" | ") || error.message;
    return seen;
  }

  // 3. Everything built: errors, and where "go to definition" leads.
  editor = await editorFor(root);
  editor.open(a);
  seen.builtErrors = await editor.errorsIn(a);
  seen.definitionInC = placeOf(await editor.definitionOf(a, "c.later", 2), realRoot);
  seen.definitionInB = placeOf(await editor.definitionOf(a, "b.greet", 2), realRoot);

  // 4. Type a breaking change into @poly/c without saving. Does @poly/a notice?
  const before = readFileSync(c, "utf8");
  editor.open(c);
  editor.edit(c, breakingChange(before));
  seen.errorsInCWhileTyping = await editor.errorsIn(c);
  seen.noticedWhileTyping = (await editor.errorsIn(a)).some((error) => error.startsWith("TS2339"));
  await editor.close();

  // 5. Save the change and rebuild, as a compiler in watch mode would. A new editor
  //    session stands in for the editor picking up the rebuilt files.
  writeFileSync(c, breakingChange(before));
  try {
    build();
    seen.rebuild = "ok";
  } catch (error) {
    seen.rebuild = [...error.message.matchAll(/\b[abc]\/src\/[\w.]+\(\d+,\d+\): error TS\d+/g)].map((match) => match[0]).join(" | ") || "failed";
  }
  editor = await editorFor(root);
  editor.open(a);
  seen.noticedAfterRebuild = (await editor.errorsIn(a)).some((error) => error.startsWith("TS2339"));
  await editor.close();
  return seen;
}

// ---------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------

console.log(`pnpm ${lab.pnpm(["--version"], WORK)}, node ${process.version}`);
console.log(`work directory: ${WORK}\n`);

lab.createOrigins();
const thirdParty = lab.recordThirdParty();
for (const member of MEMBERS) member.artifact = buildArtifact(lab, member, thirdParty);
console.log(`TypeScript ${thirdParty.tools.typescript}, driven through its language server (tsc --lsp)\n`);

const MIXES = [
  { name: "all-source", label: "a, b and c held as source", source: new Set(["a", "b", "c"]) },
  { name: "b-packaged", label: "a and c held as source, b as a package", source: new Set(["a", "c"]) },
];

const yes = (value) => (value === undefined ? "–" : value ? "yes" : "no");
const COLUMNS = [
  ["setup", 46, (seen, setup) => setup.name],
  ["errors, fresh", 15, (seen) => (seen.freshErrors.length ? `${seen.freshErrors.length} (${seen.freshErrors[0].split(" ")[0]})` : "none")],
  ["definition, fresh", 19, (seen) => seen.freshDefinitionInC],
  ["build", 8, (seen) => (seen.build === "ok" ? "ok" : "FAILS")],
  ["same files", 12, (seen) => (seen.differences ? yes(!seen.differences.length) : "–")],
  ["live while typing", 19, (seen) => yes(seen.noticedWhileTyping)],
  ["after rebuild", 13, (seen) => yes(seen.noticedAfterRebuild)],
];

console.log("Columns:");
console.log("  errors, fresh       errors the editor shows in a, in a fresh checkout where nothing is built");
console.log("  definition, fresh   where go-to-definition leads from a into c, in that fresh checkout");
console.log("  build               whether the setup's build of the members held as source succeeds");
console.log("  same files          whether that build gives exactly the files of the packages");
console.log("  live while typing   whether a shows the error while a breaking change is typed into c, unsaved");
console.log("  after rebuild       whether a shows it once the change is saved and rebuilt\n");

const results = [];
let unexpected = 0;
for (const mix of MIXES) {
  console.log(`${mix.label}:`);
  console.log(`  ${COLUMNS.map(([title, width]) => title.padEnd(width)).join("")}`);
  for (const setup of SETUPS) {
    let seen;
    try {
      seen = await observe(mix, setup);
    } catch (error) {
      unexpected++;
      console.log(`  ${setup.name}: UNEXPECTED ERROR\n${error.message}`);
      continue;
    }
    results.push({ mix: mix.name, setup: setup.name, inMember: setup.inMember, generated: setup.generated, ...seen });
    console.log(`  ${COLUMNS.map(([, width, cell]) => String(cell(seen, setup)).padEnd(width)).join("")}`);
    if (seen.build !== "ok") console.log(`      build: ${seen.build.split(" | ")[0]}`);
    if (seen.differences?.length) console.log(`      differs from the packages: ${seen.differences.join(", ")}`);
  }
  console.log("");
}

console.log("What each setup puts where:");
for (const setup of SETUPS) {
  console.log(`  ${setup.name}\n      in a member: ${setup.inMember}\n      generated:   ${setup.generated}`);
}
console.log("");

writeJson(join(WORK, "result.json"), { typescript: thirdParty.tools.typescript, results });
console.log(`Details: ${join(WORK, "result.json")}`);
process.exitCode = unexpected ? 1 : 0;
