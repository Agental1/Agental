import { normalizeAllowlistEntry, onAllowlist } from "@/domain/onboarding-chat-switch";
import type { WorkflowMode } from "@/domain/workflow/eligibility";

/**
 * Round 13: "Run searches" (AppSetting `search.run`) as pure rules.
 *
 *   off        nothing is handed to n8n (the default, and what a missing or
 *              unreadable value means: fail safe, no cost).
 *   allowlist  only searches of the listed accounts are handed out.
 *   on         every eligible search, as before.
 *
 * Value `{ mode, allowlist, since }`; entries are a plain email or
 * `sha256:<hex of the lowercased email>` (the onboarding chat pattern, so an
 * address can stay out of this public repository). Values written before round
 * 13 (`{ running: true | false }`) read as on or off.
 *
 * A listed account is the founders' explicit choice: in test mode a listed
 * real account (not marked Test) runs too. Nothing else about test and live
 * scoping changes: unlisted real accounts still wait in test mode, Test
 * accounts never run in live, and every other check (verified email, adult,
 * 100% profile, opt-in, not spam, revoked or staff) still applies.
 */
export const RUN_MODES = ["off", "allowlist", "on"] as const;
export type RunMode = (typeof RUN_MODES)[number];

export function isRunMode(v: unknown): v is RunMode {
  return typeof v === "string" && (RUN_MODES as readonly string[]).includes(v);
}

export interface RunSetting {
  mode: RunMode;
  allowlist: string[];
  since: string | null;
}

const OFF: RunSetting = { mode: "off", allowlist: [], since: null };

export function parseRunSetting(raw: string | null | undefined): RunSetting {
  if (raw === null || raw === undefined) return { ...OFF };
  try {
    const v = JSON.parse(raw) as { mode?: unknown; running?: unknown; allowlist?: unknown; since?: unknown };
    if (!v || typeof v !== "object" || Array.isArray(v)) return { ...OFF };
    const since = typeof v.since === "string" ? v.since : null;
    const list = Array.isArray(v.allowlist)
      ? [...new Set(v.allowlist.filter((e): e is string => typeof e === "string").map(normalizeAllowlistEntry).filter((e): e is string => !!e))]
      : [];
    if (v.mode === undefined) {
      // Before round 13: `{ running }` only.
      return { mode: v.running === true ? "on" : "off", allowlist: list, since };
    }
    if (!isRunMode(v.mode)) return { ...OFF };
    return { mode: v.mode, allowlist: list, since };
  } catch {
    return { ...OFF };
  }
}

/** Is this account on the "Run searches" list? */
export function runListed(setting: RunSetting, email: string | null | undefined): boolean {
  return onAllowlist(setting.allowlist, email);
}

/**
 * Would a search of this account be handed to n8n now, as far as the switch
 * and the workflow mode decide? (Eligibility checks are the claim's own.)
 * `status` is the effective account status (src/domain/account-model.ts).
 */
export function runsFor(setting: RunSetting, account: { email: string | null | undefined; status: string }, mode: WorkflowMode): boolean {
  if (setting.mode === "off") return false;
  const listed = runListed(setting, account.email);
  if (setting.mode === "allowlist" && !listed) return false;
  const real = account.status === "UNREVIEWED" || account.status === "APPROVED";
  if (mode === "live") return real;
  return account.status === "TEST" || (listed && real);
}
