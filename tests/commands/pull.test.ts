import { afterEach, describe, expect, it } from "vitest";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createPolyrepoFixture, type PolyrepoFixture } from "../helpers/fixtures.js";
import { createLocalFixture } from "../helpers/local-fixture.js";
import { polygit, polygitOk } from "../helpers/cli.js";
import { addAndCommit, getCurrentBranch, getHead, gitOk } from "../helpers/git.js";

describe("polygit pull (local bare origins only)", () => {
  let fixture: PolyrepoFixture | undefined;
  afterEach(async () => { await fixture?.cleanup(); });

  /** Someone else pushes a commit to a member's origin, from a clone of their own. */
  async function pushElsewhere(name: string, files: Record<string, string>): Promise<string> {
    const other = join(fixture!.root, ".elsewhere", `${name}-${Date.now()}`);
    await gitOk(["clone", fixture!.origins[name], other], fixture!.root);
    const commit = await addAndCommit(other, files, `Work on ${name} from elsewhere`);
    await gitOk(["push", "origin", "main"], other);
    return commit;
  }

  it("moves a member forward to what its origin has, and leaves an up-to-date member alone", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app", "lib"] });
    await polygitOk(["init"], { cwd: fixture.root });
    const libBefore = await getHead(fixture.members.lib);
    const newer = await pushElsewhere("app", { "later.txt": "from elsewhere\n" });

    const result = await polygitOk(["pull"], { cwd: fixture.root });

    expect(await getHead(fixture.members.app)).toBe(newer);
    expect(await getCurrentBranch(fixture.members.app)).toBe("main");
    expect(await readFile(join(fixture.members.app, "later.txt"), "utf8")).toBe("from elsewhere\n");
    expect(await getHead(fixture.members.lib)).toBe(libBefore);
    expect(result.stdout).toMatch(/Pulled \(1\):\n\s+\.\/app: main \w{7}\.\.\w{7} \(1 commit from origin\/main\)/);
    expect(result.stdout).toMatch(/Already up to date \(1\):\n\s+\.\/lib: main/);
    expect(result.stdout).toContain("1 pulled, 1 already up to date, 0 with nothing to pull from, 0 not pulled");
  });

  it("does not merge: a member with commits of its own is left as it is, and the others are still pulled", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app", "lib"] });
    await polygitOk(["init"], { cwd: fixture.root });
    await pushElsewhere("app", { "later.txt": "from elsewhere\n" });
    const own = await addAndCommit(fixture.members.app, { "mine.txt": "local work\n" }, "Local work");
    const newerLib = await pushElsewhere("lib", { "later.txt": "from elsewhere\n" });

    const result = await polygit(["pull"], { cwd: fixture.root });

    expect(result.exitCode).toBe(1);
    expect(await getHead(fixture.members.app)).toBe(own);
    expect(await getHead(fixture.members.lib)).toBe(newerLib);
    expect(result.stdout).toMatch(/NOT pulled \(1\):\n\s+\.\/app: main has 1 commit of its own and is 1 behind origin\/main: it needs a merge/);
  });

  it("keeps uncommitted changes: beside the incoming commits they stay, and in their way they stop the pull", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app", "lib"] });
    await polygitOk(["init"], { cwd: fixture.root });
    const appBefore = await getHead(fixture.members.app);
    await pushElsewhere("app", { "README.md": "# app, changed elsewhere\n" });
    const newerLib = await pushElsewhere("lib", { "later.txt": "from elsewhere\n" });
    await writeFile(join(fixture.members.app, "README.md"), "# app, changed here\n");
    await writeFile(join(fixture.members.lib, "README.md"), "# lib, changed here\n");

    const result = await polygit(["pull"], { cwd: fixture.root });

    expect(result.exitCode).toBe(1);
    expect(await getHead(fixture.members.app)).toBe(appBefore);
    expect(await readFile(join(fixture.members.app, "README.md"), "utf8")).toBe("# app, changed here\n");
    expect(result.stdout).toMatch(/\.\/app: changes in its working folder are in the way of 1 commit from origin\/main/);
    expect(await getHead(fixture.members.lib)).toBe(newerLib);
    expect(await readFile(join(fixture.members.lib, "README.md"), "utf8")).toBe("# lib, changed here\n");
  });

  it("says which members have nothing to pull from, and does not fail for them", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["detached", "local", "alone"] });
    await polygitOk(["init"], { cwd: fixture.root });
    await gitOk(["checkout", "--detach"], fixture.members.detached);
    await gitOk(["checkout", "-b", "experiment"], fixture.members.local);
    await gitOk(["remote", "remove", "origin"], fixture.members.alone);
    const before = await Promise.all(Object.values(fixture.members).map(getHead));

    const result = await polygitOk(["pull"], { cwd: fixture.root });

    expect(await Promise.all(Object.values(fixture.members).map(getHead))).toEqual(before);
    expect(result.stdout).toContain("./detached: it is not on a branch");
    expect(result.stdout).toContain("./local: its branch experiment follows no branch of a remote");
    expect(result.stdout).toContain("./alone: it has no origin");
    expect(result.stdout).toContain("0 pulled, 0 already up to date, 3 with nothing to pull from, 0 not pulled");
  });

  it("reports a member whose origin cannot be reached, and pulls the others", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app", "lib"] });
    await polygitOk(["init"], { cwd: fixture.root });
    const newerLib = await pushElsewhere("lib", { "later.txt": "from elsewhere\n" });
    await rm(fixture.origins.app, { recursive: true, force: true });

    const result = await polygit(["pull"], { cwd: fixture.root });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/NOT pulled \(1\):\n\s+\.\/app: could not fetch from origin: /);
    expect(await getHead(fixture.members.lib)).toBe(newerLib);
  });

  it("says that a branch is ahead of its origin, and counts it as up to date", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app"] });
    await polygitOk(["init"], { cwd: fixture.root });
    const own = await addAndCommit(fixture.members.app, { "mine.txt": "local work\n" }, "Local work");

    const result = await polygitOk(["pull"], { cwd: fixture.root });

    expect(await getHead(fixture.members.app)).toBe(own);
    expect(result.stdout).toContain("./app: main (1 commit of its own, not pushed)");
  });

  it("refuses in a workspace whose meta-repository has a remote, and moves no member", async () => {
    const local = await createLocalFixture(["app"]);
    fixture = local;
    const before = await getHead(local.members.app);
    await pushElsewhere("app", { "later.txt": "from elsewhere\n" });

    const result = await polygit(["pull"], { cwd: local.root });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("pulling from a meta-repository is not built yet");
    expect(await getHead(local.members.app)).toBe(before);
  });
});
