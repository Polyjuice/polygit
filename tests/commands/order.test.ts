import { afterEach, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createPolyrepoFixture, createTestDir, type PolyrepoFixture } from "../helpers/fixtures.js";
import { polygit, polygitOk } from "../helpers/cli.js";

describe("polygit order", () => {
  let fixture: PolyrepoFixture | undefined;
  afterEach(async () => { await fixture?.cleanup(); });

  /** A workspace whose members hold the given files, with the members in the order of their names. */
  async function workspace(files: Record<string, Record<string, unknown>>): Promise<string> {
    const names = [...new Set(Object.keys(files).map((file) => file.split("/")[0]))].sort();
    fixture = await createPolyrepoFixture({ memberNames: names });
    for (const [file, content] of Object.entries(files)) {
      const path = join(fixture.root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
    }
    await polygitOk(["init", ...names], { cwd: fixture.root });
    return fixture.root;
  }

  it("orders a member after every member whose packages it names, for building as for running", async () => {
    const root = await workspace({
      "app/package.json": { name: "the-app", dependencies: { "the-lib": "^1.0.0", "left-pad": "^1.3.0" }, devDependencies: { "the-tool": "^2.0.0" } },
      "lib/package.json": { name: "the-lib", version: "1.0.0", dependencies: { "the-base": "*" } },
      "tool/package.json": { name: "the-tool", version: "2.0.0" },
      "base/package.json": { name: "the-base", version: "0.1.0" },
    });

    const result = await polygitOk(["order"], { cwd: root });

    expect(result.stdout).toContain("4 members, 4 packages");
    expect(result.stdout).toContain("Reads (2 members read another):");
    expect(result.stdout).toContain("./app: ./lib (by name: the-lib), ./tool (by name: the-tool)");
    expect(result.stdout).toContain("./lib: ./base (by name: the-base)");
    expect(result.stdout).toContain("Order (3 steps;");
    expect(result.stdout).toMatch(/1\. \.\/base \.\/tool\n\s+2\. \.\/lib\n\s+3\. \.\/app/);
    expect(result.stdout).not.toContain("Circles");
  });

  it("takes as packages the root and the folders a member lists, and follows a dependency by path into the member it leads to", async () => {
    const root = await workspace({
      "kit/package.json": { name: "kit-root", private: true, workspaces: ["d", "packs/*"] },
      "kit/d/package.json": { name: "@t/d", dependencies: { "@t/e": "^1.0.0" } },
      "kit/packs/e/package.json": { name: "@t/e" },
      "kit/examples/demo/package.json": { name: "@t/demo" },
      "app/package.json": { name: "the-app", dependencies: { "@t/e": "file:../kit/packs/e", "@t/demo": "^1.0.0" } },
    });

    const result = await polygitOk(["order"], { cwd: root });

    // The folder examples/demo is not listed, so its name is nobody's: a third-party package.
    expect(result.stdout).toContain("2 members, 4 packages");
    expect(result.stdout).toContain("Reads (1 member reads another):");
    expect(result.stdout).toContain("./app: ./kit (by path: @t/e)");
    expect(result.stdout).toMatch(/1\. \.\/kit\n\s+2\. \.\/app/);
  });

  it("reads the list of a member that uses pnpm from pnpm-workspace.yaml, patterns among it", async () => {
    const root = await workspace({
      "mem/package.json": { name: "mem-root", private: true, workspaces: ["not-read-for-pnpm"] },
      "mem/pnpm-workspace.yaml": 'packages:\n  - "core"   # the entry\n  - \'shared/*\'\n  - "!shared/parked"\n\nminimumReleaseAge: 10080\n' as unknown as Record<string, unknown>,
      "mem/core/package.json": { name: "@p/mem", dependencies: { "@p/numeric": "workspace:*", "the-base": "^0.1.0" } },
      "mem/shared/numeric/package.json": { name: "@p/numeric" },
      "mem/shared/parked/package.json": { name: "@p/parked", dependencies: { "the-app": "*" } },
      "mem/not-read-for-pnpm/package.json": { name: "@p/stray" },
      "app/package.json": { name: "the-app", dependencies: { "@p/mem": "^1.0.0", "renamed": "npm:@p/numeric@^1.0.0" } },
      "base/package.json": { name: "the-base" },
    });

    const result = await polygitOk(["order"], { cwd: root });

    expect(result.stdout).toContain("3 members, 5 packages");
    expect(result.stdout).toContain("./app: ./mem (by name: @p/mem, @p/numeric)");
    expect(result.stdout).toContain("./mem: ./base (by name: the-base)");
    expect(result.stdout).toMatch(/1\. \.\/base\n\s+2\. \.\/mem\n\s+3\. \.\/app/);
  });

  it("names a circle between members, places what reads it after it, and fails", async () => {
    const root = await workspace({
      "a/package.json": { name: "pkg-a", dependencies: { "pkg-b": "^1.0.0" } },
      "b/package.json": { name: "pkg-b", devDependencies: { "pkg-a": "link:../a" } },
      "c/package.json": { name: "pkg-c", dependencies: { "pkg-a": "^1.0.0" } },
      "d/package.json": { name: "pkg-d" },
    });

    const result = await polygit(["order"], { cwd: root });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/1\. \.\/d\n\s+1\. CIRCLE: \.\/a \.\/b\n\s+2\. \.\/c/);
    expect(result.stdout).toContain("Circles (1):");
    expect(result.stdout).toContain("./a reads ./b (by name: pkg-b)");
    expect(result.stdout).toContain("./b reads ./a (by path: pkg-a)");
  });

  it("says what it could not follow: a name that two members hold, a path that leads to no member, and a member with no package", async () => {
    const root = await workspace({
      "one/package.json": { name: "same-name" },
      "two/package.json": { name: "same-name" },
      "user/package.json": { name: "the-user", dependencies: { "same-name": "^1.0.0", "far-away": "file:../not-a-member/far" } },
      "plain/notes.txt": "no manifest here\n" as unknown as Record<string, unknown>,
    });

    const result = await polygitOk(["order"], { cwd: root });

    expect(result.stdout).toContain("Names held by more than one member (1); a name belongs to one package:");
    expect(result.stdout).toContain("./one and ./two: same-name");
    expect(result.stdout).toContain("Not followed (2):");
    expect(result.stdout).toContain("./user: the-user names same-name, which ./one and ./two both hold");
    expect(result.stdout).toContain("./user: the-user names far-away by the path ../not-a-member/far, which leads to no member (not-a-member/far)");
    expect(result.stdout).toContain("Holding no package (1): ./plain");
    expect(result.stdout).toContain("Reads (0 members read another):");
  });

  it("changes nothing in the workspace", async () => {
    const root = await workspace({ "app/package.json": { name: "the-app" } });
    const before = (await polygitOk(["status"], { cwd: root })).stdout;

    await polygitOk(["order"], { cwd: root });

    expect((await polygitOk(["status"], { cwd: root })).stdout).toBe(before);
  });

  it("fails when not in a polygit repository", async () => {
    const ctx = await createTestDir();
    try {
      const result = await polygit(["order"], { cwd: ctx.tempDir });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Not in a polygit repository");
    } finally {
      await ctx.cleanup();
    }
  });
});
