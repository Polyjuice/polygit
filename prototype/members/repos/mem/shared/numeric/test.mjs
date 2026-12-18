import assert from "node:assert/strict";
import { sum } from "./.dist/index.js";

assert.equal(await sum([1, 2, 3]), 6);
console.log("numeric: ok");
