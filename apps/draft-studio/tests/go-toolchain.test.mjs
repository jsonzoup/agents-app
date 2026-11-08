import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { goToolchainSpec, installGoArchive } from "../lib/go-toolchain";

test("Windows uses official ZIP archives and exe names; Unix retains tarballs", () => {
  expect(goToolchainSpec("win32", "x64").archiveName).toBe("go1.26.1.windows-amd64.zip");
  expect(goToolchainSpec("win32", "arm64").executable).toBe("go.exe");
  expect(goToolchainSpec("linux", "x64").archiveName).toBe("go1.26.1.linux-amd64.tar.gz");
  expect(() => goToolchainSpec("win32", "ia32")).toThrow();
});

async function fixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "draft-go-test-"));
  try {
    const zip = new JSZip();
    zip.file("go/bin/go.exe", "fake compiler");
    const archive = path.join(root, "go.zip");
    await writeFile(archive, await zip.generateAsync({ type: "nodebuffer" }));
    await run({ root, zip, archive });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("Windows installation publishes a complete go directory", () => fixture(async ({ root, archive }) => {
  const executable = await installGoArchive(archive, root, "go.exe", new AbortController().signal);
  expect(await readFile(executable, "utf8")).toBe("fake compiler");
  expect((await readdir(root)).some(name => name.startsWith(".go-staging"))).toBe(false);
}));

test("cancelled installation preserves an existing toolchain", () => fixture(async ({ root, archive }) => {
  await mkdir(path.join(root, "go"));
  await writeFile(path.join(root, "go", "keep"), "existing");
  const controller = new AbortController(); controller.abort();
  await expect(installGoArchive(archive, root, "go.exe", controller.signal)).rejects.toThrow();
  expect(await readFile(path.join(root, "go", "keep"), "utf8")).toBe("existing");
}));

test("ZIP traversal is rejected before publishing a toolchain", () => fixture(async ({ root, zip, archive }) => {
  zip.file("go/../../escape", "unsafe");
  await writeFile(archive, await zip.generateAsync({ type: "nodebuffer" }));
  await expect(installGoArchive(archive, root, "go.exe", new AbortController().signal)).rejects.toThrow("无效路径");
  expect(await readdir(root)).toEqual(["go.zip"]);
}));
