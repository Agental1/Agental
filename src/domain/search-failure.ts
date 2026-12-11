/**
 * Round 13: why a search failed or was canceled, in plain words. The stored
 * `error` is internal (the workflow's status or the app's own mark) and is
 * never shown to a performer: it maps to one of these reasons, whose text
 * lives in the message files (`searchFailure.<reason>`). Admins see both.
 */
export const SEARCH_FAILURE_REASONS = [
  "costCeiling",
  "timedOut",
  "providerError",
  "noResults",
  "ineligible",
  "noProfile",
  "canceled",
  "unknown",
] as const;
export type SearchFailureReason = (typeof SEARCH_FAILURE_REASONS)[number];

export function searchFailureReason(status: string, error: string | null | undefined): SearchFailureReason {
  const e = (error ?? "").trim().toLowerCase();
  if (e.includes("cost ceiling") || e.includes("cost_ceiling") || e.includes("budget")) return "costCeiling";
  if (e.includes("timed out") || e.includes("timeout") || e.includes("timed_out")) return "timedOut";
  if (e.includes("ineligible")) return "ineligible";
  if (e === "no profile") return "noProfile";
  if (/(provider|api|openai|perplexity|anthropic|rate[ _-]?limit|429|5\d\d|upstream|network|http)/.test(e)) return "providerError";
  if (/(no[ _-]?results|no[ _-]?sources|search[ _-]?failed|no[ _-]?listings)/.test(e)) return "noResults";
  if (status === "canceled") return "canceled";
  return "unknown";
}
