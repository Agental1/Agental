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
