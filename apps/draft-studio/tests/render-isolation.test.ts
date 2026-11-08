import { test, expect } from "bun:test";
import path from "node:path";
import { containerRenderInvocation } from "../server/render-isolation";
test("container render exposes only the work mount and never pulls or forwards credentials", () => {
  const work = path.resolve("render-job"), image = `example/manim@sha256:${"a".repeat(64)}`;
  const invocation = containerRenderInvocation(work, [path.join(work, "scene.py"), "Scene", "--video_dir", work], image);
  expect(invocation.command).toBe("docker");
  for (const flag of ["--init", "--network=none", "--read-only", "--cap-drop=ALL", "--pull=never", "--security-opt=no-new-privileges", "--env=PYTHONDONTWRITEBYTECODE=1"]) expect(invocation.args).toContain(flag);
  expect(invocation.args).toContain("/work/scene.py");
  expect(invocation.args.filter(value => value.startsWith("type=bind"))).toHaveLength(1);
  expect(invocation.args.join(" ")).not.toContain("API_KEY");
  expect(() => containerRenderInvocation(work, [path.resolve("private/file")], image)).toThrow("工作目录之外");
  expect(() => containerRenderInvocation(work, [], "image:latest")).toThrow("固定摘要");
});
