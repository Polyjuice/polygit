// A registry that stands in for the private registry. It answers every name.
//
//   node registry.mjs <directory> [<upstream>]
//
// Our own packages it answers from the directory, which holds, for every published
// version, <name>/<version>.tgz and <name>/<version>.json (the package's manifest), with
// "/" in a name written as "+".
//
// Every other name it passes on to the upstream registry, where one is given, and keeps
// what it gets. Without an upstream such a name is answered with "not found".
//
// It never passes on a name of ours. A name is ours when the directory holds a package
// under it, or when `.names.json` in the directory lists it: the registry is told a new
// name before any version of it exists.
//
// For the checks it writes every name it passes on into `.passed.log`, one a line, and
// reads `.options.json`: `{ "dropTimes": true }` leaves the publish times out of what it
// passes back, and `{ "dry": ["a-name", "@scope/*"] }` names what is written down as
// passed on and then not sent anywhere. The names of the fixtures are kept on the machine
// that way.
//
// It prints the address it listens on.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const directory = process.argv[2];
const upstream = process.argv[3]?.replace(/\/$/, "");
const folderOf = (name) => join(directory, name.replace("/", "+"));
const keptFolderOf = (name) => join(directory, ".kept", name.replace("/", "+"));
const readOr = (file, otherwise) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : otherwise);

/** What a package may be called, with a scope or without. Anything else is not a name, and is never passed on. */
const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

const isOurs = (name) => existsSync(folderOf(name)) || readOr(join(directory, ".names.json"), []).includes(name);
const optionsNow = () => readOr(join(directory, ".options.json"), {});
const noteAsPassed = (line) => appendFileSync(join(directory, ".passed.log"), `${line}\n`);

function packumentOf(name, address) {
  const folder = folderOf(name);
  if (!existsSync(folder)) return undefined;
  const versions = {};
  const time = {}; // when each version was published, as every registry says it
  for (const file of readdirSync(folder).filter((entry) => entry.endsWith(".json"))) {
    const manifest = JSON.parse(readFileSync(join(folder, file), "utf8"));
    const tarball = readFileSync(join(folder, `${manifest.version}.tgz`));
    time[manifest.version] = statSync(join(folder, `${manifest.version}.tgz`)).mtime.toISOString();
    versions[manifest.version] = {
      ...manifest,
      dist: {
        tarball: `${address}/${name}/-/${manifest.version}.tgz`,
        integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
        shasum: createHash("sha1").update(tarball).digest("hex"),
      },
    };
  }
  const newest = Object.keys(versions).sort((first, second) => first.localeCompare(second, undefined, { numeric: true })).at(-1);
  return newest ? { name, "dist-tags": { latest: newest }, versions, time } : undefined;
}

const isDry = (name, options) => (options.dry ?? []).some((entry) => (entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : entry === name));

/** What the upstream registry says about a name that is not ours, with every file's address turned into ours. */
async function passedOnPackumentOf(name, address) {
  const options = optionsNow();
  noteAsPassed(name);
  if (isDry(name, options)) return undefined;
  const kept = join(keptFolderOf(name), "packument.json");
  if (!existsSync(kept)) {
    const response = await fetch(`${upstream}/${name.replace("/", "%2f")}`, { headers: { accept: "application/json" } });
    if (!response.ok) return undefined;
    mkdirSync(keptFolderOf(name), { recursive: true });
    writeFileSync(kept, await response.text());
  }
  const packument = JSON.parse(readFileSync(kept, "utf8"));
  for (const version of Object.values(packument.versions ?? {})) {
    version.dist.tarball = `${address}/${name}/-/${version.dist.tarball.slice(version.dist.tarball.lastIndexOf("/") + 1)}`;
  }
  if (options.dropTimes) delete packument.time;
  return packument;
}

/** A file of a package that is not ours: fetched once from the upstream registry, and kept. */
async function passedOnFileOf(name, file) {
  const kept = join(keptFolderOf(name), file);
  if (!existsSync(kept)) {
    noteAsPassed(`${name} ${file}`);
    if (isDry(name, optionsNow())) return undefined;
    const response = await fetch(`${upstream}/${name}/-/${file}`);
    if (!response.ok) return undefined;
    mkdirSync(keptFolderOf(name), { recursive: true });
    writeFileSync(kept, Buffer.from(await response.arrayBuffer()));
  }
  return readFileSync(kept);
}

const server = createServer(async (request, response) => {
  const address = `http://127.0.0.1:${server.address().port}`;
  const answer = (status, type, body) => {
    response.writeHead(status, { "content-type": type });
    response.end(body);
  };
  try {
    const path = decodeURIComponent(new URL(request.url, address).pathname).slice(1);
    const tarball = /^(.+)\/-\/(.+\.tgz)$/.exec(path);
    const name = tarball ? tarball[1] : path;
    if (request.method === "GET" && NAME.test(name)) {
      if (isOurs(name)) {
        if (tarball) {
          const file = join(folderOf(name), tarball[2]);
          if (existsSync(file)) return answer(200, "application/octet-stream", readFileSync(file));
        } else {
          const packument = packumentOf(name, address);
          if (packument) return answer(200, "application/json", JSON.stringify(packument));
        }
      } else if (upstream) {
        if (tarball) {
          const bytes = await passedOnFileOf(name, tarball[2]);
          if (bytes) return answer(200, "application/octet-stream", bytes);
        } else {
          const packument = await passedOnPackumentOf(name, address);
          if (packument) return answer(200, "application/json", JSON.stringify(packument));
        }
      }
    }
    answer(404, "application/json", JSON.stringify({ error: "not found" }));
  } catch (error) {
    answer(502, "application/json", JSON.stringify({ error: String(error.message) }));
  }
});

server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));
