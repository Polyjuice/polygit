import * as b from "@poly/b";
import * as c from "@poly/c";
import ms from "ms";
import msPackage from "ms/package.json" with { type: "json" };

export function report() {
  return {
    output: `${b.greet("world")} / ${ms("1h")}`,
    oneCopyOfC: c.instanceId === b.seen.cInstanceId,
    where: {
      a: import.meta.url,
      b: b.where,
      cSeenByA: c.where,
      cSeenByB: b.seen.cWhere,
    },
    thirdParty: {
      "@poly/a>ms": msPackage.version,
      "@poly/b>ms": b.seen.msVersion,
      "@poly/c>chalk": c.seen.chalkVersion,
    },
    chalkLoads: c.seen.chalkLoads,
  };
}
