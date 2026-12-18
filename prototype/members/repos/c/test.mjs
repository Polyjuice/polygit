// The test of this member: what it promises about its own package. It promises that a
// shout is loud and in capitals. How a shout ends is not promised here.
import assert from "node:assert/strict";
import { shout } from "./.dist/index.js";

assert.equal(shout("hi").loud, true);
assert.match(shout("hi").text, /^HI/);
console.log("c: ok");
