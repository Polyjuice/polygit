import assert from "node:assert/strict";
import { tally } from "./.dist/index.js";

assert.equal(tally(), "2m 3600000");
console.log("tally: ok");
