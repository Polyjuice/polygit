// The build of this member: it copies its source into the folder that is packed.
import { cpSync, rmSync } from "node:fs";

rmSync(".dist", { recursive: true, force: true });
cpSync("src", ".dist", { recursive: true });
