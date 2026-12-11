"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { currentAdminId } from "@/lib/limelight/admin";
import { err, type ActionError } from "@/domain/action-result";
import { ANSWER_AUDIENCES, validateEntries, type AnswerEntry } from "@/domain/answers-format";
import { FILE_SCRIPTS } from "@/domain/answers.generated";
import { INSTRUCTIONS_SCRIPT_ID } from "@/lib/answers/router";

/**
 * Round 13, group 2: staff scripts in Admin > Answers. Admins only (with their
 * second factor), audited. A script made from a question is saved only once a
 * staff member has edited the AI's draft: the server compares with the draft.
 */
const ScriptInput = z.object({
  id: z.string().trim().regex(/^(?:talent|casting)(?:-[a-z0-9]+)+$/, "errors.invalidInput").max(80),
  audience: z.enum(ANSWER_AUDIENCES),
  triggers: z
    .string()
    .max(4000)
    .transform((v) => v.split(/\r?\n/).map((t) => t.replace(/^\s*-\s*/, "").trim()).filter(Boolean))
    .pipe(z.array(z.string().max(200)).min(1, "errors.invalidInput").max(40)),
  answer: z.string().trim().min(1, "errors.invalidInput").max(900),
  link: z.string().trim().max(200).optional().default(""),
  /** The AI answer the editor was prefilled with, when made from a question. */
  draft: z.string().max(4000).optional().default(""),
});

export type AnswerScriptState = { ok?: boolean; id?: string; error?: ActionError } | undefined;

export async function saveAnswerScript(_prev: AnswerScriptState, form: FormData): Promise<AnswerScriptState> {
  const adminId = await currentAdminId();
  if (!adminId) return { error: err("errors.forbidden") };
  const parsed = ScriptInput.safeParse({
    id: form.get("id"),
    audience: form.get("audience"),
    triggers: form.get("triggers") ?? "",
    answer: form.get("answer"),
    link: form.get("link") ?? "",
    draft: form.get("draft") ?? "",
  });
  if (!parsed.success) return { error: err("errors.invalidInput") };
  const d = parsed.data;
  if (!d.id.startsWith(`${d.audience}-`) || d.id === INSTRUCTIONS_SCRIPT_ID) return { error: err("errors.invalidInput") };
  // Saved only after a staff edit: the AI's words never become a script as they are.
  if (d.draft && d.draft.replace(/\s+/g, " ").trim() === d.answer.replace(/\s+/g, " ").trim()) {
    return { error: err("errors.answerNeedsEdit") };
  }
  const entry: AnswerEntry = { id: d.id, audience: d.audience, triggers: d.triggers, answer: d.answer, translations: {}, link: d.link || null, tone: null };
  if (validateEntries([entry]).length > 0) return { error: err("errors.invalidInput") };

  const before = await prisma.answerScript.findUnique({ where: { id: d.id }, select: { answer: true, triggers: true, link: true, active: true } });
  await prisma.answerScript.upsert({
    where: { id: d.id },
    create: { id: d.id, audience: d.audience, triggers: d.triggers, answer: d.answer, link: d.link || null, createdBy: adminId },
    update: { audience: d.audience, triggers: d.triggers, answer: d.answer, link: d.link || null },
  });
  await audit({
    actorUserId: adminId,
    action: before ? "admin.answerScript.update" : "admin.answerScript.create",
    resourceType: "AnswerScript",
    resourceId: d.id,
    before: before ?? undefined,
    after: { answer: d.answer, triggers: d.triggers, link: d.link || null, fromQuestion: !!d.draft, overridesFile: FILE_SCRIPTS.some((f) => f.id === d.id) },
  });
  revalidatePath("/[locale]/admin/scripts", "page");
  return { ok: true, id: d.id };
}

/** Turn a staff script off or on. Nothing is deleted. */
export async function setAnswerScriptActive(id: string, active: boolean): Promise<{ ok: boolean; error?: ActionError }> {
  const adminId = await currentAdminId();
  if (!adminId) return { ok: false, error: err("errors.forbidden") };
  if (typeof id !== "string" || id.length > 80) return { ok: false, error: err("errors.notFound") };
  const res = await prisma.answerScript.updateMany({ where: { id }, data: { active: !!active } });
  if (res.count === 0) return { ok: false, error: err("errors.notFound") };
  await audit({ actorUserId: adminId, action: active ? "admin.answerScript.activate" : "admin.answerScript.deactivate", resourceType: "AnswerScript", resourceId: id });
  revalidatePath("/[locale]/admin/scripts", "page");
  return { ok: true };
}
