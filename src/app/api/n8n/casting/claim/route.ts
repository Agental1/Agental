import { after } from "next/server";
import { ClaimInput, MAX_ROLES, claimCastingJobs, n8nAuth, queueScheduledSearches, searchCostCeilingUsd, searchDailyBudgetUsd, sweepTimedOutSearches } from "@/lib/n8n/casting";
import { workflowMode } from "@/domain/workflow/eligibility";
import { isPaused, searchRunSetting } from "@/lib/app-settings";
import { alertSearchBudgetReached } from "@/lib/admin/ai-report";

export const dynamic = "force-dynamic";

/**
 * POST /api/n8n/casting/claim, called by the n8n "Beta V2" workflow with
 * `Authorization: Bearer <N8N_SHARED_SECRET>`. Off (404) without the secret.
 * Queues the six-hour searches that are due, then claims queued searches.
 * Hands out nothing while paused or while "Run searches" is off; with "listed
 * accounts only" it hands out the listed accounts' searches alone (round 13).
 * Round 13: never past the daily budget (SEARCH_DAILY_BUDGET_USD).
 * The answer holds request ids and the minimum profile fields, nothing else.
 */
export async function POST(req: Request) {
  const auth = n8nAuth(req.headers);
  const headers = { "Cache-Control": "no-store" };
  if (auth === "off") return new Response("Not found", { status: 404 });
  if (auth === "denied") return Response.json({ error: "unauthorized" }, { status: 401, headers });
  const body = ClaimInput.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "invalid_request" }, { status: 400, headers });
  try {
    const now = new Date();
    const mode = workflowMode();
    // Round 13: what the workflow must stay within, for every search.
    const limits = { costCeilingUsd: searchCostCeilingUsd(), maxRoles: MAX_ROLES };
    // Round 13: first, so a running search never stays stuck while paused or off.
    await sweepTimedOutSearches(now);
    // Round 9: the pause switch (Admin > Controls). Searches wait in the queue.
    if (await isPaused()) return Response.json({ jobs: [], scheduled: 0, canceled: 0, mode, paused: true, limits }, { headers });
    // Round 11.1: "Run searches" (Admin > Controls, off by default). While off,
    // every search stays queued: an empty claim, nothing reaches n8n, no cost.
    // An unreadable setting reads as off (fail safe).
    const run = await searchRunSetting();
    if (run.mode === "off") return Response.json({ jobs: [], scheduled: 0, canceled: 0, mode, running: false, limits }, { headers });
    const scheduled = await queueScheduledSearches(now, mode);
    const { jobs, canceled, budgetReached } = await claimCastingJobs(body.data, { now, mode, run });
    if (budgetReached) {
      // Once a day, after the answer. Outside a request (a test) `after` throws.
      const alert = () => alertSearchBudgetReached(searchDailyBudgetUsd(), now).catch((e) => console.error("[n8n] budget alert failed:", e instanceof Error ? e.name : "Error"));
      try {
        after(alert);
      } catch {
        await alert();
      }
    }
    // Round 9: the per-search cost ceiling the workflow must stop at; round 13: the most roles kept.
    return Response.json({ jobs, scheduled, canceled, mode, run: run.mode, budgetReached, limits }, { headers });
  } catch (error) {
    console.error("[n8n] casting claim failed:", error instanceof Error ? error.name : "Error");
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}
