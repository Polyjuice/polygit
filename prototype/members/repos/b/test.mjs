import assert from "node:assert/strict";
import { answer, greet } from "./.dist/index.js";

assert.match(greet("world").text, /^HELLO WORLD, PLEASE/);
assert.equal(await answer(), 42);
console.log("b: ok");
