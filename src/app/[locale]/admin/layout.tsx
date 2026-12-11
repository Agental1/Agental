import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { isAdminAccount } from "@/domain/admin";
import { adminMfaSatisfied } from "@/lib/admin-mfa";
import { toLocale } from "@/i18n/routing";
import { redirect } from "@/i18n/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { Badge } from "@/components/ui/badge";
import { AppShell, type AppNavItem } from "@/components/app/app-shell";
import { Link } from "@/i18n/navigation";
import { isPaused } from "@/lib/app-settings";

const NAV = [
  { href: "/admin", key: "overview", icon: "console" },
  // Round 11.1 (founder): the switches are second in the menu, always in view.
  { href: "/admin/controles", key: "controls", icon: "console" },
  { href: "/admin/comptes", key: "accounts", icon: "console" },
  { href: "/admin/cookies", key: "cookies", icon: "audit" },
  { href: "/admin/profils", key: "profiles", icon: "talents" },
  { href: "/admin/medias", key: "media", icon: "video" },
  { href: "/admin/emails", key: "emails", icon: "messages" },
  { href: "/admin/messages", key: "messages", icon: "messages" },
  { href: "/admin/reponses", key: "replies", icon: "messages" },
  // Round 13, group 2: the answer router (levels, questions to script, staff scripts).
  { href: "/admin/scripts", key: "answers", icon: "messages" },
  { href: "/admin/limelight", key: "limelight", icon: "website" },
  { href: "/admin/projets", key: "projects", icon: "console" },
  { href: "/admin/annonces", key: "announcements", icon: "messages" },
  { href: "/admin/recherches", key: "roleSearches", icon: "console" },
  { href: "/admin/revenus", key: "revenue", icon: "console" },
  { href: "/admin/ia", key: "ai", icon: "console" },
  { href: "/admin/audit", key: "audit", icon: "audit" },
  { href: "/admin/suppression", key: "cleanup", icon: "audit" },
  { href: "/admin/mineurs", key: "minors", icon: "minors" },
] as const;

/** Internal back-office ("Bang") — dense operator skin, admin-only. */
export default async function AdminLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale: rawLocale } = await params;
  const locale = toLocale(rawLocale);
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: "app" });

  const session = await auth();
  // Back to the hub after signing in (on admin.agental.co too, where "/" is the hub).
  if (!session?.user?.id) return redirect({ href: `/connexion?next=${encodeURIComponent(`/${locale}/admin`)}`, locale });
  const me = await prisma.user.findUnique({ where: { id: session.user.id } });
  // Not found rather than a redirect: the admin area is not advertised, and on
  // the admin host a redirect to "/" would come straight back here.
  if (!isAdminAccount(me)) notFound();
  // Round 8d: the admin role needs its second factor (an authenticator code).
  if (!(await adminMfaSatisfied(me!.id))) return redirect({ href: "/securite-admin", locale });

  // The folded sidebar is remembered in the shadcn cookie.
  const sidebarOpen = (await cookies()).get("sidebar_state")?.value !== "false";

  return (
    <AppShell
      defaultOpen={sidebarOpen}
      languageInFooter
      portal="casting"
      home="/admin"
      nav={NAV.map((n): AppNavItem => ({
        href: n.href,
        icon: n.icon,
        label: t(`admin.nav.${n.key}`),
      }))}
      userLabel={session.user.email ?? "Admin"}
      tag={<Badge variant="solid">Bang</Badge>}
    >
      {(await isPaused()) && (
        <Link href="/admin/controles" role="status" className="mb-6 block rounded-sedan border border-danger bg-danger/10 px-4 py-3 text-sm font-bold text-danger">
          {t("admin.controls.pause.banner")}
        </Link>
      )}
      {children}
    </AppShell>
  );
}
