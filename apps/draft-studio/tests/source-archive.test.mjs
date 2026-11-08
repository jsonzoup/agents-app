import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { create } from "tar";
import { extractSourceArchive } from "../lib/source-archive";

async function withFixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "draft-source-archive-"));
  try {
    const source = path.join(root, "source");
    const destination = path.join(root, "output");
    const prefix = "WeKnora-0.8.3";
    const sample = "website-docs/sample-data/03-员工手册-报销与休假.md";
    await mkdir(path.join(source, prefix, path.dirname(sample)), { recursive: true });
    await mkdir(destination);
    await writeFile(path.join(source, prefix, "go.mod"), "module example.com/weknora\n");
    await writeFile(path.join(source, prefix, sample), "报销与休假说明\n");
    const archive = path.join(root, "source.tar.gz");
    await create({ cwd: source, file: archive, gzip: true, portable: true }, [prefix]);
    await run({ root, archive, destination, sample });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("source extraction preserves Chinese paths and removes the archive prefix", () =>
  withFixture(async ({ archive, destination, sample }) => {
    await extractSourceArchive(archive, destination, new AbortController().signal);
    expect(await readFile(path.join(destination, sample), "utf8")).toBe("报销与休假说明\n");
    expect(await readFile(path.join(destination, "go.mod"), "utf8")).toContain("module example.com/weknora");
  }));

test("corrupt source archives fail instead of installing partial source", () =>
  withFixture(async ({ archive, destination }) => {
    await writeFile(archive, "invalid archive");
    await expect(extractSourceArchive(archive, destination, new AbortController().signal)).rejects.toThrow();
    expect(await readdir(destination)).toEqual([]);
  }));

test("cancelled extraction does not write source files", () =>
  withFixture(async ({ archive, destination }) => {
    const controller = new AbortController();
    controller.abort();
    await expect(extractSourceArchive(archive, destination, controller.signal)).rejects.toThrow();
    expect(await readdir(destination)).toEqual([]);
  }));
