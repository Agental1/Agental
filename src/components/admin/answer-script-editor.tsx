"use client";

import { useActionState, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ActionErrorMessage } from "@/components/app/action-error";
import { ANSWER_TOKENS } from "@/domain/answers-format";
import { saveAnswerScript, setAnswerScriptActive, type AnswerScriptState } from "@/app/actions/answer-scripts";

/**
 * Round 13, group 2: the script editor in Admin > Answers. Prefilled from a
 * question ("Turn into a script"): the question as trigger and the AI answer
 * as draft. Save stays off until the answer is edited; the server checks too.
 */
export function AnswerScriptEditor({
  initial,
  buttonLabel,
}: {
  initial: { id?: string; audience?: "talent" | "casting"; triggers?: string; answer?: string; link?: string; draft?: string };
  buttonLabel: string;
}) {
  const t = useTranslations("app.admin.answers");
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState(initial.answer ?? "");
  const [state, action, pending] = useActionState<AnswerScriptState, FormData>(saveAnswerScript, undefined);
  const draft = initial.draft ?? "";
  const unchanged = !!draft && answer.replace(/\s+/g, " ").trim() === draft.replace(/\s+/g, " ").trim();
  const uid = (initial.id ?? draft.slice(0, 12)).replace(/[^a-z0-9]/gi, "") || "new";

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        {buttonLabel}
      </Button>
    );
  }
  return (
    <form action={action} className="grid gap-3 rounded-sedan border border-border bg-surface p-4">
      <input type="hidden" name="draft" value={draft} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`as-id-${uid}`}>{t("fieldId")}</Label>
          <Input id={`as-id-${uid}`} name="id" defaultValue={initial.id ?? "talent-"} maxLength={80} required readOnly={!!initial.id && !draft} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`as-aud-${uid}`}>{t("fieldAudience")}</Label>
          <select id={`as-aud-${uid}`} name="audience" defaultValue={initial.audience ?? "talent"} className="h-10 w-full rounded-sedan border border-border bg-surface px-2 text-sm">
            <option value="talent">{t("audienceTalent")}</option>
            <option value="casting">{t("audienceCasting")}</option>
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`as-tr-${uid}`}>{t("fieldTriggers")}</Label>
        <textarea id={`as-tr-${uid}`} name="triggers" defaultValue={initial.triggers ?? ""} rows={3} maxLength={4000} required className="w-full rounded-sedan border border-border bg-surface px-3 py-2 text-sm" />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`as-an-${uid}`}>{t("fieldAnswer")}</Label>
        <textarea id={`as-an-${uid}`} name="answer" value={answer} onChange={(e) => setAnswer(e.target.value)} rows={4} maxLength={900} required className="w-full rounded-sedan border border-border bg-surface px-3 py-2 text-sm" />
        <p className="text-xs text-fg-muted">{t("answerHint", { tokens: ANSWER_TOKENS.map((k) => `{${k}}`).join(", ") })}</p>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`as-ln-${uid}`}>{t("fieldLink")}</Label>
        <Input id={`as-ln-${uid}`} name="link" defaultValue={initial.link ?? ""} maxLength={200} placeholder="applications" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending} disabled={unchanged}>
          {t("save")}
        </Button>
        {unchanged && <span className="text-xs text-fg-muted">{t("editFirst")}</span>}
        {state?.ok && <span className="text-sm text-success">{t("saved")}</span>}
      </div>
      <ActionErrorMessage error={state?.error} />
    </form>
  );
}

export function AnswerScriptToggle({ id, active }: { id: string; active: boolean }) {
  const t = useTranslations("app.admin.answers");
  const [pending, start] = useTransition();
  return (
    <Button variant="outline" size="sm" loading={pending} onClick={() => start(async () => void (await setAnswerScriptActive(id, !active)))}>
      {active ? t("turnOff") : t("turnOn")}
    </Button>
  );
}
