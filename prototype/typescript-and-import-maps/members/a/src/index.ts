import * as b from "@poly/b";
import * as c from "@poly/c";
import { nanoid } from "nanoid";

/** The return type is inferred, so the declaration file has to name a type from @poly/c. */
export function greeting() {
  return b.greet("world");
}

export async function report() {
  const answer = await c.later(() => 42);
  return {
    output: `${greeting().text} / ${answer} / ${nanoid(8).length + b.token().length}`,
    oneCopyOfC: c.instanceId === b.seen.cInstanceId,
    where: {
      a: import.meta.url,
      b: b.where,
      cSeenByA: c.where,
      cSeenByB: b.seen.cWhere,
    },
    thirdParty: {
      "@poly/a>nanoid": import.meta.resolve("nanoid"),
      "@poly/b>nanoid": b.seen.nanoid,
      "@poly/c>p-limit": c.seen.pLimit,
    },
  };
}
