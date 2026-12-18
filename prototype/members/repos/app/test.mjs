import assert from "node:assert/strict";
import { report } from "./.dist/index.js";

assert.match((await report()).output, /letters 42/);
console.log("app: ok");
