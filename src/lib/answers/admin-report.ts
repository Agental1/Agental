import { prisma } from "@/lib/db";
import { normalizeQuestion } from "./router";

/**
 * Round 13, group 2: Admin > Answers. How the agent's replies were answered
 * over 30 days, and the questions that most often needed the AI or a person.
 * Only question text is read, never who asked: no name, no email, no user id
 * leaves this function, and addresses or numbers typed in a question are masked.
 */
export const REPORT_DAYS = 30;
const SCAN_LIMIT = 2000;

export interface QuestionGroup {
  question: string;
  count: number;
  lastSeen: Date;
  /** Level 2 or 3, the most frequent. */
  level: number;
  /** The latest agent reply to it, as the draft for a new script. */
  draft: string;
}

/** Emails, phone numbers and links typed in a question are masked before they are shown. */
export function maskPersonal(text: string): string {
  return text
    .replace(/\S+@\S+\.\S+/g, "[email]")
    .replace(/https?:\/\/\S+|www\.\S+/gi, "[link]")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, "[number]");
}

export async function answersReport(now = new Date()) {
  const since = new Date(now.getTime() - REPORT_DAYS * 86_400_000);
  const levels = await prisma.message.groupBy({
    by: ["answerLevel"],
    where: { fromAgent: true, createdAt: { gte: since }, answerLevel: { not: null } },
    _count: { _all: true },
  });
  const counts = { 1: 0, 2: 0, 3: 0 } as Record<1 | 2 | 3, number>;
  for (const l of levels) if (l.answerLevel === 1 || l.answerLevel === 2 || l.answerLevel === 3) counts[l.answerLevel] = l._count._all;

  // The agent's reply carries clientKey "agent-<question id>": the question is found from it.
  const replies = await prisma.message.findMany({
    where: { fromAgent: true, createdAt: { gte: since }, answerLevel: { in: [2, 3] }, clientKey: { startsWith: "agent-" } },
    orderBy: { createdAt: "desc" },
    take: SCAN_LIMIT,
    select: { clientKey: true, body: true, answerLevel: true, createdAt: true },
  });
  const questionIds = replies.map((r) => r.clientKey!.slice("agent-".length));
  const questions = await prisma.message.findMany({
    where: { id: { in: questionIds }, fromAgent: false, fromTeam: false },
    select: { id: true, body: true },
  });
  const byId = new Map(questions.map((q) => [q.id, q.body]));

  const groups = new Map<string, QuestionGroup & { levels: Record<number, number> }>();
  for (const r of replies) {
    const body = byId.get(r.clientKey!.slice("agent-".length));
    if (!body) continue;
    const key = normalizeQuestion(maskPersonal(body));
    if (!key) continue;
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      g.levels[r.answerLevel!] = (g.levels[r.answerLevel!] ?? 0) + 1;
    } else {
      // Replies come newest first: the first one seen is the latest.
      groups.set(key, { question: key, count: 1, lastSeen: r.createdAt, level: r.answerLevel!, draft: maskPersonal(r.body), levels: { [r.answerLevel!]: 1 } });
    }
  }
  const top = [...groups.values()]
    .map(({ levels, ...g }) => ({ ...g, level: (levels[3] ?? 0) > (levels[2] ?? 0) ? 3 : 2 }))
    .sort((a, b) => b.count - a.count || b.lastSeen.getTime() - a.lastSeen.getTime())
    .slice(0, 25);

  const scripts = await prisma.answerScript.findMany({
    orderBy: { updatedAt: "desc" },
    take: 200,
    select: { id: true, audience: true, triggers: true, answer: true, link: true, active: true, updatedAt: true },
  });
  return { counts, top, scripts };
}
