import { prisma } from "@/lib/db";
import { validateEntries, type AnswerAudience, type AnswerEntry } from "@/domain/answers-format";

/**
 * Round 13, group 2: the staff scripts (AnswerScript rows) as router entries.
 * A row that would be unsafe to serve (unknown token or link, a typed figure)
 * is left out. A database error returns no rows: the file scripts still work.
 */
export function triggersOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string" && t.trim() !== "").map((t) => t.trim()) : [];
}

export async function activeStaffScripts(audience: AnswerAudience): Promise<AnswerEntry[]> {
  try {
    const rows = await prisma.answerScript.findMany({
      where: { active: true, audience },
      orderBy: { updatedAt: "desc" },
      take: 500,
      select: { id: true, audience: true, triggers: true, answer: true, link: true },
    });
    const entries: AnswerEntry[] = rows
      .map((r) => ({
        id: r.id,
        audience: r.audience as AnswerAudience,
        triggers: triggersOf(r.triggers),
        answer: r.answer,
        translations: {},
        link: r.link,
        tone: r.audience === "casting" ? "formal" : "warm",
      }))
      .filter((e) => e.triggers.length > 0 && e.answer.trim() !== "");
    return entries.filter((e) => validateEntries([e]).length === 0);
  } catch (error) {
    console.error("[answers] staff scripts unavailable", error instanceof Error ? error.name : "error");
    return [];
  }
}
