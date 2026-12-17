// The part of this package's build that is not the compiler: a module made from an asset.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const text = readFileSync(new URL("../assets/banner.txt", import.meta.url), "utf8").trim();
const output = new URL("../.dist/", import.meta.url);
mkdirSync(output, { recursive: true });
writeFileSync(new URL("banner.js", output), `export const banner = ${JSON.stringify(text)};\n`);
writeFileSync(new URL("banner.d.ts", output), "export declare const banner: string;\n");
