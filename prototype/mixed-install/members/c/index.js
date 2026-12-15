import chalk from "chalk";
import chalkPackage from "chalk/package.json" with { type: "json" };

// One value per loaded copy of this module. Two copies in one process would differ.
export const instanceId = Math.random().toString(36).slice(2);

export const where = import.meta.url;

// What this member sees of its dependencies, for the prototype's checks. Loading
// chalk also loads its own dependencies, so the whole chain has to resolve.
export const seen = {
  chalkVersion: chalkPackage.version,
  chalkLoads: typeof chalk.green === "function",
};

export function shout(text) {
  return `${text.toUpperCase()}!`;
}
