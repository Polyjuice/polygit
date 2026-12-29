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

  it("merges a member that has commits of its own with what its origin has", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app", "lib"] });
    await polygitOk(["init"], { cwd: fixture.root });
    const theirs = await pushElsewhere("app", { "later.txt": "from elsewhere\n" });
    const own = await addAndCommit(fixture.members.app, { "mine.txt": "local work\n" }, "Local work");
    const newerLib = await pushElsewhere("lib", { "later.txt": "from elsewhere\n" });

    const result = await polygitOk(["pull"], { cwd: fixture.root });

    const parents = (await gitOk(["rev-list", "--parents", "-n", "1", "HEAD"], fixture.members.app)).split(" ").slice(1);
    expect(parents).toEqual([own, theirs]);
    expect(await readFile(join(fixture.members.app, "later.txt"), "utf8")).toBe("from elsewhere\n");
    expect(await readFile(join(fixture.members.app, "mine.txt"), "utf8")).toBe("local work\n");
    expect(await gitOk(["status", "--porcelain"], fixture.members.app)).toBe("");
    expect(await getHead(fixture.members.lib)).toBe(newerLib);
    expect(result.stdout).toMatch(/Pulled \(2\):\n\s+\.\/app: main \w{7}\.\.\w{7} \(1 commit from origin\/main, merged with 1 commit of its own\)/);
    // The merge is made in the member and stays there: nothing is pushed.
    expect(await gitOk(["rev-parse", "main"], fixture.origins.app)).toBe(theirs);
  });

  it("does not start a merge that would conflict: the member is left exactly as it was, and the others are still pulled", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app", "lib"] });
    await polygitOk(["init"], { cwd: fixture.root });
    await pushElsewhere("app", { "README.md": "# app, changed elsewhere\n" });
    const own = await addAndCommit(fixture.members.app, { "README.md": "# app, changed here\n" }, "Local work");
    await writeFile(join(fixture.members.app, "notes.txt"), "not committed\n");
    const newerLib = await pushElsewhere("lib", { "later.txt": "from elsewhere\n" });

    const result = await polygit(["pull"], { cwd: fixture.root });

    expect(result.exitCode).toBe(1);
    expect(await getHead(fixture.members.app)).toBe(own);
    expect(await readFile(join(fixture.members.app, "README.md"), "utf8")).toBe("# app, changed here\n");
    expect(await gitOk(["status", "--porcelain"], fixture.members.app)).toBe("?? notes.txt");
    expect(await getHead(fixture.members.lib)).toBe(newerLib);
    expect(result.stdout).toMatch(/NOT pulled \(1\):\n\s+\.\/app: main has 1 commit of its own, which conflict with 1 commit from origin\/main in README\.md: merge it by hand/);
  });

  it("does not merge over uncommitted changes that are in the way, and keeps them", async () => {
    fixture = await createPolyrepoFixture({ memberNames: ["app"] });
    await polygitOk(["init"], { cwd: fixture.root });
    await pushElsewhere("app", { "src/index.ts": "export const name = \"changed elsewhere\";\n" });
    const own = await addAndCommit(fixture.members.app, { "mine.txt": "local work\n" }, "Local work");
    await writeFile(join(fixture.members.app, "src/index.ts"), "export const name = \"not committed\";\n");

    const result = await polygit(["pull"], { cwd: fixture.root });

    expect(result.exitCode).toBe(1);
    expect(await getHead(fixture.members.app)).toBe(own);
    expect(await readFile(join(fixture.members.app, "src/index.ts"), "utf8")).toBe("export const name = \"not committed\";\n");
    expect((await gitOk(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], fixture.members.app).catch(() => "none"))).toBe("none");
    expect(result.stdout).toMatch(/\.\/app: changes in its working folder are in the way of 1 commit from origin\/main/);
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
