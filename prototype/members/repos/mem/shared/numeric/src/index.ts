import pLimit from "p-limit";

export const where: string = import.meta.url;

/** What this package sees of its dependencies, for the prototype's checks. */
export const seen = { pLimit: import.meta.resolve("p-limit") };

const oneAtATime = pLimit(1);

/** Goes through p-limit, so the whole chain of third-party packages has to load. */
export function sum(values: readonly number[]): Promise<number> {
  return oneAtATime(async () => {
    let total = 0;
    for (const value of values) total += value;
    return total;
  });
}
