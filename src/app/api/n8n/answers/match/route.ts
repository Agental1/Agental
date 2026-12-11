import { z } from "zod";
import { readCappedJson } from "@/lib/n8n/body";
import { n8nAuth } from "@/lib/n8n/casting";
import { isPaused } from "@/lib/app-settings";
import { routeAnswer } from "@/lib/answers/router";
import { activeStaffScripts } from "@/lib/answers/scripts";
import { ANSWER_AUDIENCES } from "@/domain/answers-format";

export const dynamic = "force-dynamic";

const MatchInput = z.object({
  text: z.string().trim().min(1).max(8000),
  audience: z.enum(ANSWER_AUDIENCES),
  locale: z.string().trim().min(2).max(10).regex(/^[A-Za-z]{2}(?:[-_][A-Za-z0-9]{2,8})?$/).catch("en"),
});

/**
 * POST /api/n8n/answers/match (round 13, group 2): the Direct Replies and
 * Casting email workflows ask the answer router before paying for a model.
 * Same bearer secret and pause switch as the other n8n routes; 404 when unset.
 *
 * No person's data is used: scripts that need one (searches left, plan name)
 * are ineligible here. Answers:
 *   { level: 1, scriptId, text, link, tone }   send the scripted text (after staff approval as usual)
 *   { level: 2, scriptId, text, link, tone }   draft with a model; text is the approved
 *                                              reference (or the text to translate), may be null
 *   { level: 3, scriptId: null, text: null }   sensitive: a person answers
 */
export async function POST(req: Request) {
  const auth = n8nAuth(req.headers);
  const headers = { "Cache-Control": "no-store" };
  if (auth === "off") return new Response("Not found", { status: 404 });
  if (auth === "denied") return Response.json({ error: "unauthorized" }, { status: 401, headers });
  if (await isPaused()) return Response.json({ error: "paused" }, { status: 503, headers });
  const raw = await readCappedJson(req);
  if (raw.tooLarge) return Response.json({ error: "too_large" }, { status: 413, headers });
  const body = MatchInput.safeParse(raw.value);
  if (!body.success) return Response.json({ error: "invalid_request" }, { status: 400, headers });
  const { text, audience, locale } = body.data;
  const r = routeAnswer({ text, audience, locale, context: null, dbScripts: await activeStaffScripts(audience) });
  // Level 3 by email: a person writes the whole reply (the handoff script speaks of Messages).
  if (r.level === 3) return Response.json({ level: 3, scriptId: null, text: null, link: null, tone: null, translate: false, reason: r.reason }, { headers });
  return Response.json(
    {
      level: r.level,
      scriptId: r.scriptId ?? null,
      text: r.text ?? null,
      link: r.link ?? null,
      tone: r.tone ?? (audience === "casting" ? "formal" : "warm"),
      translate: r.translate ?? false,
      reason: r.reason,
    },
    { headers }
  );
}
