import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { isPaused } from "@/lib/app-settings";
import { postMessage } from "@/lib/messages";
import { toLocale } from "@/i18n/routing";
import { redactError } from "./outbox";
import enApp from "../../../messages/en/app.json";
import frApp from "../../../messages/fr/app.json";
import esApp from "../../../messages/es/app.json";
import zhApp from "../../../messages/zh/app.json";
import itApp from "../../../messages/it/app.json";
import ptApp from "../../../messages/pt/app.json";
import jaApp from "../../../messages/ja/app.json";
import koApp from "../../../messages/ko/app.json";

/**
 * Round 13, group 1b: a Limelight request reaches the performer's agent.
 *
 * When a request's email address belongs to a performer's account, the
 * agent leaves a message in that performer's Messages thread (fromAgent),
 * in addition to the team alert email, which is unchanged. Anyone can
 * type anyone's address into the public form, so the message holds only the
 * reference and our own fixed text: never anything from the form (what they
 * asked, a link, an email address, a phone number).
 *
 * Off unless LIMELIGHT_AGENT_MESSAGES=1. Held while the pause switch is on.
 * One message per lead: an OutboxMessage row with a unique key is the claim,
 * written before the message and removed again if the message fails, so a
 * retry or a second drain never posts twice.
 */

export const AGENT_NOTICE_KIND = "limelight.lead.agent_message";
export const agentNoticeDedupeKey = (leadId: string) => `${AGENT_NOTICE_KIND}:${leadId}`;

/** Requests older than this are not announced late. */
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type Env = Record<string, string | undefined>;
export const agentNoticeEnabled = (env: Env = process.env) => (env.LIMELIGHT_AGENT_MESSAGES ?? "").trim() === "1";

const ALL = { en: enApp, fr: frApp, es: esApp, zh: zhApp, it: itApp, pt: ptApp, ja: jaApp, ko: koApp } as const;
type Strings = (typeof enApp)["emails"]["limelightAgent"];
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? "");

/** The reference (made by the server) and our own words: nothing typed into the public form. */
export function agentNoticeText(lead: { reference: string }, locale: string): { subject: string; body: string } {
  const s = (ALL[toLocale(locale)] ?? ALL.en).emails.limelightAgent as Strings;
  return { subject: s.subject, body: fill(s.intro, { reference: lead.reference }) };
}

type Db = Pick<PrismaClient, "limelightLead" | "user" | "thread" | "message" | "outboxMessage">;

export interface AgentNoticeResult {
  enabled: boolean;
  paused: boolean;
  posted: number;
  skipped: number;
  failed: number;
}

export async function drainAgentNotices(
  opts: { limit?: number; now?: Date; env?: Env; db?: Db } = {}
): Promise<AgentNoticeResult> {
  const out: AgentNoticeResult = { enabled: true, paused: false, posted: 0, skipped: 0, failed: 0 };
  if (!agentNoticeEnabled(opts.env ?? process.env)) return { ...out, enabled: false };
  if (await isPaused()) return { ...out, paused: true };
  const db = opts.db ?? prisma;
  const now = opts.now ?? new Date();

  const leads = await db.limelightLead.findMany({
    where: { firstSeenAt: { gte: new Date(now.getTime() - WINDOW_MS) } },
    orderBy: { firstSeenAt: "desc" },
    take: Math.min(Math.max(opts.limit ?? 20, 1), 100),
  });

  for (const lead of leads) {
    const key = agentNoticeDedupeKey(lead.id);
    try {
      const done = await db.outboxMessage.findUnique({ where: { dedupeKey: key }, select: { id: true } });
      if (done) continue;
      const user = await db.user.findFirst({
        where: { email: { equals: lead.email, mode: "insensitive" }, deletedAt: null, kind: "TALENT" },
        select: { id: true, locale: true },
      });
      if (!user) {
        out.skipped++;
        continue;
      }
      // The claim. A unique violation means another drain holds this lead.
      try {
        await db.outboxMessage.create({
          data: { kind: AGENT_NOTICE_KIND, dedupeKey: key, payload: JSON.stringify({ leadId: lead.id }), status: "SENT", sentAt: now },
        });
      } catch (error) {
        if ((error as { code?: string })?.code === "P2002") continue;
        throw error;
      }
      try {
        const text = agentNoticeText({ reference: lead.reference }, user.locale);
        let thread = await db.thread.findFirst({
          where: { userId: user.id, kind: "TEAM", hiddenForUserAt: null, subject: text.subject },
          select: { id: true },
        });
        if (!thread) {
          thread = await db.thread.create({
            data: { userId: user.id, kind: "TEAM", subject: text.subject, lastMessageAt: now },
            select: { id: true },
          });
        }
        const posted = await postMessage(db, {
          threadId: thread.id,
          senderId: null,
          fromTeam: false,
          fromAgent: true,
          body: text.body,
          clientKey: key,
          now,
        });
        if (!posted) throw new Error("message refused");
        out.posted++;
      } catch (error) {
        // Give the claim back so the next drain tries again.
        await db.outboxMessage.deleteMany({ where: { dedupeKey: key } }).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      out.failed++;
      console.error("[limelight] agent message not posted, lead:", lead.id, redactError(error));
    }
  }
  return out;
}
