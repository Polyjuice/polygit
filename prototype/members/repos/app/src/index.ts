import { remember, seen as memSeen, token, where as memWhere } from "@poly/mem";
import { nanoid } from "nanoid";

export async function report() {
  return {
    output: `${await remember("hello world")} / ${token().length + nanoid(4).length}`,
    where: { app: import.meta.url, mem: memWhere, numeric: memSeen.numeric, text: memSeen.text, c: memSeen.c },
    resolved: {
      "app > nanoid": import.meta.resolve("nanoid"),
      "mem > nanoid": memSeen.nanoid,
      "numeric > p-limit": memSeen.numericPLimit,
      "c > p-limit": memSeen.cPLimit,
    },
  };
}
