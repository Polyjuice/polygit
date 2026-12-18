import assert from "node:assert/strict";
import { total } from "./.dist/index.js";

assert.equal(total([40, 2]), 42);
console.log("e: ok");
