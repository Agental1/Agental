import { after } from "next/server";
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { isPaused } from "@/lib/app-settings";
import { CLAIM_LEASE_MS, backoffMs, redactError } from "@/lib/limelight/outbox";

/**
 * Round 13, group 1b: the dashboard tells the n8n deals webhooks.
 *
 * There is no "deals" table: a deal is a role the agent found, i.e. an
 * ApplicationDraft. Its id is the deal id and its profileId the profile id.
 *
 *   deals/pending    a new pending deal (a role found, waiting for the performer)
 *   deals/decision   the performer accepted or declined it
 *
 * Off unless BOTH are set (fail closed, nothing is queued otherwise):
 *
 *   N8N_DEALS_WEBHOOK_BASE   https, an n8n Cloud host (*.app.n8n.cloud), no
 *                            credentials; the two paths are added to it
 *   N8N_DEALS_TOKEN          sent as `Authorization: Bearer <token>`; its own
 *                            value, never N8N_SHARED_SECRET
 *
 * The click writes an OutboxMessage row (kind deals.*) and returns; a drain
 * after the response (a click, a casting completion), and the crons, post it with retries and back-off.
 * The pause switch holds the posts (rows wait). Payload: ids, decision,
 * timestamp, idempotency key. Never a name, phone or email.
 */

export const DEAL_PENDING_KIND = "deals.pending";
export const DEAL_DECISION_KIND = "deals.decision";
const DEAL_KINDS = [DEAL_PENDING_KIND, DEAL_DECISION_KIND];

/**
 * A decline is posted only after the performer's "Undo" window (60 s on the
 * server, see declineRole) has passed, so an undone decline never leaves.
 */
export const DECLINE_POST_DELAY_MS = 65_000;

type Env = Record<string, string | undefined>;
type Db = Pick<PrismaClient, "outboxMessage">;

