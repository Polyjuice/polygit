import pLimit from "p-limit";

/** One value per loaded copy of this module. Two copies in one process or page would differ. */
export const instanceId: string = Math.random().toString(36).slice(2);

export const where: string = import.meta.url;

/** What this member sees of its dependencies, for the prototype's checks. */
export const seen = { pLimit: import.meta.resolve("p-limit") };

export interface Shouted {
  readonly text: string;
  readonly loud: true;
}

export function shout(text: string): Shouted {
  return { text: `${text.toUpperCase()}!`, loud: true };
}

const oneAtATime = pLimit(1);

/** Goes through p-limit, so the whole chain of third-party packages has to load. */
export function later<T>(task: () => T): Promise<T> {
  return oneAtATime(async () => task());
}
