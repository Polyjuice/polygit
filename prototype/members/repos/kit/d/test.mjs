import assert from "node:assert/strict";
import { sum } from "./.dist/index.js";

assert.equal(sum([1, 2, 3]), 6);
console.log("d: ok");
