import { askN8nSupport, n8nSupportConfig } from "@/lib/n8n/support";
import en from "../../../messages/en/talents.json";
import fr from "../../../messages/fr/talents.json";
import es from "../../../messages/es/talents.json";
import zh from "../../../messages/zh/talents.json";
import it from "../../../messages/it/talents.json";
import pt from "../../../messages/pt/talents.json";
import ja from "../../../messages/ja/talents.json";
import ko from "../../../messages/ko/talents.json";
import { toLocale, type Locale } from "@/i18n/routing";
import {
  answerByRules,
  type AssistantAnswer,
  type AssistantContext,
  type AssistantStrings,
  type MessageTopic,
} from "@/domain/assistant";
import { buildAssistantContext } from "./context";
import { prisma } from "@/lib/db";
import { scrubText, type ScrubNames } from "./scrub";
import type { HistoryTurn } from "./history";
import { askModel, clip, assistantDailyLimit, assistantModelEnabled, assistantMonthlyBudgetUsd, HAIKU_PRICE, assistantModel, translateApproved } from "./model";
import { routeAnswer, type AnswerLevel, type AnswerTokenValues } from "@/lib/answers/router";
import { activeStaffScripts } from "@/lib/answers/scripts";
import { workflowMode } from "@/domain/workflow/eligibility";
import { isPaused } from "@/lib/app-settings";

/**
 * Answer a performer's message as the Agental assistant: the model when it is
 * switched on, otherwise (or when it fails) the rule-based answer. Either way
 * the answer says when a person has to take over.
 */
const ALL = { en, fr, es, zh, it, pt, ja, ko } as const;
type Raw = (typeof en)["space"]["assistant"];

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ""));
}

export function assistantStrings(locale: Locale): { s: AssistantStrings; raw: Raw; planNames: string[] } {
  const pack = ALL[locale] ?? ALL.en;
  const raw = pack.space.assistant as Raw;
  const statuses = pack.space.candidatures.status as Record<string, string>;
  const gaps = pack.space.dashboard.missing as Record<string, string>;
  const s: AssistantStrings = {
    greeting: (name) => (name ? fill(raw.greeting, { name }) : raw.greetingAnon),
    profileStatus: (percent, next) =>
      next ? fill(raw.profileStatus, { percent, next }) : fill(raw.profileStatusNoNext, { percent }),
    profileComplete: raw.profileComplete,
    missing: (key) => gaps[key] ?? key,
    noApplications: raw.noApplications,
    applicationsIntro: (count) => fill(raw.applicationsIntro, { count }),
    applicationLine: (title, status) => fill(raw.applicationLine, { title, status: statuses[status] ?? status }),
    searches: (count) => fill(raw.searches, { count }),
    plan: (planName) => fill(raw.plan, { plan: planName }),
    handoff: raw.handoff,
  };
  const planNames = (pack.pricing.plans as { name: string }[]).map((p) => p.name);
  return { s, raw, planNames };
}

const PLAN_INDEX = { FREE: 0, PRO: 1, PREMIUM: 2, ULTIMATE: 3 } as const;

/** Test accounts only, and under the assistant's daily cap. */
async function n8nSupportAllowed(userId: string): Promise<boolean> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { accountStatus: true } });
  if (u?.accountStatus !== "TEST") return false;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const today = await prisma.message.count({
    where: { fromAgent: true, createdAt: { gte: since }, thread: { userId, kind: "TEAM" } },
  });
  const plan = (await prisma.subscription.findUnique({ where: { subjectId: userId }, select: { plan: true } }))?.plan;
  return today < assistantDailyLimit(plan === "PRO" || plan === "PREMIUM" || plan === "ULTIMATE" ? plan : "FREE");
}

/** Model replies to this performer in the last 24 hours (rules answers and notes do not count). */
async function repliesToday(userId: string) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const mine = await prisma.message.findMany({ where: { senderId: userId, createdAt: { gte: since } }, select: { id: true }, take: 500 });
  if (mine.length === 0) return 0;
  return prisma.aiUsage.count({ where: { kind: "assistant.reply", ref: { in: mine.map((m) => m.id) } } });
}

