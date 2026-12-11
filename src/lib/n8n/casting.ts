import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { bearerMatches } from "@/lib/limelight/request";
import { agentEligibility } from "@/lib/agents";
import { searchAccess } from "@/lib/app-settings";
import { loadProfileFacts } from "@/lib/workflow/profiles";
import { heldSearches, searchesThatSpent, startRoleSearch } from "@/lib/role-search";
import { getTalentPlan } from "@/lib/billing/entitlement";
import { FIRST_AUTO_KEY, PERIOD_DAYS, allowanceFor, busySlots, periodActive, searchPaceFor, type SearchPace } from "@/domain/role-search";
import { PlanB2C } from "@/domain/enums";
import { workflowMode, type WorkflowMode } from "@/domain/workflow/eligibility";
import type { ProfileFacts } from "@/domain/workflow/profile";
import { isHashedEntry } from "@/domain/onboarding-chat-switch";
import type { RunSetting } from "@/domain/search-run-switch";
import { stripContacts } from "@/domain/strip-contacts";
import { enqueueDealPending } from "@/lib/n8n/deals";

/**
 * The link between the app and the n8n "Beta V2" casting workflow (round 7,
 * Part C). n8n calls two endpoints with `Authorization: Bearer <secret>`:
 *
 *   POST /api/n8n/casting/claim     { limit, executionId }
 *     -> { jobs: [{ requestId, profile }] }
 *   POST /api/n8n/casting/complete  { executionId, results: [...] }
 *     -> { results: [{ requestId, outcome }] }
 *
 * The queue is `role_search_requests` (Start finding roles). Claiming is
 * atomic (FOR UPDATE SKIP LOCKED) and re-checks eligibility, so a search
 * queued before staff changed an account's status is cancelled, never run.
 * A completion is accepted once, from the execution that claimed the row:
 * a retry gets the stored outcome and writes nothing twice. Results become
 * application drafts for the performer's review; nothing is submitted.
 */

export const N8N_SECRET_ENV = "N8N_SHARED_SECRET";

/** "off" when no secret is configured (the routes answer 404). */
export function n8nAuth(headers: Headers, env: Record<string, string | undefined> = process.env): "off" | "ok" | "denied" {
  const secret = (env[N8N_SECRET_ENV] ?? "").trim();
  if (secret.length < 24) return "off";
  return bearerMatches(headers, secret) ? "ok" : "denied";
}

const EXECUTION_ID = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

export const ClaimInput = z.object({
  limit: z.coerce.number().int().min(1).max(10).catch(10),
  executionId: EXECUTION_ID,
});

/** The profile fields the ranking reads, and nothing else. */
export interface CastingProfile {
  id: string;
  country: string | null;
  confirmed18Plus: boolean;
  city: string | null;
  travelCities: string[];
  availableDates: string[];
  unavailableDates: string[];
  availabilityIsComplete: false;
  languages: string[];
  skills: string[];
  preferredCategories: string[];
  excludedCategories: string[];
  materialsOnFile: string[];
}

export function castingProfile(f: ProfileFacts): CastingProfile {
  const countries = f.mobilityCountries.map((c) => c.toUpperCase());
  return {
    id: f.profileId,
    // Round 13: a performer who lives in the US and listed no work countries is a US search, not a missing country.
    country: countries.includes("US") || f.homeCountry === "US" ? "US" : (countries[0] ?? f.homeCountry ?? null),
    confirmed18Plus: f.isAdult,
    city: f.city,
    travelCities: [],
    availableDates: [],
    unavailableDates: [],
    availabilityIsComplete: false,
    languages: f.languages.slice(0, 10),
    skills: [...new Set(f.specialties.flatMap((s) => [s.kind, ...s.tags]))].slice(0, 20),
    preferredCategories: f.preferences.projectTypes.slice(0, 10),
    excludedCategories: [],
    materialsOnFile: [],
  };
}

export interface CastingJob {
  requestId: string;
  profile: CastingProfile;
}

const SIX_HOURS = 6 * 60 * 60 * 1000;
/** The most slots any plan has: no performer needs more due rows than this in one claim. */
const MAX_SLOTS = Math.max(...PlanB2C.options.map((p) => searchPaceFor(p).slots));
/**
 * Due rows read per job asked for: headroom for rows skipped because their
 * performer has no free slot right now.
 */
const CLAIM_OVERFETCH = 10;
const SCHEDULED_PER_CLAIM = 50;
/**
 * Round 9: the most one search may cost across providers, in US dollars
 * (`SEARCH_COST_CEILING_USD`, default 0.50). Handed to n8n with each claim so
 * the workflow stops a runaway search; a completion that reports more is
 * recorded, flagged and alerted. TODO(founders) in docs/DECISIONS.md.
 */
