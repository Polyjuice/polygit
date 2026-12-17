import { sum, where as dWhere } from "@poly/d";

export const where: string = import.meta.url;

/** What this package sees of its dependencies, for the prototype's checks. */
export const seen = { dWhere };

export function total(values: readonly number[]): number {
  return sum(values);
}
