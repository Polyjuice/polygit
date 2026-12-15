import { instanceId, shout, where as cWhere, type Shouted } from "@poly/c";
import { nanoid } from "nanoid";
import { polite } from "./polite.js";

export const where: string = import.meta.url;

/** What this member sees of its dependencies, for the prototype's checks. */
export const seen = {
  cInstanceId: instanceId,
  cWhere,
  nanoid: import.meta.resolve("nanoid"),
};

export function greet(name: string): Shouted {
  return shout(polite(`hello ${name}`));
}

export function token(): string {
  return nanoid(8);
}
