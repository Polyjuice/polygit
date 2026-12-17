import * as b from "@poly/b";
import { seen as eSeen, total, where as eWhere } from "@poly/e";
import { banner } from "@poly/e/banner";
import { nanoid } from "nanoid";
import pLimit from "p-limit";

const oneAtATime = pLimit(1);

/**
 * Reads a field of a type that @poly/c declares. This package does not depend on
 * @poly/c: the type reaches it through @poly/b.
 */
export function greetingText(): string {
  return b.greet("world").text;
}

export async function report() {
  const sum = await oneAtATime(async () => total([40, 2]));
  return {
    output: `${greetingText()} / ${await b.answer()} / ${sum} / ${banner} / ${nanoid(8).length + b.token().length}`,
    where: { a: import.meta.url, b: b.where, c: b.seen.cWhere, d: eSeen.dWhere, e: eWhere },
    resolved: {
      "a > nanoid": import.meta.resolve("nanoid"),
      "a > p-limit": import.meta.resolve("p-limit"),
      "b > nanoid": b.seen.nanoid,
      "c > p-limit": b.seen.pLimit,
      "e > yocto-queue": eSeen.yoctoQueue,
    },
  };
}