export function dealsConfig(env: Env = process.env): { base: string; token: string } | null {
  const raw = (env.N8N_DEALS_WEBHOOK_BASE ?? "").trim();
  const token = (env.N8N_DEALS_TOKEN ?? "").trim();
  let base = "";
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && u.hostname.toLowerCase().endsWith(".app.n8n.cloud")) {
      base = `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
    }
  } catch {
    base = "";
  }
  if (!base || token.length < 24) return null;
  return { base, token };
}

export interface DealPayload {
  dealId: string;
  profileId: string;
  /** "pending" for deals/pending; "accept" or "decline" for deals/decision. */
  decision: "pending" | "accept" | "decline";
  timestamp: string;
  idempotencyKey: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function enqueue(kind: string, dedupeKey: string, payload: DealPayload, nextAttemptAt: Date, db: Db) {
  return db.outboxMessage.create({
    data: { kind, dedupeKey, payload: JSON.stringify(payload), status: "PENDING", nextAttemptAt, createdAt: payload.timestamp ? new Date(payload.timestamp) : undefined },
  });
}

/**
 * Queue "a new pending deal". Returns true when a row was written. False
 * when the feature is off, an id is malformed, or the deal was queued before
 * (one row per deal). Never throws.
 */
export async function enqueueDealPending(
  deal: { dealId: string; profileId: string },
  opts: { now?: Date; env?: Env; db?: Db } = {}
): Promise<boolean> {
  if (!dealsConfig(opts.env ?? process.env)) return false;
  if (!ID.test(deal.dealId) || !ID.test(deal.profileId)) return false;
  const now = opts.now ?? new Date();
  const key = `${DEAL_PENDING_KIND}:${deal.dealId}`;
  try {
    await enqueue(DEAL_PENDING_KIND, key, { ...deal, decision: "pending", timestamp: now.toISOString(), idempotencyKey: key }, now, opts.db ?? prisma);
    return true;
  } catch (error) {
    if ((error as { code?: string })?.code !== "P2002") console.error("[deals] pending not queued:", redactError(error));
    return false;
  }
}

/**
 * Queue the performer's decision. The key holds the decision time, so accept,
 * then a later change of mind, are different events and a retry is the same one.
 */
export async function enqueueDealDecision(
  deal: { dealId: string; profileId: string; decision: "accept" | "decline" },
  opts: { now?: Date; env?: Env; db?: Db } = {}
): Promise<boolean> {
  if (!dealsConfig(opts.env ?? process.env)) return false;
  if (!ID.test(deal.dealId) || !ID.test(deal.profileId)) return false;
  const now = opts.now ?? new Date();
  const key = `${DEAL_DECISION_KIND}:${deal.dealId}:${deal.decision}:${now.getTime()}`;
  const due = deal.decision === "decline" ? new Date(now.getTime() + DECLINE_POST_DELAY_MS) : now;
  try {
    await enqueue(DEAL_DECISION_KIND, key, { ...deal, timestamp: now.toISOString(), idempotencyKey: key }, due, opts.db ?? prisma);
    return true;
  } catch (error) {
    if ((error as { code?: string })?.code !== "P2002") console.error("[deals] decision not queued:", redactError(error));
    return false;
  }
}

/** "Undo" after Decline: the decline that has not left yet is withdrawn. */
export async function cancelPendingDecline(dealId: string, db: Db = prisma): Promise<number> {
  if (!ID.test(dealId)) return 0;
  try {
    const { count } = await db.outboxMessage.updateMany({
      where: { kind: DEAL_DECISION_KIND, status: "PENDING", dedupeKey: { startsWith: `${DEAL_DECISION_KIND}:${dealId}:decline:` } },
      data: { status: "DEAD", lastError: "Undone by the performer." },
    });
    return count;
  } catch (error) {
    console.error("[deals] undo not recorded:", redactError(error));
    return 0;
  }
}

export interface DealsDrainResult {
  configured: boolean;
  paused: boolean;
  due: number;
  sent: number;
  retried: number;
  dead: number;
  skipped: number;
}

export async function drainDealsOutbox(
  opts: { limit?: number; now?: Date; env?: Env; db?: Pick<PrismaClient, "outboxMessage">; fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<DealsDrainResult> {
  const env = opts.env ?? process.env;
  const db = opts.db ?? prisma;
  const now = opts.now ?? new Date();
  const result: DealsDrainResult = { configured: true, paused: false, due: 0, sent: 0, retried: 0, dead: 0, skipped: 0 };
  const cfg = dealsConfig(env);
  if (!cfg) return { ...result, configured: false };
  // Held, not lost: rows stay PENDING with their attempts untouched.
  if (await isPaused()) return { ...result, paused: true };

  const rows = await db.outboxMessage.findMany({
    where: { kind: { in: DEAL_KINDS }, status: "PENDING", nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: Math.min(Math.max(opts.limit ?? 10, 1), 50),
  });
  result.due = rows.length;
  const post = opts.fetch ?? fetch;

  for (const row of rows) {
    const asRead = { id: row.id, status: "PENDING", attempts: row.attempts, nextAttemptAt: row.nextAttemptAt };
    if (row.attempts >= row.maxAttempts) {
      const { count } = await db.outboxMessage.updateMany({ where: asRead, data: { status: "DEAD", lastError: row.lastError ?? "No attempt left." } });
      if (count === 1) result.dead++;
      else result.skipped++;
      continue;
    }
    const attempts = row.attempts + 1;
    const claimed = await db.outboxMessage.updateMany({ where: asRead, data: { attempts, nextAttemptAt: new Date(now.getTime() + CLAIM_LEASE_MS) } });
    if (claimed.count !== 1) {
      result.skipped++;
      continue;
    }

    let failure: string | null = null;
    try {
      const path = row.kind === DEAL_PENDING_KIND ? "deals/pending" : "deals/decision";
      const res = await post(`${cfg.base}/${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json", "Idempotency-Key": row.dedupeKey.slice(0, 200) },
        body: row.payload,
        redirect: "error",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
      if (!res.ok) failure = `The deals webhook answered ${res.status}.`;
    } catch (error) {
      failure = redactError(error);
    }

    if (failure === null) {
      await db.outboxMessage.update({ where: { id: row.id }, data: { status: "SENT", sentAt: now, lastError: null } });
      result.sent++;
    } else if (attempts >= row.maxAttempts) {
      await db.outboxMessage.update({ where: { id: row.id }, data: { status: "DEAD", lastError: failure } });
      result.dead++;
      console.error("[deals] given up, outbox row:", row.id);
    } else {
      await db.outboxMessage.update({ where: { id: row.id }, data: { nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), lastError: failure } });
      result.retried++;
    }
  }
  return result;
}

/**
 * Drain once the response is on its way (best effort: the cron retries). A
 * decline waits out the undo window, so the cron or a later click posts it.
 */
export function scheduleDealsDrain(limit = 5): void {
  const task = async () => {
    try {
      await drainDealsOutbox({ limit });
    } catch (error) {
      console.error("[deals] drain failed:", error instanceof Error ? error.name : "error");
    }
  };
  try {
    after(task);
  } catch {
    void task();
  }
}
