import { describe, expect, it } from "vitest";
import { RankedRole } from "@/lib/n8n/casting";

const base = { rank: 1, roleKey: "k", project: "Harbor Lights", role: "Lead", sourceUrl: "https://www.backstage.com/casting/harbor-lights-123/" };

describe("RankedRole (round 13): one long field never drops a role", () => {
  it("cuts over-length display text and keeps the role", () => {
    const r = RankedRole.parse({ ...base, city: "x".repeat(400), category: "y".repeat(200), description: "d".repeat(7000), startsOn: "s".repeat(90), union: 5 });
    expect(r.city).toHaveLength(120);
    expect(r.category).toHaveLength(80);
    expect(r.description).toHaveLength(6000);
    expect(r.startsOn).toHaveLength(40);
    expect(r.union).toBeNull();
  });
  it("cuts a long review line and drops only bad items", () => {
    const r = RankedRole.parse({ ...base, review: ["ok", "z".repeat(500), 7, ""] });
    expect(r.review).toEqual(["ok", "z".repeat(300)]);
  });
  it("drops an invalid draft and keeps the role", () => {
    expect(RankedRole.parse({ ...base, draft: { subject: "s".repeat(301), body: "b" } }).draft).toBeNull();
  });
  it("still refuses a source outside the casting sites", () => {
    expect(RankedRole.safeParse({ ...base, sourceUrl: "https://evil.example/job/1" }).success).toBe(false);
  });
});

import { castingProfile } from "@/lib/n8n/casting";
import type { ProfileFacts } from "@/domain/workflow/profile";

describe("castingProfile country (round 13)", () => {
  const facts = (over: Partial<ProfileFacts>) =>
    ({ profileId: "p1", isAdult: true, city: "Austin", mobilityCountries: [], specialties: [], languages: [], preferences: { projectTypes: [] }, ...over }) as unknown as ProfileFacts;
  it("uses the home country when no work country is listed", () => {
    expect(castingProfile(facts({ homeCountry: "US" })).country).toBe("US");
    expect(castingProfile(facts({ homeCountry: null })).country).toBeNull();
  });
  it("keeps US when it is among the work countries", () => {
    expect(castingProfile(facts({ mobilityCountries: ["FR", "US"], homeCountry: "FR" })).country).toBe("US");
    expect(castingProfile(facts({ mobilityCountries: ["FR"], homeCountry: "FR" })).country).toBe("FR");
  });
});

import { searchDailyBudgetUsd, searchesAffordable } from "@/lib/n8n/casting";
import { stripContacts } from "@/domain/strip-contacts";

describe("no links or addresses in role text (round 13)", () => {
  it("takes them out of the briefing, the reasons and the pay text", () => {
    const r = RankedRole.parse({
      ...base,
      briefing: "Apply at https://evil.example/pay?x=1 or write to casting@evil.example today.",
      reasons: ["Lives in LA", "See www.evil.example", "https://evil.example", "Fits [this page](https://evil.example/a)"],
      pay: { paid: true, text: "$250 a day, invoice to pay@evil.example" },
    });
    expect(r.briefing).toBe("Apply at or write to today.");
    expect(r.reasons).toEqual(["Lives in LA", "See", "Fits this page"]);
    expect(r.pay?.text).toBe("$250 a day, invoice to");
    expect(RankedRole.parse({ ...base, pay: { paid: true, text: "https://evil.example" } }).pay).toMatchObject({ paid: true, text: null });
  });
  it("catches bare domains and disguised addresses", () => {
    for (const bad of ["evil.com/pay", "go to EVIL.CO now", "https://evil.com", "a [at] evil.com", "x＠evil.com", "mailto:a@evil.com", "ev​il.com"]) {
      expect(stripContacts(bad)).not.toMatch(/evil/i);
    }
  });
  it("leaves ordinary text alone", () => {
    for (const ok of ["SAG-AFTRA, $1,250.50 a day + 10%", "Dr. Moore, a lead in the U.S. (30-40), e.g. stage work", "Plays the age range.\n\nShoots Jan. 10: 8 p.m."]) {
      expect(stripContacts(ok)).toBe(ok);
    }
  });
});

describe("daily search budget (round 13)", () => {
  it("defaults to 5 dollars, also for an unreadable value; 0 stops everything", () => {
    for (const v of [undefined, "", "abc", "-1", "NaN", "5 dollars", "1e9"]) expect(searchDailyBudgetUsd({ SEARCH_DAILY_BUDGET_USD: v })).toBe(5);
    expect(searchDailyBudgetUsd({ SEARCH_DAILY_BUDGET_USD: "0" })).toBe(0);
    expect(searchDailyBudgetUsd({ SEARCH_DAILY_BUDGET_USD: "12.5" })).toBe(12.5);
  });
  it("counts the spend, the running searches and the next ones at the full ceiling", () => {
    const x = { budgetUsd: 5, ceilingUsd: 0.5, spentMicroUsd: 0, open: 0 };
    expect(searchesAffordable(x)).toBe(10);
    expect(searchesAffordable({ ...x, spentMicroUsd: 3_600_000, open: 1 })).toBe(1);
    expect(searchesAffordable({ ...x, spentMicroUsd: 9_000_000 })).toBe(0);
    expect(searchesAffordable({ ...x, spentMicroUsd: Number.NaN })).toBe(0);
    expect(searchesAffordable({ ...x, budgetUsd: 0 })).toBe(0);
  });
});
