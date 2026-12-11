import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { parseRunSetting, runsFor } from "@/domain/search-run-switch";

const listed = "listed@example.com";
const hashed = `sha256:${createHash("sha256").update("hidden@example.com").digest("hex")}`;

describe("Run searches switch (round 13)", () => {
  it("reads missing, unreadable and unknown values as off", () => {
    expect(parseRunSetting(null).mode).toBe("off");
    expect(parseRunSetting(undefined).mode).toBe("off");
    expect(parseRunSetting("{oops").mode).toBe("off");
    expect(parseRunSetting('{"mode":"maybe"}').mode).toBe("off");
    expect(parseRunSetting("[]").mode).toBe("off");
  });

  it("reads the value written before round 13", () => {
    expect(parseRunSetting('{"running":true}').mode).toBe("on");
    expect(parseRunSetting('{"running":false}').mode).toBe("off");
  });

  it("keeps valid entries only, lowercased", () => {
    const s = parseRunSetting(JSON.stringify({ mode: "allowlist", allowlist: [" Listed@Example.com ", hashed, "nope", 3, "sha256:xyz"] }));
    expect(s).toMatchObject({ mode: "allowlist", allowlist: [listed, hashed] });
  });

  it("decides who runs, by mode and list", () => {
    const off = parseRunSetting(JSON.stringify({ mode: "off", allowlist: [listed] }));
    const list = parseRunSetting(JSON.stringify({ mode: "allowlist", allowlist: [listed, hashed] }));
    const on = parseRunSetting(JSON.stringify({ mode: "on", allowlist: [listed] }));
    const real = (email: string) => ({ email, status: "UNREVIEWED" });
    const test = (email: string) => ({ email, status: "TEST" });

    expect(runsFor(off, real(listed), "staging")).toBe(false);
    // Listed only: listed real account in test mode, also by hash; nobody else.
    expect(runsFor(list, real(listed), "staging")).toBe(true);
    expect(runsFor(list, real("Hidden@example.com"), "staging")).toBe(true);
    expect(runsFor(list, test("other@example.com"), "staging")).toBe(false);
    expect(runsFor(list, real("other@example.com"), "live")).toBe(false);
    // Spam, staff and revoked never run, listed or not.
    for (const status of ["SPAM", "STAFF", "REVOKED"]) expect(runsFor(list, { email: listed, status }, "staging")).toBe(false);
    // On: test mode runs Test accounts plus listed real ones; live runs real ones only.
    expect(runsFor(on, test("other@example.com"), "staging")).toBe(true);
    expect(runsFor(on, real("other@example.com"), "staging")).toBe(false);
    expect(runsFor(on, real(listed), "staging")).toBe(true);
    expect(runsFor(on, real("other@example.com"), "live")).toBe(true);
    expect(runsFor(on, test(listed), "live")).toBe(false);
  });
});
