import { instanceId, shout, where as cWhere } from "@poly/c";
import ms from "ms";
import msPackage from "ms/package.json" with { type: "json" };

export const where = import.meta.url;

// What this member sees of its dependencies, for the prototype's checks.
export const seen = {
  cInstanceId: instanceId,
  cWhere,
  msVersion: msPackage.version,
};

export function greet(name) {
  return `${shout(`hello ${name}`)} (${ms(7_200_000)})`;
}
