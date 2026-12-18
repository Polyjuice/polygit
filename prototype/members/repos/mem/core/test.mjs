// This test holds another member to the letter: it expects exactly what @poly/c shouts.
import assert from "node:assert/strict";
import { remember } from "./.dist/index.js";

assert.equal(await remember("hello world"), "HELLO WORLD! 10 letters 42");
console.log("mem: ok");
