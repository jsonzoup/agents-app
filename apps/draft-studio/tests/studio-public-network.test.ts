import { test, expect } from "bun:test";
import { PublicHttpError, retryPublicGet } from "../lib/studio/public-network";

test("public GET transient retry is bounded and honors server delays", async () => {
  const waits: number[] = []; let calls = 0;
  const result = await retryPublicGet(async () => { calls++; if (calls < 3) throw new PublicHttpError(503, "2"); return "full original"; }, undefined, async ms => { waits.push(ms); });
  expect(result).toBe("full original"); expect(calls).toBe(3); expect(waits).toEqual([2000, 2000]);
  calls = 0;
  await expect(retryPublicGet(async () => { calls++; throw Object.assign(new Error("socket"), { code: "ECONNRESET" }); }, undefined, async () => {})).rejects.toThrow("socket");
  expect(calls).toBe(3);
});

test("access denials, private URLs, parse failures and long Retry-After never retry", async () => {
  for (const error of [new PublicHttpError(401), new PublicHttpError(403), new PublicHttpError(404), new PublicHttpError(429, "120"), Object.assign(new Error("private URL"), { code: "PRIVATE_URL" }), new Error("parse")]) {
    let calls = 0;
    await expect(retryPublicGet(async () => { calls++; throw error; }, undefined, async () => { throw new Error("unexpected wait"); })).rejects.toThrow(error.message);
    expect(calls).toBe(1);
  }
});

test("cancel during backoff never makes another public request", async () => {
  const controller = new AbortController(); let calls = 0;
  await expect(retryPublicGet(async () => { calls++; throw new PublicHttpError(429); }, controller.signal, async () => { controller.abort(); })).rejects.toThrow();
  expect(calls).toBe(1);
});

test("Node fetch retries nested transient causes but not TLS or unknown failures", async () => {
  for (const code of ["ECONNRESET", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]) {
    let calls = 0;
    expect(await retryPublicGet(async () => {
      if (++calls === 1) throw new TypeError("fetch failed", { cause: Object.assign(new Error("transport"), { code }) });
      return "downloaded";
    }, undefined, async () => {})).toBe("downloaded");
    expect(calls).toBe(2);
  }
  for (const cause of [undefined, Object.assign(new Error("certificate"), { code: "CERT_HAS_EXPIRED" })]) {
    let calls = 0;
    await expect(retryPublicGet(async () => { calls++; throw new TypeError("fetch failed", { cause }); }, undefined, async () => {})).rejects.toThrow("fetch failed");
    expect(calls).toBe(1);
  }
});
