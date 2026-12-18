// A registry for the internal packages only: it stands in for the private registry.
// It serves what lies in a directory and knows no other name. A name it does not hold
// is answered with "not found", and never passed on to another registry.
//
//   node registry.mjs <directory>
//
// The directory holds, for every published version, <name>/<version>.tgz and
// <name>/<version>.json (the package's manifest), with "/" in a name written as "+".
// It prints the address it listens on.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const directory = process.argv[2];
const folderOf = (name) => join(directory, name.replace("/", "+"));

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

const server = createServer((request, response) => {
  const address = `http://127.0.0.1:${server.address().port}`;
  const path = decodeURIComponent(new URL(request.url, address).pathname).slice(1);
  const tarball = /^(.+)\/-\/(.+)\.tgz$/.exec(path);
  if (tarball) {
    const file = join(folderOf(tarball[1]), `${tarball[2]}.tgz`);
    if (existsSync(file)) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      return response.end(readFileSync(file));
    }
  } else {
    const packument = packumentOf(path, address);
    if (packument) {
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify(packument));
    }
  }
  response.writeHead(404, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: "not found" }));
});

server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));
