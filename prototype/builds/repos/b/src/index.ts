import { later, seen as cSeen, shout, where as cWhere, type Shouted } from "@poly/c";
import { nanoid } from "nanoid";
import { polite } from "./polite.js";

export const where: string = import.meta.url;

/** What this package sees of its dependencies, for the prototype's checks. */
export const seen = {
  cWhere,
  pLimit: cSeen.pLimit,
  nanoid: import.meta.resolve("nanoid"),
};

/** The return type is declared by @poly/c. */
export function greet(name: string): Shouted {
  return shout(polite(`hello ${name}`));
}

export function answer(): Promise<number> {
  return later(() => 42);
}

export function token(): string {
  return nanoid(8);
}
