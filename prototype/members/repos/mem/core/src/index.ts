import { seen as cSeen, shout, where as cWhere } from "@poly/c";
import { seen as numericSeen, sum, where as numericWhere } from "@poly/numeric";
import { count, where as textWhere } from "@poly/text";
import { nanoid } from "nanoid";

export const where: string = import.meta.url;

/** What this package sees of its dependencies, for the prototype's checks. */
export const seen = {
  c: cWhere,
  numeric: numericWhere,
  text: textWhere,
  nanoid: import.meta.resolve("nanoid"),
  numericPLimit: numericSeen.pLimit,
  cPLimit: cSeen.pLimit,
};

export async function remember(text: string): Promise<string> {
  return `${shout(text).text} ${await count(text.split(" "))} ${await sum([40, 2])}`;
}

export const token = (): string => nanoid(6);
