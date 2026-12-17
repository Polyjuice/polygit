import { sum, where as dWhere } from "@poly/d";
import Queue from "yocto-queue";

export const where: string = import.meta.url;

/** What this package sees of its dependencies, for the prototype's checks. */
export const seen = { dWhere, yoctoQueue: import.meta.resolve("yocto-queue") };

export function total(values: readonly number[]): number {
  const queue = new Queue<number>();
  for (const value of values) queue.enqueue(value);
  return sum([...queue]);
}
