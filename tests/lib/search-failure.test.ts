import { describe, expect, it } from "vitest";
import { searchFailureReason } from "@/domain/search-failure";

describe("search failures in plain words (round 13)", () => {
  it("maps the app's own marks and the workflow's statuses", () => {
    expect(searchFailureReason("failed", "stopped at the cost ceiling")).toBe("costCeiling");
    expect(searchFailureReason("failed", "timed out")).toBe("timedOut");
    expect(searchFailureReason("failed", "workflow timed out")).toBe("timedOut");
    expect(searchFailureReason("failed", "provider_error")).toBe("providerError");
    expect(searchFailureReason("failed", "openai 429")).toBe("providerError");
    expect(searchFailureReason("failed", "no_sources")).toBe("noResults");
    expect(searchFailureReason("canceled", "ineligible at claim")).toBe("ineligible");
    expect(searchFailureReason("canceled", "ineligible for the pilot")).toBe("ineligible");
    expect(searchFailureReason("failed", "no profile")).toBe("noProfile");
    expect(searchFailureReason("canceled", null)).toBe("canceled");
    expect(searchFailureReason("failed", "something odd")).toBe("unknown");
    expect(searchFailureReason("failed", null)).toBe("unknown");
  });
});