/** What the assistant's model calls cost this calendar month (UTC), in micro-dollars. */
async function spentThisMonthMicro(now = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const r = await prisma.aiUsage.aggregate({ where: { kind: "assistant.reply", createdAt: { gte: start } }, _sum: { costMicroUsd: true } });
  return r._sum.costMicroUsd ?? 0;
}

/** Round 9: the cost of one reply, once per performer message. Never blocks the answer. */
async function recordReplyUsage(ref: string | undefined, usage: { inputTokens: number; outputTokens: number } | undefined) {
  if (!ref || !usage) return;
  const cost = usage.inputTokens * HAIKU_PRICE.inputPerToken + usage.outputTokens * HAIKU_PRICE.outputPerToken;
  await prisma.aiUsage
    .createMany({
      data: [{ provider: "anthropic", kind: "assistant.reply", ref, model: assistantModel(), inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, requests: 1, costMicroUsd: Math.round(cost * 1e6) }],
      skipDuplicates: true,
    })
    .catch((e) => console.error("[assistant] usage not recorded", e instanceof Error ? e.name : "error"));
}

/**
 * Round 9: who gets the model. In test mode (WORKFLOW_MODE not "live") only
 * Test accounts, like the agents; in live mode everyone but spam, revoked or
 * deleted accounts. Everyone else gets the rule-based answers.
 */
async function modelAllowedFor(userId: string): Promise<boolean> {
  // Round 9: the pause switch sends everyone to the rule-based answers.
  if (await isPaused()) return false;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { accountStatus: true, deletedAt: true } });
  if (!u || u.deletedAt) return false;
  if (workflowMode() !== "live") return u.accountStatus === "TEST";
  return !["SPAM", "REVOKED"].includes(u.accountStatus);
}

/** Round 13: what the router may fill into a script, from the whitelisted context only. */
export function tokenValuesOf(ctx: AssistantContext, planName: string, locale: string, now = new Date()): AnswerTokenValues {
  const reset = ctx.searches?.resetInDays;
  return {
    name: ctx.name || null,
    agentName: ctx.agent?.name ?? null,
    planName,
    searchesLeft: ctx.searches?.remaining ?? null,
    searchesLimit: ctx.searches?.limit ?? null,
    resetDate:
      reset === null || reset === undefined
        ? null
        : new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(now.getTime() + reset * 86_400_000)),
    profilePercent: ctx.profile?.completeness ?? null,
  };
}

export interface RoutedAnswer extends AssistantAnswer {
  ctx: AssistantContext;
  /** Round 13: 1 scripted, 2 AI (or the rules fallback), 3 a person. */
  level: AnswerLevel;
  scriptId: string | null;
  reason: string;
}

/**
 * Round 13: a script is routed with {name} and {agentName} still in place.
 * The names the performer typed are put in after the model call, so they never
 * reach a prompt as the team's own text.
 */
const NAME_TOKENS = ["name", "agentName"] as const;
function holdNames(values: AnswerTokenValues): AnswerTokenValues {
  const held = { ...values };
  for (const t of NAME_TOKENS) if (held[t]) held[t] = `{${t}}`;
  return held;
}
function putNames(text: string, values: AnswerTokenValues): string {
  return text.replace(/\{(name|agentName)\}/g, (whole, t: (typeof NAME_TOKENS)[number]) => values[t] || whole);
}

/** The performer's legal names, only to take them out of what a model reads. */
async function namesToMask(userId: string, stageFirstName: string): Promise<ScrubNames> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, artistProfile: { select: { legalName: true, legalFirstName: true, legalLastName: true } } },
  });
  const p = u?.artistProfile;
  return { names: [u?.name, p?.legalName, p?.legalFirstName, p?.legalLastName], keep: stageFirstName };
}

const withLink = (text: string, link?: string) => (link ? `${text}\n${link}` : text);

/**
 * Round 13 (answer router, docs/ASSISTANT.md): a script first, the model when
 * it is harder, a person when it matters. The n8n support path for Test
 * accounts (staging) keeps its behaviour and only logs its level.
 */
