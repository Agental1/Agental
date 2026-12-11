"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { cancelPendingDecline, enqueueDealDecision, scheduleDealsDrain } from "@/lib/n8n/deals";
import { err, type ActionError } from "@/domain/action-result";
import {
  Answers,
  EDITABLE_STATUSES,
  missingParts,
  readSubmission,
} from "@/domain/application-response";

export type ResponseResult = { ok: true } | { ok: false; error: ActionError };

const Id = z.string().min(1).max(64);

function revalidate(draftId: string) {
  revalidatePath("/[locale]/talents/(space)/app/candidatures", "page");
  revalidatePath(`/[locale]/talents/(space)/app/candidatures/${draftId}`, "page");
  revalidatePath("/[locale]/admin/recherches", "page");
}

/** The signed-in performer's own draft, still editable, with what the role asks. */
async function ownDraft(draftId: unknown) {
  const id = Id.safeParse(draftId);
  if (!id.success) return { error: err("errors.invalidInput") } as const;
  const session = await auth();
  if (!session?.user?.id || session.user.kind !== "TALENT") return { error: err("errors.unauthorized") } as const;
  const draft = await prisma.applicationDraft.findFirst({
    where: { id: id.data, profile: { userId: session.user.id } },
    select: {
      id: true,
      status: true,
      profileId: true,
      answers: true,
      brief: { select: { submission: true } },
      media: { select: { slot: true } },
    },
  });
  if (!draft) return { error: err("errors.notFound") } as const;
  return { draft, userId: session.user.id } as const;
}

const editable = (status: string) => (EDITABLE_STATUSES as readonly string[]).includes(status);

/** "Accept": the performer takes the role on and opens the response form. */
export async function acceptRole(draftId: unknown): Promise<ResponseResult> {
  const own = await ownDraft(draftId);
  if ("error" in own) return { ok: false, error: own.error! };
  if (!editable(own.draft.status)) return { ok: false, error: err("errors.invalidInput") };
  const { count } = await prisma.applicationDraft.updateMany({
    // An expired or withdrawn role cannot be taken on.
    where: { id: own.draft.id, status: { in: ["DRAFT", "NEEDS_INFO"] }, brief: { status: "ACTIVE" } },
    data: { status: "ACCEPTED", acceptedAt: new Date() },
  });
  if (count !== 1) return { ok: false, error: err("errors.invalidInput") };
  // Round 13: tell the n8n deals webhook (off unless configured; never blocks the click).
  if (await enqueueDealDecision({ dealId: own.draft.id, profileId: own.draft.profileId, decision: "accept" })) scheduleDealsDrain();
  await audit({ actorUserId: own.userId, action: "application.accept", resourceType: "ApplicationDraft", resourceId: own.draft.id });
  revalidate(own.draft.id);
  return { ok: true };
}

/** Save the answers as typed (a draft of the response). */
export async function saveAnswers(draftId: unknown, answers: unknown): Promise<ResponseResult> {
  const own = await ownDraft(draftId);
  if ("error" in own) return { ok: false, error: own.error! };
  if (own.draft.status !== "ACCEPTED") return { ok: false, error: err("errors.invalidInput") };
  const parsed = Answers.safeParse(answers);
  const expected = readSubmission(own.draft.brief.submission).questions.length;
  if (!parsed.success || parsed.data.length !== expected) return { ok: false, error: err("errors.invalidInput") };
  const { count } = await prisma.applicationDraft.updateMany({
    where: { id: own.draft.id, status: "ACCEPTED" },
    data: { answers: JSON.stringify(parsed.data) },
  });
  return count === 1 ? { ok: true } : { ok: false, error: err("errors.invalidInput") };
}

/**
 * Put one of the performer's own clips in a requested video slot: a clip just
 * recorded (saved in Reel & Self-tape) or one picked from there.
 */
export async function setSlotVideo(draftId: unknown, slot: unknown, mediaId: unknown): Promise<ResponseResult> {
  const own = await ownDraft(draftId);
  if ("error" in own) return { ok: false, error: own.error! };
  if (own.draft.status !== "ACCEPTED") return { ok: false, error: err("errors.invalidInput") };
  const videos = readSubmission(own.draft.brief.submission).videos.length;
  const s = z.number().int().min(0).max(videos - 1).safeParse(slot);
  const m = Id.safeParse(mediaId);
  if (!s.success || !m.success) return { ok: false, error: err("errors.invalidInput") };
  const media = await prisma.media.findFirst({
    where: { id: m.data, profileId: own.draft.profileId, type: { in: ["SELFTAPE", "VIDEO"] }, status: "READY" },
    select: { id: true },
  });
  if (!media) return { ok: false, error: err("errors.mediaNotFound") };
  const changed = await prisma.$transaction(async (tx) => {
    // Still open, checked inside the write: a response submitted a moment ago stays as sent.
    const open = await tx.applicationDraft.updateMany({ where: { id: own.draft.id, status: "ACCEPTED" }, data: { updatedAt: new Date() } });
    if (open.count !== 1) return false;
    await tx.draftMedia.deleteMany({ where: { draftId: own.draft.id, slot: s.data } });
    await tx.draftMedia.deleteMany({ where: { draftId: own.draft.id, mediaId: media.id } });
    await tx.draftMedia.create({ data: { draftId: own.draft.id, mediaId: media.id, slot: s.data } });
    return true;
  });
  if (!changed) return { ok: false, error: err("errors.invalidInput") };
  revalidate(own.draft.id);
  return { ok: true };
}

