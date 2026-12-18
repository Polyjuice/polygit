import assert from "node:assert/strict";
import { lasting, shout } from "./.dist/index.js";

assert.equal(`${shout("words")} ${lasting(120000)}`, "WORDS 2m");
console.log("words: ok");
