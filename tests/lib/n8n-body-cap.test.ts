import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_N8N_BODY_BYTES, readCappedJson } from "@/lib/n8n/body";

/** Round 13: the n8n inbox and answers routes read 64 KB at most. No database call is reached. */
vi.mock("@/lib/app-settings", () => ({ isPaused: async () => false }));
const SECRET = "test-n8n-secret-with-enough-length-cap";
const routes = {
  claim: await import("@/app/api/n8n/inbox/claim/route"),
  complete: await import("@/app/api/n8n/inbox/complete/route"),
  review: await import("@/app/api/n8n/inbox/review/route"),
  draft: await import("@/app/api/n8n/inbox/draft/route"),
  match: await import("@/app/api/n8n/answers/match/route"),
};
const req = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("https://app.test/x", { method: "POST", headers: { authorization: `Bearer ${SECRET}`, ...headers }, body, duplex: "half" } as RequestInit);
const big = JSON.stringify({ text: "a".repeat(MAX_N8N_BODY_BYTES) });

describe("n8n body cap", () => {
  beforeAll(() => {
    vi.stubEnv("N8N_SHARED_SECRET", SECRET);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  it.each(Object.keys(routes) as (keyof typeof routes)[])("%s answers 413 above the cap, 400 below, 401 first", async (k) => {
    expect((await routes[k].POST(req(big))).status).toBe(413);
    expect((await routes[k].POST(req("not json"))).status).toBe(400);
    expect((await routes[k].POST(req(big, { authorization: "Bearer wrong" }))).status).toBe(401);
  });
  it("stops a stream with no length, and believes a declared one", async () => {
    let pulled = 0;
    const endless = new ReadableStream({
      pull(c) {
        pulled += 1;
        c.enqueue(new Uint8Array(16 * 1024));
      },
    });
    expect(await readCappedJson(req(endless))).toEqual({ tooLarge: true });
    expect(pulled).toBeLessThan(10);
    expect(await readCappedJson(req("{}", { "content-length": String(MAX_N8N_BODY_BYTES + 1) }))).toEqual({ tooLarge: true });
    expect(await readCappedJson(req('{"a":"é"}'))).toEqual({ tooLarge: false, value: { a: "é" } });
  });
});
