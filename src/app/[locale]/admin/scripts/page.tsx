import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations, setRequestLocale } from "next-intl/server";
import { toLocale } from "@/i18n/routing";
import { currentAdminId } from "@/lib/limelight/admin";
import { audit } from "@/lib/audit";
import { answersReport, REPORT_DAYS } from "@/lib/answers/admin-report";
import { triggersOf } from "@/lib/answers/scripts";
import { FILE_SCRIPTS } from "@/domain/answers.generated";
import { Table } from "@/components/admin/view-parts";
import { Badge } from "@/components/ui/badge";
import { AnswerScriptEditor, AnswerScriptToggle } from "@/components/admin/answer-script-editor";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const t = await getTranslations({ locale: toLocale((await params).locale), namespace: "app" });
  return { title: `Bang · ${t("admin.nav.answers")}`, robots: { index: false } };
}

/**
 * Round 13, group 2: Admin > Answers. Replies per level over 30 days, the
 * questions that most often needed the AI or a person (text only, never who
 * asked), and the staff scripts. Admins only, the visit is audited.
 */
export default async function AnswersPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = toLocale((await params).locale);
  setRequestLocale(locale);
  const adminId = await currentAdminId();
  if (!adminId) notFound();
  const t = await getTranslations({ locale, namespace: "app.admin.answers" });
  const format = await getFormatter({ locale });
  const [report] = await Promise.all([
    answersReport(),
    audit({ actorUserId: adminId, action: "admin.view.answers", resourceType: "AnswerScript", resourceId: "*" }),
  ]);
  const total = report.counts[1] + report.counts[2] + report.counts[3];
  const share = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  const tiles = ([1, 2, 3] as const).map((l) => ({ label: t(`level${l}`), value: report.counts[l], sub: t("share", { percent: share(report.counts[l]) }) }));

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-medium">{t("title")}</h1>
        <p className="max-w-3xl text-fg-muted">{t("subtitle", { days: REPORT_DAYS, files: FILE_SCRIPTS.length })}</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-sedan border border-border bg-surface p-4">
            <p className="font-display text-2xl tabular-nums">{x.value}</p>
            <p className="text-xs font-bold">{x.label}</p>
            <p className="text-xs text-fg-muted">{x.sub}</p>
          </div>
        ))}
      </div>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-medium">{t("topTitle")}</h2>
        <p className="max-w-3xl text-sm text-fg-muted">{t("topNote")}</p>
        {report.top.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("none")}</p>
        ) : (
          <Table head={[t("cols.question"), t("cols.count"), t("cols.level"), t("cols.lastSeen"), ""]} minWidth={820}>
            {report.top.map((q) => (
              <tr key={q.question} className="border-t border-border align-top">
                <td className="max-w-md p-3">{q.question}</td>
                <td className="p-3 tabular-nums">{q.count}</td>
                <td className="p-3">
                  <Badge variant={q.level === 3 ? "warning" : "neutral"}>{t(`level${q.level as 2 | 3}`)}</Badge>
                </td>
                <td className="p-3 tabular-nums">{format.dateTime(q.lastSeen, { dateStyle: "medium" })}</td>
                <td className="min-w-72 p-3">
                  <AnswerScriptEditor buttonLabel={t("turnIntoScript")} initial={{ triggers: q.question, answer: q.draft, draft: q.draft }} />
                </td>
              </tr>
            ))}
          </Table>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-medium">{t("scriptsTitle")}</h2>
        <p className="max-w-3xl text-sm text-fg-muted">{t("scriptsNote")}</p>
        <AnswerScriptEditor buttonLabel={t("newScript")} initial={{}} />
        {report.scripts.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("noScripts")}</p>
        ) : (
          <Table head={[t("cols.id"), t("cols.answer"), t("cols.status"), ""]} minWidth={820}>
            {report.scripts.map((s) => (
              <tr key={s.id} className="border-t border-border align-top">
                <td className="p-3 font-mono text-xs">{s.id}</td>
                <td className="max-w-md p-3">{s.answer}</td>
                <td className="p-3">
                  <Badge variant={s.active ? "success" : "neutral"}>{s.active ? t("active") : t("inactive")}</Badge>
                </td>
                <td className="min-w-72 space-y-2 p-3">
                  <AnswerScriptToggle id={s.id} active={s.active} />
                  <AnswerScriptEditor
                    buttonLabel={t("edit")}
                    initial={{ id: s.id, audience: s.audience === "casting" ? "casting" : "talent", triggers: triggersOf(s.triggers).join("\n"), answer: s.answer, link: s.link ?? "" }}
                  />
                </td>
              </tr>
            ))}
          </Table>
        )}
      </section>
    </div>
  );
}
