import { sum } from "@poly/numeric";

export const where: string = import.meta.url;

export async function count(words: readonly string[]): Promise<string> {
  return `${await sum(words.map((word) => word.length))} letters`;
}
