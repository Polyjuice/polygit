import assert from "node:assert/strict";
import { report } from "./.dist/index.js";

assert.equal(report(), "READ 1m 21");
console.log("reader: ok");
