import { command } from "cmd-ts";
import { findPolygitRoot } from "../core/paths.js";
import { readConfig } from "../core/config.js";
import { workOutOrder, type Read } from "../core/order.js";

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;
const some = (names: string[], most = 4): string => (names.length > most ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.join(", "));

function named(read: Read): string {
  const parts = [];
  if (read.byPath.length) parts.push(`by path: ${some(read.byPath)}`);
  if (read.byName.length) parts.push(`by name: ${some(read.byName)}`);
  return `${read.to} (${parts.join("; ")})`;
}

export const orderCommand = command({
  name: "order",
  description: "Show which member reads which, and the order the members build in",
  args: {},
  handler: async () => {
    const root = await findPolygitRoot();
    if (!root) {
      console.error("Error: Not in a polygit repository");
      process.exitCode = 1;
      return;
    }
    const config = await readConfig(root.polygitDir);
    if (!config) {
      console.error("Error: Could not read polygit config");
      process.exitCode = 1;
      return;
    }

    const order = await workOutOrder(root.root, config.members);
    const count = order.members.reduce((sum, entry) => sum + entry.packages.length, 0);
    console.log(`${plural(order.members.length, "member")}, ${plural(count, "package")}`);

    const readers = order.members.map((entry) => entry.member).filter((member) => order.reads.some((read) => read.from === member));
    console.log(`\nReads (${plural(readers.length, "member")} read${readers.length === 1 ? "s" : ""} another):`);
    for (const member of readers) {
      console.log(`  ${member}: ${order.reads.filter((read) => read.from === member).map(named).join(", ")}`);
    }

    const last = order.steps.at(-1)?.step ?? 0;
    console.log(`\nOrder (${plural(last, "step")}; the members of a step read nothing of each other):`);
    for (const step of order.steps) console.log(`  ${step.step}. ${step.circle ? "CIRCLE: " : ""}${step.members.join(" ")}`);

    const circles = order.steps.filter((step) => step.circle);
    if (circles.length) {
      console.log(`\nCircles (${circles.length}): members that read each other, so that none could be built first`);
      for (const circle of circles) {
        for (const read of order.reads.filter((entry) => circle.members.includes(entry.from) && circle.members.includes(entry.to))) {
          console.log(`  ${read.from} reads ${named(read)}`);
        }
      }
    }

    if (order.heldTwice.length) {
      console.log(`\nNames held by more than one member (${order.heldTwice.length}); a name belongs to one package:`);
      const byHolders = new Map<string, string[]>();
      for (const { name, members } of order.heldTwice) byHolders.set(members.join(" and "), [...(byHolders.get(members.join(" and ")) ?? []), name]);
      for (const [holders, names] of byHolders) console.log(`  ${holders}: ${some(names)}`);
    }

    if (order.problems.length) {
      console.log(`\nNot followed (${order.problems.length}):`);
      for (const problem of order.problems) console.log(`  ${problem}`);
    }

    const empty = order.members.filter((entry) => entry.packages.length === 0).map((entry) => entry.member);
    if (empty.length) console.log(`\nHolding no package (${empty.length}): ${empty.join(" ")}`);

    if (circles.length) process.exitCode = 1;
  },
});
