import assert from "node:assert/strict";
import { greetingText } from "./.dist/index.js";

assert.match(greetingText(), /WORLD/);
console.log("a: ok");