/**
 * "Submit": every question answered and every requested video given. The
 * response is then ready for the Agental team's review. Nothing is sent to a
 * casting site.
 */
export async function submitResponse(draftId: unknown, answers: unknown): Promise<ResponseResult> {
  const own = await ownDraft(draftId);
  if ("error" in own) return { ok: false, error: own.error! };
  if (own.draft.status !== "ACCEPTED") return { ok: false, error: err("errors.invalidInput") };
  const submission = readSubmission(own.draft.brief.submission);
  const parsed = Answers.safeParse(answers);
  if (!parsed.success || parsed.data.length !== submission.questions.length) {
    return { ok: false, error: err("errors.invalidInput") };
  }
  const filled = own.draft.media.map((m) => m.slot).filter((s): s is number => s !== null);
  if (missingParts(submission, parsed.data, filled).length > 0) {
    return { ok: false, error: err("errors.responseIncomplete") };
  }
  const { count } = await prisma.applicationDraft.updateMany({
    where: { id: own.draft.id, status: "ACCEPTED" },
    data: { answers: JSON.stringify(parsed.data), status: "SUBMITTED", submittedAt: new Date() },
  });
  if (count !== 1) return { ok: false, error: err("errors.invalidInput") };
  await audit({
    actorUserId: own.userId,
    action: "application.submit",
    resourceType: "ApplicationDraft",
    resourceId: own.draft.id,
    after: { answers: parsed.data.length, videos: filled.length },
  });
  revalidate(own.draft.id);
  return { ok: true };
}


/** How long "Undo" after Decline is honored on the server. */
const UNDO_DECLINE_MS = 60_000;

/**
 * Round 8b: "Decline" on a role found. Recorded at once (status DECLINED,
 * the decision and its time); the role leaves the list. Undo is possible for
 * a short while (`undoDeclineRole`).
 */
export async function declineRole(draftId: unknown): Promise<ResponseResult> {
  const own = await ownDraft(draftId);
  if ("error" in own) return { ok: false, error: own.error! };
  const { count } = await prisma.applicationDraft.updateMany({
    where: { id: own.draft.id, status: { in: ["DRAFT", "NEEDS_INFO"] } },
    data: { status: "DECLINED", reviewDecision: "decline", reviewedAt: new Date() },
  });
  if (count !== 1) return { ok: false, error: err("errors.invalidInput") };
  await audit({
    actorUserId: own.userId,
    action: "application.decline",
    resourceType: "ApplicationDraft",
    resourceId: own.draft.id,
    before: { status: own.draft.status },
  });
  await enqueueDealDecision({ dealId: own.draft.id, profileId: own.draft.profileId, decision: "decline" });
  revalidate(own.draft.id);
  return { ok: true };
}

/** Round 8b: "Undo" right after Decline puts the role back as it was. */
export async function undoDeclineRole(draftId: unknown): Promise<ResponseResult> {
  const id = Id.safeParse(draftId);
  if (!id.success) return { ok: false, error: err("errors.invalidInput") };
  const session = await auth();
  if (!session?.user?.id || session.user.kind !== "TALENT") return { ok: false, error: err("errors.unauthorized") };
  // The status before Decline, from its audit entry (DRAFT or NEEDS_INFO).
  const last = await prisma.auditLog.findFirst({
    where: { action: "application.decline", resourceType: "ApplicationDraft", resourceId: id.data, actorUserId: session.user.id },
    orderBy: { createdAt: "desc" },
    select: { before: true },
  });
  let previous: "DRAFT" | "NEEDS_INFO" = "DRAFT";
  try {
    if ((JSON.parse(last?.before ?? "{}") as { status?: string }).status === "NEEDS_INFO") previous = "NEEDS_INFO";
  } catch {
    previous = "DRAFT";
  }
  const { count } = await prisma.applicationDraft.updateMany({
    where: {
      id: id.data,
      profile: { userId: session.user.id },
      status: "DECLINED",
      reviewDecision: "decline",
      reviewedAt: { gte: new Date(Date.now() - UNDO_DECLINE_MS) },
    },
    // Back as it was: NEEDS_INFO keeps its decision; the reason was never touched.
    data:
      previous === "NEEDS_INFO"
        ? { status: "NEEDS_INFO", reviewDecision: "needs_info" }
        : { status: "DRAFT", reviewDecision: null, reviewedAt: null },
  });
  if (count !== 1) return { ok: false, error: err("errors.invalidInput") };
  await cancelPendingDecline(id.data);
  await audit({ actorUserId: session.user.id, action: "application.decline.undo", resourceType: "ApplicationDraft", resourceId: id.data });
  revalidate(id.data);
  return { ok: true };
}
