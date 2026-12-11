/**
 * Round 13: tests never reach a database that is not on this machine. `.env`
 * points at production, and the database tests create and delete rows, so a
 * run whose DATABASE_URL (or DIRECT_URL) names any other host is stopped
 * before a single test file loads. Unset is allowed: then no test can reach a
 * database at all (src/lib/db.ts throws on the first query).
 */
export const LOCAL_DB_HOSTS = ["localhost", "127.0.0.1"] as const;
export const DB_URL_VARS = ["DATABASE_URL", "DIRECT_URL"] as const;

/** The problems with the environment, as sentences without the URL itself (it may hold a password). */
export function nonLocalDatabaseProblems(env: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  for (const name of DB_URL_VARS) {
    const raw = (env[name] ?? "").trim();
    if (!raw) continue;
    let host: string | null = null;
    try {
      host = new URL(raw).hostname.toLowerCase();
    } catch {
      host = null;
    }
    if (!host || !(LOCAL_DB_HOSTS as readonly string[]).includes(host)) {
      problems.push(`${name} does not point at localhost or 127.0.0.1`);
    }
  }
  return problems;
}

export function assertLocalDatabase(env: Record<string, string | undefined> = process.env): void {
  const problems = nonLocalDatabaseProblems(env);
  if (problems.length > 0) {
    throw new Error(
      `Refusing to run tests: ${problems.join("; ")}. Export DATABASE_URL and DIRECT_URL for the local database first (see CLAUDE.md).`
    );
  }
}
