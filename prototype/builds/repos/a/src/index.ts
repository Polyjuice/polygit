import * as b from "@poly/b";
import { seen as eSeen, total, where as eWhere } from "@poly/e";
import { banner } from "@poly/e/banner";
import { nanoid } from "nanoid";

/**
 * Reads a field of a type that @poly/c declares. This package does not depend on
 * @poly/c: the type reaches it through @poly/b.
 */
export function greetingText(): string {
  return b.greet("world").text;
}

export async function report() {
  return {
    output: `${greetingText()} / ${await b.answer()} / ${total([40, 2])} / ${banner} / ${nanoid(8).length + b.token().length}`,
    where: { a: import.meta.url, b: b.where, c: b.seen.cWhere, d: eSeen.dWhere, e: eWhere },
    thirdParty: {
      "@poly/a>nanoid": import.meta.resolve("nanoid"),
      "@poly/b>nanoid": b.seen.nanoid,
      "@poly/c>p-limit": b.seen.pLimit,
    },
  };
}
