import { prisma } from "@/lib/db";
import { siteBaseUrl } from "@/lib/email-tokens";
import { toLocale } from "@/i18n/routing";

/**
 * Round 13, group 1b: the link to a performer's published Limelight page.
 *
 * A page counts only while its Site is PUBLISHED with a published revision
 * and has a name (subdomain), the same test `publicSiteByName` applies, and
 * its owner is not deleted. A draft, an offline page and a site without a
 * name give null. Never throws: a database problem is null too, so an email
 * or a claim is never held up by this.
 *
 * The link is the one served today, `<site>/<locale>/s/<name>`.
 */

export const LIMELIGHT_EMAIL_LINK_ENV = "LIMELIGHT_EMAIL_LINK";

type Env = Record<string, string | undefined>;

/** The email link is off until LIMELIGHT_EMAIL_LINK=1. */
export function limelightEmailLinkEnabled(env: Env = process.env): boolean {
  return (env[LIMELIGHT_EMAIL_LINK_ENV] ?? "").trim() === "1";
}

function baseUrl(env: Env): string {
  try {
    return siteBaseUrl(env);
  } catch {
    return "https://www.agental.co";
  }
}

async function publishedName(where: { userId?: string; profileId?: string }): Promise<string | null> {
  try {
    const site = await prisma.site.findFirst({
      where: {
        status: "PUBLISHED",
        publishedRevisionId: { not: null },
        subdomain: { not: null },
        user: {
          deletedAt: null,
          ...(where.userId ? { id: where.userId } : { artistProfile: { is: { id: where.profileId } } }),
        },
      },
      orderBy: { publishedAt: "desc" },
      select: { subdomain: true },
    });
    return site?.subdomain ?? null;
  } catch (error) {
    console.error("[limelight] page link not read:", error instanceof Error ? error.name : "error");
    return null;
  }
}

function urlFor(name: string, locale: string | undefined, env: Env): string {
  return `${baseUrl(env)}/${toLocale(locale ?? "en")}/s/${name}`;
}

/**
 * The published Limelight page of a performer's profile, or null. This is
 * the helper the n8n claim can call to hand the link to the workflow.
 */
export async function limelightUrlForProfile(
  profileId: string,
  opts: { locale?: string; env?: Env } = {}
): Promise<string | null> {
  if (!profileId) return null;
  const name = await publishedName({ profileId });
  return name ? urlFor(name, opts.locale, opts.env ?? process.env) : null;
}

/** Same, by account id (the emails know the user, not the profile). */
export async function limelightUrlForUser(
  userId: string,
  opts: { locale?: string; env?: Env } = {}
): Promise<string | null> {
  if (!userId) return null;
  const name = await publishedName({ userId });
  return name ? urlFor(name, opts.locale, opts.env ?? process.env) : null;
}