export const DEFAULT_SEARCH_COST_CEILING_USD = 0.5;
export const CEILING_ERROR = "stopped at the cost ceiling";
export function searchCostCeilingUsd(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseFloat((env.SEARCH_COST_CEILING_USD ?? "").trim());
  return Number.isFinite(n) && n > 0 && n <= 20 ? n : DEFAULT_SEARCH_COST_CEILING_USD;
}

/**
 * Round 13: the most all searches together may cost in a day (UTC), in US
 * dollars (`SEARCH_DAILY_BUDGET_USD`, default 5; 0 stops every search). An
 * unreadable value is the default.
 */
export const DEFAULT_SEARCH_DAILY_BUDGET_USD = 5;
export function searchDailyBudgetUsd(env: Record<string, string | undefined> = process.env): number {
  const raw = (env.SEARCH_DAILY_BUDGET_USD ?? "").trim();
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= 0 && n <= 1000 ? n : DEFAULT_SEARCH_DAILY_BUDGET_USD;
}

/**
 * How many more searches may start: what is left of the budget once the
 * recorded cost and the full ceiling of every open search are set aside.
 * Anything unreadable means none (fail closed).
 */
export function searchesAffordable(x: { budgetUsd: number; ceilingUsd: number; spentMicroUsd: number; open: number }): number {
  const ceiling = Math.round(x.ceilingUsd * 1_000_000);
  const left = Math.round(x.budgetUsd * 1_000_000) - x.spentMicroUsd - x.open * ceiling;
  const n = Math.floor(left / ceiling);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

/** Today's recorded casting cost. A read error is thrown: the claim fails and hands out nothing. */
export async function castingSpentToday(tx: Tx, now: Date): Promise<number> {
  const r = await tx.aiUsage.aggregate({ where: { kind: "casting.search", createdAt: { gte: dayStart(now) } }, _sum: { costMicroUsd: true } });
  return r._sum.costMicroUsd ?? 0;
}

const dayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/**
 * Searches whose cost is not known yet, each counted at the full ceiling: the
 * running ones, and today's timed-out ones that never reported a cost (the
 * workflow may have spent it all the same).
 */
async function openSearches(tx: Tx, now: Date): Promise<number> {
  const running = await tx.roleSearchRequest.count({ where: { status: "running" } });
  const lost = await tx.roleSearchRequest.findMany({
    where: { status: "failed", error: TIMEOUT_ERROR, startedAt: { gte: dayStart(now) } },
    select: { id: true },
  });
  const reported = await tx.aiUsage.findMany({
    where: { kind: "casting.search", ref: { in: lost.map((r) => r.id) } },
    select: { ref: true },
    distinct: ["ref"],
  });
  return running + lost.length - reported.length;
}

/** Round 13: the most roles one completion keeps (sent to n8n as `limits.maxRoles`). */
export const MAX_ROLES = 8;
export const MAX_REASONS = 6;
export const MAX_BRIEFING = 1500;
/** What a claim with no completion after CLAIM_TTL_MS is marked with (a late completion is still taken). */
export const TIMEOUT_ERROR = "timed out";

/** A claim older than this never got its completion (crash, missing result). */
export const CLAIM_TTL_MS = 30 * 60 * 1000;
/** A completion later than this after the claim keeps its cost, never its roles. */
export const LATE_TTL_MS = 2 * 60 * 60 * 1000;
const TX = { timeout: 20_000, maxWait: 10_000 };

/** Casting sites the workflow searches; the only hosts a "source" link may point at. */
export const CASTING_DOMAINS = ["actorsaccess.com", "castingnetworks.com", "backstage.com", "playbill.com", "projectcasting.com"];

/**
 * Queue one search per six-hour window for performers who turned on the
 * scheduled search, under the same gate and quota as a click. The client key
 * names the window, so two claims in the same window queue nothing twice.
 */
export async function queueScheduledSearches(now: Date, mode: WorkflowMode): Promise<number> {
  const window = Math.floor(now.getTime() / SIX_HOURS);
  const where = { autoSearchOptIn: true, kind: "TALENT" };
  const total = await prisma.user.count({ where });
  // A different slice each window, so everyone gets a turn.
  const skip = total > SCHEDULED_PER_CLAIM ? (window * SCHEDULED_PER_CLAIM) % total : 0;
  const users = await prisma.user.findMany({ where, select: { id: true }, orderBy: { id: "asc" }, skip, take: SCHEDULED_PER_CLAIM });
  let queued = 0;
  const access = await searchAccess();
  for (const u of users) {
    // Round 8b: a performer with a search already waiting gets no extra one,
    // so their own searches are not pushed back 6 hours at a time.
    if ((await prisma.roleSearchRequest.count({ where: { userId: u.id, status: "queued" } })) > 0) continue;
    // Round 9: a failed search gives its place back, so a performer whose searches
    // keep hitting the cost ceiling gets no new automatic one for a day.
    const stopped = await prisma.roleSearchRequest.count({
      where: { userId: u.id, status: "failed", error: CEILING_ERROR, completedAt: { gt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
    });
    if (stopped >= 2) continue;
    if (!(await agentEligibility(u.id, { mode, now, access })).ok) continue;
    const res = await startRoleSearch(u.id, `auto6h_${window}`, now, mode, true);
    if (res.ok && !res.duplicate) queued += 1;
  }
  return queued;
}

/**
 * Claims that never completed: fail them, which gives the search back. Runs
 * before the claim's own transaction (and while paused or off), so a running
 * row never stays stuck and no row lock is held while waiting on a performer's.
 */
export async function sweepTimedOutSearches(now = new Date()): Promise<number> {
  const { count } = await prisma.roleSearchRequest.updateMany({
    where: { status: "running", startedAt: { lt: new Date(now.getTime() - CLAIM_TTL_MS) } },
    data: { status: "failed", completedAt: now, error: TIMEOUT_ERROR },
  });
  return count;
}

/**
 * Claim up to `limit` queued searches for one n8n execution. A retry of the
 * same execution gets back the rows it already holds instead of new ones.
 */
export async function claimCastingJobs(
  input: { limit: number; executionId: string },
  /**
   * run: the "Run searches" setting (round 13). Absent: on, no list. The route
   * never calls this while it is off.
   */
  opts: { now?: Date; mode?: WorkflowMode; run?: Pick<RunSetting, "mode" | "allowlist">; spentToday?: typeof castingSpentToday } = {}
): Promise<{ jobs: CastingJob[]; canceled: number; budgetReached: boolean }> {
  const now = opts.now ?? new Date();
  const mode = opts.mode ?? workflowMode();
  const run = opts.run ?? { mode: "on" as const, allowlist: [] };
  if (run.mode === "off") return { jobs: [], canceled: 0, budgetReached: false };
  const listedOnly = run.mode === "allowlist";
  await sweepTimedOutSearches(now);
  return prisma.$transaction(async (tx) => {
    // Round 13: one claim at a time, so two at once can never both spend what
    // is left of the daily budget. Always the first lock taken.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('casting-claim'))`;
    // Round 13: the accounts on the "Run searches" list (plain or hashed entries).
    const listed = await listedUserIds(tx, run.allowlist);
    const held = await tx.roleSearchRequest.findMany({
      where: { status: "running", claimedBy: input.executionId },
      select: { id: true, userId: true, clientKey: true },
      orderBy: { createdAt: "asc" },
    });
    // Round 8d: at most MAX_SLOTS due rows per performer enter the window, so
    // one performer's backlog cannot crowd out everyone else's searches.
    const due =
      held.length > 0
        ? held
        : await tx.$queryRaw<{ id: string; userId: string; clientKey: string | null }[]>`
            SELECT id, "userId", "clientKey" FROM "public"."role_search_requests"
            WHERE id IN (
              SELECT id FROM (
                SELECT id, row_number() OVER (
                  PARTITION BY "userId" ORDER BY COALESCE("scheduledFor", "createdAt") ASC, id ASC
                ) AS rn
                FROM "public"."role_search_requests"
                WHERE status = 'queued' AND ("scheduledFor" IS NULL OR "scheduledFor" <= ${now})
                  -- Round 11.1: in test mode only Test accounts run; a real
                  -- performer's search stays queued (never canceled) until live.
                  -- Spam, revoked and other ineligible rows are still canceled below.
                  AND (${mode === "live"}::boolean OR "userId" NOT IN (SELECT id FROM "public"."User" WHERE "accountStatus" IN ('UNREVIEWED', 'APPROVED'))
                       -- Round 13: a listed real account runs in test mode too.
                       OR "userId" = ANY(${listed}::text[]))
                  -- Round 13: "listed accounts only" hands out nobody else's search.
                  AND (NOT ${listedOnly}::boolean OR "userId" = ANY(${listed}::text[]))
              ) ranked
              WHERE rn <= ${MAX_SLOTS}
            )
            AND status = 'queued'
            ORDER BY COALESCE("scheduledFor", "createdAt") ASC, id ASC
            LIMIT ${input.limit * CLAIM_OVERFETCH}
            FOR UPDATE SKIP LOCKED`;
    // Round 8d: each performer runs at most their CURRENT plan's slots at once,
    // and a slot starts one search per gap (B2C_PLANS searchSlots,
    // searchSpacingHours). Round 8b's "one every 6 hours" is the one-slot case.
    const free = new Map<string, number>();
    if (held.length === 0 && due.length > 0) {
      const users = [...new Set(due.map((r) => r.userId))].sort();
      // The same per-performer lock as a click (startRoleSearch): two claims
      // running at once count each other's starts. Sorted, so no deadlock.
      for (const u of users) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"role-search:" + u}))`;
      const maxGap = Math.max(...PlanB2C.options.map((p) => searchPaceFor(p).spacingMs));
      const active = await tx.roleSearchRequest.findMany({
        where: {
          userId: { in: users },
          OR: [{ status: "running" }, { startedAt: { gt: new Date(now.getTime() - maxGap) } }],
        },
        select: { id: true, userId: true, status: true, startedAt: true },
      });
      // Round 13: a failed or canceled search that spent money still holds its slot for the gap.
      const spent = await searchesThatSpent(tx, active.filter((a) => a.status === "failed" || a.status === "canceled").map((a) => a.id));
      for (const u of users) {
        const { plan } = await getTalentPlan(u, now, tx);
        const pace: SearchPace = searchPaceFor(plan);
        free.set(u, Math.max(0, pace.slots - busySlots(active.filter((a) => a.userId === u).map((a) => ({ ...a, spent: spent.has(a.id) })), now, pace)));
      }
    }
    // Round 13: the daily budget. Rows this execution already holds were counted when claimed.
    let affordable = 0;
    let budgetReached = false;
    if (held.length === 0 && due.length > 0) {
      affordable = searchesAffordable({
        budgetUsd: searchDailyBudgetUsd(),
        ceilingUsd: searchCostCeilingUsd(),
        spentMicroUsd: await (opts.spentToday ?? castingSpentToday)(tx, now),
        open: await openSearches(tx, now),
      });
    }
    const rows: typeof due = [];
    for (const r of due) {
      if (held.length > 0) {
        rows.push(r);
        continue;
      }
      if (rows.length >= input.limit) break;
      const left = free.get(r.userId) ?? 0;
      if (left <= 0) continue;
      if (rows.length >= affordable) {
        // The search stays queued: it runs another day.
        budgetReached = true;
        break;
      }
      free.set(r.userId, left - 1);
      rows.push(r);
    }
    const jobs: CastingJob[] = [];
    let canceled = 0;
    for (const row of rows) {
      const profile = await tx.artistProfile.findUnique({ where: { userId: row.userId }, select: { id: true } });
      // The first automatic search is its own consent record (it stamps no click).
      const firstAuto = row.clientKey === FIRST_AUTO_KEY;
      // Round 13: a listed account is read as "all verified" (a real account runs
      // in test mode); every other check is unchanged. Live ignores `access`.
      const access = listed.includes(row.userId) ? ("all_verified" as const) : undefined;
      const loaded = profile ? await loadProfileFacts(tx, [profile.id], now, mode, { firstAuto, access }) : { profiles: [] };
      const facts = loaded.profiles[0];
      if (!facts && firstAuto) {
        // Round 10: a first automatic search keeps its place (its key is unique,
        // so a canceled one could never start again); it runs once eligible.
        continue;
      }
      if (!facts) {
        // Not eligible any more (status, email, age or opt-in): never run.
        await tx.roleSearchRequest.update({
          where: { id: row.id },
          data: { status: "canceled", completedAt: now, error: "ineligible at claim", claimedBy: input.executionId },
        });
        canceled += 1;
        continue;
      }
      if (held.length === 0) {
        await tx.roleSearchRequest.update({
          where: { id: row.id },
          data: { status: "running", startedAt: now, claimedBy: input.executionId },
        });
        // Round 11.1: a search uses the allowance when it starts, in the period
        // it starts in: a search that waited past its period opens a new one.
        await tx.$executeRaw`UPDATE "public"."User" SET "searchPeriodStartedAt" = ${now}
          WHERE id = ${row.userId} AND ("searchPeriodStartedAt" IS NULL OR "searchPeriodStartedAt" <= ${new Date(now.getTime() - PERIOD_DAYS * 24 * 60 * 60 * 1000)})`;
      }
      jobs.push({ requestId: row.id, profile: castingProfile(facts) });
    }
    return { jobs, canceled, budgetReached };
  }, TX);
}

/**
 * The user ids behind the "Run searches" list. Plain entries match the stored
 * (lowercased) email; `sha256:` entries match the hash of it, computed by
 * Postgres, so the address itself never has to be written anywhere.
 */
export async function listedUserIds(tx: Tx, allowlist: readonly string[]): Promise<string[]> {
  const plain = allowlist.filter((e) => !isHashedEntry(e));
  const hashes = allowlist.filter(isHashedEntry).map((e) => e.slice("sha256:".length));
  if (plain.length === 0 && hashes.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "public"."User"
    WHERE "deletedAt" IS NULL AND email IS NOT NULL
      AND (lower(trim(email)) = ANY(${plain}::text[])
           OR encode(sha256(convert_to(lower(trim(email)), 'UTF8')), 'hex') = ANY(${hashes}::text[]))`;
  return rows.map((r) => r.id).sort();
}

// ------------------------------------------------------------- completion

const text = (max: number) => z.string().trim().max(max);
/** Optional display text from the workflow: an over-length value is cut, anything else is null. One long field never drops a role. */
const cut = (max: number) => z.unknown().optional().transform((v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null));
/** Like `cut`, with every web address and email address taken out first (round 13: never relies on n8n for it). */
const cleaned = (v: unknown, max: number) => (typeof v === "string" ? stripContacts(v.slice(0, max * 2)).slice(0, max).trim() || null : null);
const httpsUrl = z
  .string()
  .trim()
  .max(1200)
  .refine((v) => {
    try {
      const u = new URL(v);
      const host = u.hostname.toLowerCase();
      return (
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        CASTING_DOMAINS.some((d) => host === d || host.endsWith("." + d))
      );
    } catch {
      return false;
    }
  });

/** One ranked role as the workflow returns it. Model output: every field is checked. */
export const RankedRole = z.object({
  rank: z.number().int().min(1).max(50),
  roleKey: text(400).min(1),
  project: text(200).min(1),
  role: text(200).min(1),
  sourceUrl: httpsUrl,
  city: cut(120),
  remote: z.boolean().nullish(),
  /** Round 13: "2027-01-05" (shown as a date) or a short text such as "Rolling"; anything else dropped. */
  deadline: text(80).nullish().catch(null),
  category: cut(80),
  /** Round 13: the match score, 0 to 100 (rounded). Out of range: dropped, the role kept. */
  score: z.number().min(0).max(100).nullish().catch(null),
  /** Round 13: why it fits, at most 6 (more are cut), each at most 200 characters; bad items dropped. */
  reasons: z.array(z.unknown()).catch([]).transform((a) => a.flatMap((x) => cleaned(x, 200) ?? []).slice(0, MAX_REASONS)),
  /** Round 13: a short briefing for this performer, at most 1500 characters (longer is cut). */
  briefing: z.unknown().optional().transform((v) => cleaned(v, MAX_BRIEFING)),
  review: z.array(z.unknown()).catch([]).transform((a) => a.flatMap((x) => (typeof x === "string" && x.trim() ? [x.trim().slice(0, 300)] : [])).slice(0, 20)),
  draft: z
    .object({ subject: text(300), body: text(4000), route: text(80).nullish() })
    .nullish()
    .catch(null),
  /**
   * Round 9: the full description for "Get more details". All optional: a
   * listing that does not say is shown without it.
   */
  production: cut(200),
  description: cut(6000),
  startsOn: cut(40),
  endsOn: cut(40),
  pay: z
    .object({
      paid: z.boolean().nullish(),
      rateUsd: z.number().min(0).max(1_000_000).nullish(),
      text: text(200).nullish().transform((v) => cleaned(v, 200)),
    })
    .nullish()
    .catch(null),
  union: cut(80),
  /** What the role asks applicants to send (round 7b): questions and videos. */
  submission: z
    .object({
      // One bad item never empties the list: bad items are dropped, the rest kept.
      questions: z.array(z.unknown()).catch([]).transform((a) => a.flatMap((x) => (typeof x === "string" && x.trim() ? [x.trim().slice(0, 500)] : [])).slice(0, 10)),
      videos: z.array(z.unknown()).catch([]).transform((a) => a.flatMap((x) => (typeof x === "string" && x.trim() ? [x.trim().slice(0, 200)] : [])).slice(0, 5)),
    })
    .nullish(),
});
export type RankedRole = z.infer<typeof RankedRole>;

/** Round 9: what the search cost, per provider, as the workflow measured it. */
export const UsageInput = z.object({
  provider: z.enum(["openai", "perplexity", "anthropic"]),
  model: text(80).nullish(),
  // Out-of-range values are capped, never zeroed: a runaway must still show and alert.
  inputTokens: z.number().int().min(0).catch(0).transform((v) => Math.min(v, 50_000_000)),
  outputTokens: z.number().int().min(0).catch(0).transform((v) => Math.min(v, 50_000_000)),
  requests: z.number().int().min(0).catch(0).transform((v) => Math.min(v, 10_000)),
  costUsd: z.number().min(0).catch(0).transform((v) => Math.min(v, 100)),
});

const ResultInput = z.object({
  requestId: z.string().trim().min(1).max(64),
  status: text(60).min(1),
  roles: z.array(z.unknown()).catch([]).transform((a) => a.slice(0, MAX_ROLES)),
  // One bad entry never drops the others; at most one row per provider is kept.
  usage: z
    .array(z.unknown())
    .catch([])
    .transform((a) => a.flatMap((u) => {
      const p = UsageInput.safeParse(u);
      return p.success ? [p.data] : [];
    }).slice(0, 6)),
});

export const CompleteInput = z.object({
  executionId: EXECUTION_ID,
  results: z.array(ResultInput).max(10),
});

export type CompleteOutcome =
  | "done"
  | "no_matches"
  | "canceled"
  | "failed"
  | "already_recorded"
  | "too_late"
  | "not_claimed"
  | "unknown_request";

const dedupe = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);

export async function completeCastingJobs(
  input: z.infer<typeof CompleteInput>,
  opts: { now?: Date } = {}
): Promise<{ results: { requestId: string; outcome: CompleteOutcome; drafts?: number }[] }> {
  const now = opts.now ?? new Date();
  const out: { requestId: string; outcome: CompleteOutcome; drafts?: number }[] = [];
  for (const r of input.results) {
    out.push(await completeOne(r, input.executionId, now));
  }
  return { results: out };
}

async function completeOne(
  r: z.infer<typeof ResultInput>,
  executionId: string,
  now: Date
): Promise<{ requestId: string; outcome: CompleteOutcome; drafts?: number }> {
  const requestId = r.requestId;
  const pendingDeals: { dealId: string; profileId: string }[] = [];
  const out = await prisma.$transaction(async (tx) => {
    // The performer's lock (the one a click takes) before the row's, so the
    // allowance read for a late completion cannot move. Only for a row already
    // handed out: a claim holds queued rows while it waits for this lock.
    const seen = await tx.roleSearchRequest.findUnique({ where: { id: requestId }, select: { userId: true, status: true } });
    if (seen && (seen.status === "running" || seen.status === "failed")) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"role-search:" + seen.userId}))`;
    }
    const [row] = await tx.$queryRaw<{ id: string; userId: string; status: string; claimedBy: string | null; error: string | null; startedAt: Date | null }[]>`
      SELECT id, "userId", status, "claimedBy", error, "startedAt" FROM "public"."role_search_requests"
      WHERE id = ${requestId} FOR UPDATE`;
    if (!row) return { requestId, outcome: "unknown_request" as const };
    // Round 9: what this search cost, whatever its outcome (a failed or timed-out
    // search still spent), from the execution that claimed it. One row per
    // provider: a retry never counts twice.
    const spent = row.claimedBy === executionId ? await recordUsage(tx, requestId, r.usage) : { costMicroUsd: 0, requests: 0 };
    const ceilingMicro = Math.round(searchCostCeilingUsd() * 1_000_000);
    if (spent.costMicroUsd > ceilingMicro) await flagOverCeiling(tx, requestId, spent.costMicroUsd, ceilingMicro, now);
    // Round 13: a completion that arrives after the 30-minute timeout, from the
    // execution that claimed the search, is still recorded (roles and usage).
    // Only the timeout's own mark reopens it: once recorded, a retry gets
    // already_recorded, as for any other completion.
    const late = row.status === "failed" && row.error === TIMEOUT_ERROR && row.claimedBy === executionId;
    if (["done", "failed", "canceled"].includes(row.status) && !late) return { requestId, outcome: "already_recorded" as const };
    if (!late && (row.status !== "running" || row.claimedBy !== executionId)) return { requestId, outcome: "not_claimed" as const };
    // Round 13: more than 2 hours after the claim, or (once the timeout gave
    // the place back) when the performer's other searches already fill the
    // allowance: the cost above is kept, the roles are not.
    const tooOld = row.startedAt !== null && row.startedAt.getTime() < now.getTime() - LATE_TTL_MS;
    const found = r.status === "completed" || r.status === "no_verified_matches";
    if (tooOld || (late && found && (await allowanceFull(tx, row.userId, now)))) {
      if (!late) await tx.roleSearchRequest.update({ where: { id: requestId }, data: { status: "failed", completedAt: now, error: TIMEOUT_ERROR } });
      return { requestId, outcome: "too_late" as const };
    }
    if (r.status === "cost_ceiling") {
      await tx.roleSearchRequest.update({
        where: { id: requestId },
        data: { status: "failed", completedAt: now, error: CEILING_ERROR },
      });
      return { requestId, outcome: "failed" as const };
    }

    if (r.status === "ineligible_pilot") {
      await tx.roleSearchRequest.update({
        where: { id: requestId },
        data: { status: "canceled", completedAt: now, error: "ineligible for the pilot" },
      });
      return { requestId, outcome: "canceled" as const };
    }
    if (r.status !== "completed" && r.status !== "no_verified_matches") {
      await tx.roleSearchRequest.update({
        where: { id: requestId },
        data: { status: "failed", completedAt: now, error: failureError(r.status) },
      });
      return { requestId, outcome: "failed" as const };
    }

    const roles = r.roles.flatMap((raw) => {
      const p = RankedRole.safeParse(raw);
      return p.success ? [p.data] : [];
    });
    const profile = await tx.artistProfile.findUnique({ where: { userId: row.userId }, select: { id: true } });
    if (!profile) {
      await tx.roleSearchRequest.update({ where: { id: requestId }, data: { status: "failed", completedAt: now, error: "no profile" } });
      return { requestId, outcome: "failed" as const };
    }
    let drafts = 0;
    {
      for (const role of roles) {
        const dedupeKey = `n8n:${dedupe(role.sourceUrl + "|" + role.roleKey)}`;
        // ON CONFLICT DO NOTHING: two completions for the same role cannot
        // abort each other. The shared brief keeps no performer's draft.
        // Round 13: score, reasons and briefing are about this performer too.
        const { draft: _personal, briefing: _briefing, score: _score, reasons: _reasons, ...listing } = role;
        void _personal;
        void _briefing;
        void _score;
        void _reasons;
        await tx.brief.createMany({
          data: [
            {
              source: "n8n-beta-v2",
              sourceRef: role.sourceUrl,
              dedupeKey,
              title: role.project,
              roleName: role.role,
              location: role.city ?? null,
              remote: role.remote ?? null,
              production: role.production ?? null,
              description: role.description ?? "",
              startsOn: dayOrNull(role.startsOn),
              endsOn: dayOrNull(role.endsOn),
              paid: role.pay?.paid ?? (role.pay?.rateUsd ? true : null),
              rateCents: role.pay?.rateUsd != null ? Math.round(role.pay.rateUsd * 100) : null,
              payText: role.pay?.text ?? null,
              unionStatus: role.union ?? null,
              deadline: dayOrNull(role.deadline),
              deadlineText: role.deadline ?? null,
              raw: JSON.stringify(listing).slice(0, 20000),
              submission: JSON.stringify(role.submission ?? {}),
            },
          ],
          skipDuplicates: true,
        });
        const brief = await tx.brief.findUniqueOrThrow({ where: { dedupeKey }, select: { id: true } });
        // Round 9: a role first seen without its description gets it once.
        if (role.description) {
          await tx.brief.updateMany({ where: { id: brief.id, description: "" }, data: { description: role.description } });
        }
        // A role first seen without its questions and videos gets them, once,
        // and only while nobody has accepted it (they never change under someone).
        if (role.submission && (role.submission.questions.length > 0 || role.submission.videos.length > 0)) {
          await tx.brief.updateMany({
            where: { id: brief.id, submission: "{}", drafts: { none: { status: { in: ["ACCEPTED", "SUBMITTED"] } } } },
            data: { submission: JSON.stringify(role.submission) },
          });
        }
        // Round 13: a role first seen without its deadline gets it once.
        if (role.deadline) {
          await tx.brief.updateMany({ where: { id: brief.id, deadlineText: null }, data: { deadline: dayOrNull(role.deadline), deadlineText: role.deadline } });
        }
        // The n8n draft {subject, body} is for the Agental team (ApplicationDraft.note).
        const note = role.draft ? `${role.draft.subject}\n\n${role.draft.body}` : null;
        const existing = await tx.applicationDraft.findUnique({
          where: { profileId_briefId: { profileId: profile.id, briefId: brief.id } },
          select: { id: true },
        });
        if (!existing) {
          // A draft the performer reviews. Nothing is sent or submitted.
          const created = await tx.applicationDraft.create({
            data: {
              profileId: profile.id,
              briefId: brief.id,
              status: "DRAFT",
              note,
              matchScore: role.score != null ? Math.round(role.score) : null,
              matchReasons: JSON.stringify(role.reasons),
              briefing: role.briefing,
              idempotencyKey: `n8n:${requestId}:${brief.id}`,
            },
          });
          pendingDeals.push({ dealId: created.id, profileId: profile.id });
          drafts += 1;
        }
      }
    }
    await tx.workflowRun.create({
      data: {
        kind: "casting.search",
        idempotencyKey: `casting:${requestId}`,
        status: "SUCCEEDED",
        attempts: 1,
        modelCalls: spent.requests,
        costMicroUsd: spent.costMicroUsd,
        subjectRef: requestId,
        result: JSON.stringify({
          status: r.status,
          roles: roles.map((x) => ({ rank: x.rank, project: x.project, role: x.role, sourceUrl: x.sourceUrl, score: x.score ?? null })),
        }),
        startedAt: now,
        finishedAt: now,
      },
    });
    // Round 13: one "roles found" notification per search that found a role
    // (the bell and the daily digest read it). Drafts from n8n no longer notify
    // one by one (migration 20270110000000_round13_search_pipeline).
    if (roles.length > 0) await notifyRolesFound(tx, row.userId, requestId, roles, now);
    // A late completion clears the timeout mark: the search did finish.
    await tx.roleSearchRequest.update({ where: { id: requestId }, data: { status: "done", completedAt: now, error: null } });
    return { requestId, outcome: roles.length ? ("done" as const) : ("no_matches" as const), drafts };
  }, TX);
  // Round 13: each new role is a pending deal for the deals webhook (off unless configured; never throws).
  for (const deal of pendingDeals) await enqueueDealPending(deal);
  return out;
}

/** Do the performer's queued, running and used searches already fill the allowance? (A failed one is not among them.) */
async function allowanceFull(tx: Tx, userId: string, now: Date): Promise<boolean> {
  const { plan } = await getTalentPlan(userId, now, tx);
  const u = await tx.user.findUnique({ where: { id: userId }, select: { searchPeriodStartedAt: true, searchQuotaResetAt: true } });
  const start = u?.searchPeriodStartedAt ?? null;
  const { held } = await heldSearches(tx, userId, periodActive(start, now) ? start : null, u?.searchQuotaResetAt);
  return held.length >= allowanceFor(plan).count;
}

/**
 * The short reason stored for a failed search: the workflow's status, letters,
 * digits, spaces, dashes and underscores only. Never the timeout's own mark,
 * which would let the completion be taken a second time.
 */
function failureError(status: string): string {
  const v = status.replace(/[^a-z0-9_ -]/gi, "").slice(0, 80).trim() || "failed";
  return v.toLowerCase() === TIMEOUT_ERROR ? "workflow timed out" : v;
}

/** One ROLE_FOUND per search, never twice (the row lock and this check). Titles in English for staff; the bell translates by kind. */
async function notifyRolesFound(tx: Tx, userId: string, requestId: string, roles: RankedRole[], now: Date): Promise<void> {
  const marker = `"search":${JSON.stringify(requestId)}`;
  const already = await tx.notification.count({ where: { userId, kind: "ROLE_FOUND", payload: { contains: marker } } });
  if (already > 0) return;
  const names = roles.slice(0, MAX_ROLES).map((x) => `${x.role} · ${x.project}`.slice(0, 160));
  await tx.notification.create({
    data: {
      userId,
      kind: "ROLE_FOUND",
      title: roles.length === 1 ? "New role found" : `${roles.length} new roles found`,
      body: names.join(", ").slice(0, 500),
      link: "/talents/app/candidatures",
      payload: JSON.stringify({ search: requestId, count: roles.length, role: names[0], roles: names, at: now.toISOString() }),
    },
  });
}

/** "2026-12-01" (or a full ISO date) as a date at midnight UTC; anything else null. */
function dayOrNull(v: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((v ?? "").trim());
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  // "2026-02-31" would roll over to March: refused.
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}` ? null : d;
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Store the usage once per provider (a retried completion changes nothing) and return the total. */
async function recordUsage(tx: Tx, requestId: string, usage: z.infer<typeof UsageInput>[]): Promise<{ costMicroUsd: number; requests: number }> {
  if (usage.length > 0) {
    await tx.aiUsage.createMany({
      data: usage.map((u) => ({
        provider: u.provider,
        kind: "casting.search",
        ref: requestId,
        model: u.model ?? null,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        requests: u.requests,
        costMicroUsd: Math.round(u.costUsd * 1_000_000),
      })),
      skipDuplicates: true,
    });
  }
  const rows = await tx.aiUsage.findMany({ where: { kind: "casting.search", ref: requestId }, select: { costMicroUsd: true, requests: true } });
  // Clamped to a 32-bit integer (WorkflowRun columns): a total can never abort the write.
  const INT_MAX = 2_147_483_647;
  return {
    costMicroUsd: Math.min(INT_MAX, rows.reduce((a, r) => a + r.costMicroUsd, 0)),
    requests: Math.min(INT_MAX, rows.reduce((a, r) => a + r.requests, 0)),
  };
}

/** A search that cost more than the ceiling: one alert to the admins' bell, once per search. */
async function flagOverCeiling(tx: Tx, requestId: string, costMicro: number, ceilingMicro: number, now: Date): Promise<void> {
  const admins = await tx.user.findMany({ where: { isAdmin: true, deletedAt: null }, select: { id: true } });
  const dollars = (m: number) => `$${(m / 1_000_000).toFixed(2)}`;
  const title = `AI search over its cost ceiling (${dollars(costMicro)} > ${dollars(ceilingMicro)})`;
  const already = await tx.notification.count({ where: { kind: "ALERT", payload: { contains: `"search":"${requestId}"` } } });
  if (already > 0) return;
  await tx.notification.createMany({
    data: admins.map((a) => ({
      userId: a.id,
      kind: "ALERT",
      title,
      body: `Search ${requestId} reported ${dollars(costMicro)}. Check the workflow's limits in Admin > Applications and AI jobs.`,
      link: "/admin/recherches",
      payload: JSON.stringify({ search: requestId, costMicroUsd: costMicro, at: now.toISOString() }),
    })),
  });
}