export async function answerMessage(input: {
  userId: string;
  topic: MessageTopic;
  question: string;
  locale: string;
  history: HistoryTurn[];
  /** The performer's message id: one n8n request per message. */
  requestId?: string;
}): Promise<RoutedAnswer> {
  const locale = toLocale(input.locale);
  const ctx = await buildAssistantContext(input.userId, input.topic, locale);
  const { s, raw, planNames } = assistantStrings(locale);
  const planName = planNames[PLAN_INDEX[ctx.plan]] ?? ctx.plan;

  // Staging only: the n8n support entry answers (AGENTAL_FIND_STAGING=1),
  // for test accounts only, under the same daily cap as the model.
  if (input.requestId && n8nSupportConfig() && (await n8nSupportAllowed(input.userId)) && (await modelAllowedFor(input.userId))) {
    const n8n = await askN8nSupport({ requestId: input.requestId, question: scrubText(input.question, await namesToMask(input.userId, ctx.name)) });
    if (n8n) {
      const text = n8n.handoff ? `${clip(n8n.text)}\n${raw.handoff}` : clip(n8n.text);
      const level: AnswerLevel = n8n.handoff ? 3 : 2;
      console.info(`[answers] level=${level} reason=n8n-support`);
      return { text, handoff: n8n.handoff, source: "model", ctx, level, scriptId: null, reason: "n8n-support" };
    }
  }

  const values = tokenValuesOf(ctx, planName, locale);
  const route = routeAnswer({
    text: input.question,
    audience: "talent",
    locale,
    context: holdNames(values),
    dbScripts: await activeStaffScripts("talent"),
  });
  const scriptId = route.scriptId ?? null;

  if (route.level === 3) {
    const text = route.text ? withLink(putNames(route.text, values), route.link) : `${s.greeting(ctx.name)}\n${raw.handoff}`;
    return { text, handoff: true, source: "rules", ctx, level: 3, scriptId, reason: route.reason };
  }
  if (route.level === 1 && route.text) {
    return { text: withLink(putNames(route.text, values), route.link), handoff: false, source: "rules", ctx, level: 1, scriptId, reason: route.reason };
  }

  // Level 2: the model with the closest script as reference, or a translation of a confident script.
  let note: string | null = null;
  if (assistantModelEnabled() && (await modelAllowedFor(input.userId))) {
    // Caps (round 9): replies per performer per day by plan, and a monthly
    // budget for everyone. Past either, the rule-based answer with a short note.
    if ((await repliesToday(input.userId)) >= assistantDailyLimit(ctx.plan)) note = raw.limitToday;
    else if ((await spentThisMonthMicro()) >= assistantMonthlyBudgetUsd() * 1e6) note = raw.limitMonth;
    else {
      try {
        if (route.translate && route.text) {
          const res = await translateApproved({ text: route.text, locale, tone: route.tone });
          await recordReplyUsage(input.requestId, res.usage);
          return { text: withLink(putNames(res.reply, values), route.link), handoff: false, source: "model", ctx, level: 2, scriptId, reason: "translated-script" };
        }
        const reference = route.text && route.scriptId ? { text: route.text, tone: route.tone } : undefined;
        const res = await askModel({ ctx, question: input.question, history: input.history, reference, mask: await namesToMask(input.userId, ctx.name) });
        await recordReplyUsage(input.requestId, res.usage);
        const replyText = putNames(res.reply, values);
        const text = res.needsHuman ? `${replyText}\n${raw.handoff}` : replyText;
        return {
          text,
          handoff: res.needsHuman,
          source: "model",
          ctx,
          level: res.needsHuman ? 3 : 2,
          scriptId,
          reason: res.needsHuman ? "model-handoff" : `model:${route.reason}`,
        };
      } catch (error) {
        await recordReplyUsage(input.requestId, (error as { usage?: { inputTokens: number; outputTokens: number } }).usage);
        console.error("[assistant] model failed, rules used", error instanceof Error ? error.name : "error");
      }
    }
  }
  // No model, capped or failed. A confident script waiting for its translation
  // is still the approved answer: it goes out in English rather than a guess.
  if (route.translate && route.text) {
    const script = putNames(route.text, values);
    const text = withLink(note ? `${note}\n${script}` : script, route.link);
    return { text, handoff: false, source: "rules", ctx, level: 1, scriptId, reason: "script-untranslated" };
  }
  const rules = answerByRules(input.question, ctx, s, planName);
  return {
    ...rules,
    text: note ? `${note}\n${rules.text}` : rules.text,
    ctx,
    level: rules.handoff ? 3 : 2,
    scriptId: null,
    reason: `rules:${note ? "capped" : route.reason}`,
  };
}
