import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { completeProfile } from "../helpers/complete-profile";

/**
 * Round 13 review, against the local database (fictional performers only):
 * the daily budget, the gap after a failed search that cost money, the "Run
 * searches" saves, late completions, the sweep while paused, the deals drain.
 */
const P = "test-r13rev-";
const SECRET = "test-n8n-secret-with-enough-length-r13-rev";
const drains: (number | undefined)[] = [];
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/n8n/deals", async (orig) => ({ ...(await orig<typeof import("@/lib/n8n/deals")>()), scheduleDealsDrain: (n?: number) => void drains.push(n) }));
// The daily cron's other work is not under test.
vi.mock("@/lib/ai-spend", async (orig) => ({ ...(await orig<typeof import("@/lib/ai-spend")>()), aiAccountStates: async () => [], sendSpendAlerts: async () => [] }));
vi.mock("@/lib/admin/account-removal", () => ({ purgeDeletedAccounts: async () => ({ purged: 0, failed: 0 }) }));
vi.mock("@/lib/limelight/outbox", async (orig) => ({ ...(await orig<typeof import("@/lib/limelight/outbox")>()), drainOutbox: async () => ({ sent: 0 }) }));
vi.mock("@/lib/limelight/confirmation", () => ({ drainConfirmations: async () => ({ sent: 0 }) }));
vi.mock("@/lib/auto-emails", () => ({ runAutoEmails: async () => ({}) }));
vi.mock("@/lib/reply-drafts", () => ({ purgeOldReplyTexts: async () => 0 }));

const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const claimRoute = await import("@/app/api/n8n/casting/claim/route");
const completeRoute = await import("@/app/api/n8n/casting/complete/route");
const cronRoute = await import("@/app/api/cron/ai-spend/route");
const { claimCastingJobs, castingSpentToday, CLAIM_TTL_MS, LATE_TTL_MS } = await import("@/lib/n8n/casting");
const { startRoleSearch, getRoleSearchQuota } = await import("@/lib/role-search");
const settings = await import("@/lib/app-settings");

const call = async (route: { POST: (r: Request) => Promise<Response> }, body: unknown) => {
  const res = await route.POST(
    new Request("https://app.test/api/n8n/casting", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body) })
  );
  return { status: res.status, json: await res.json() };
};
const role = (n: number) => ({ rank: n, roleKey: `rev ${n}`, project: `R13Rev Project ${n}`, role: `Lead ${n}`, sourceUrl: `https://www.backstage.com/casting/r13rev-${n}/` });
const MIN = 60_000;
const HOUR = 60 * MIN;
const NAMES = ["a", "b", "c", "basic"];
const ids: Record<string, string> = {};
let adminId = "";
let parked: { id: string; status: string }[] = [];
let saved: { key: string; value: string; updatedById: string | null }[] = [];
const KEYS = ["search.run", "pause"];
const day = new Date().toISOString().slice(0, 10);

const setting = (key: string, v: unknown) =>
  prisma.appSetting.upsert({ where: { key }, create: { key, value: JSON.stringify(v) }, update: { value: JSON.stringify(v) } });
let n = 0;
const queue = async (name: string) => {
  const res = await startRoleSearch(ids[name], `${P}key-${++n}`, new Date(), "staging", false);
  if (!res.ok) throw new Error(`not queued: ${JSON.stringify(res)}`);
  await prisma.roleSearchRequest.update({ where: { id: res.id }, data: { scheduledFor: null } });
  return res.id;
};
const row = (id: string) => prisma.roleSearchRequest.findUniqueOrThrow({ where: { id } });
/** A budget that leaves room for exactly `k` searches above what the shared database already holds today. */
const roomFor = async (k: number) => {
  const spent = await prisma.$transaction((tx) => castingSpentToday(tx, new Date()));
  vi.stubEnv("SEARCH_DAILY_BUDGET_USD", String(spent / 1_000_000 + k * 0.5 + 0.1));
};

describe.skipIf(!local)("round 13 review: search pipeline", () => {
  beforeAll(async () => {
    vi.stubEnv("N8N_SHARED_SECRET", SECRET);
    vi.stubEnv("CRON_SECRET", "test-cron-secret-r13rev");
    vi.stubEnv("WORKFLOW_MODE", "");
    vi.stubEnv("SEARCH_COST_CEILING_USD", "0.50");
    saved = await prisma.appSetting.findMany({ where: { key: { in: KEYS } }, select: { key: true, value: true, updatedById: true } });
    await prisma.appSetting.deleteMany({ where: { key: { in: [...KEYS, `alert.search_budget.${day}`] } } });
    // Open searches and today's timed-out ones belong to other tests: set aside.
    parked = await prisma.roleSearchRequest.findMany({
      where: { OR: [{ status: { in: ["queued", "running"] } }, { status: "failed", error: "timed out" }] },
      select: { id: true, status: true },
    });
    await prisma.roleSearchRequest.updateMany({ where: { id: { in: parked.map((r) => r.id) } }, data: { status: "parked_by_test" } });
    adminId = (await prisma.user.create({ data: { email: `${P}admin@example.com`, isAdmin: true, accountStatus: "STAFF" } })).id;
    for (const name of NAMES) {
      const u = await prisma.user.create({
        data: {
          email: `${P}${name}@example.com`, kind: "TALENT", emailVerified: new Date(), accountStatus: "TEST", agentsOptInAt: new Date(),
          artistProfile: { create: { stageName: `Fictional ${name}`, birthDate: new Date("1990-05-01T00:00:00Z"), mobilityCountries: '["US"]', ...completeProfile(`${P}${name}`) } },
        },
      });
      ids[name] = u.id;
      if (name !== "basic") await prisma.subscription.create({ data: { subjectType: "ARTIST", subjectId: u.id, plan: "ULTIMATE", status: "ACTIVE" } });
    }
  });
  const clean = async () => {
    const mine = await prisma.roleSearchRequest.findMany({ where: { user: { email: { startsWith: P } } }, select: { id: true } });
    const refs = mine.map((r) => r.id);
    await prisma.aiUsage.deleteMany({ where: { ref: { in: refs } } });
    await prisma.workflowRun.deleteMany({ where: { subjectRef: { in: refs } } });
    await prisma.applicationDraft.deleteMany({ where: { profile: { userId: { in: Object.values(ids) } } } });
    await prisma.brief.deleteMany({ where: { title: { startsWith: "R13Rev Project " } } });
    await prisma.roleSearchRequest.deleteMany({ where: { id: { in: refs } } });
    await prisma.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { searchPeriodStartedAt: null } });
  };
  beforeEach(async () => {
    await clean();
    await setting("pause", { paused: false });
    await setting("search.run", { mode: "on", allowlist: [] });
    await roomFor(100);
    drains.length = 0;
  });
  afterAll(async () => {
    await clean();
    vi.unstubAllEnvs();
    await prisma.notification.deleteMany({ where: { payload: { contains: `"search_budget":"${day}"` } } });
    await prisma.appSetting.deleteMany({ where: { key: { in: [...KEYS, `alert.search_budget.${day}`] } } });
    for (const s of saved) await prisma.appSetting.create({ data: s });
    for (const r of parked) await prisma.roleSearchRequest.update({ where: { id: r.id }, data: { status: r.status } });
    await prisma.auditLog.deleteMany({ where: { actorUserId: adminId } });
    await prisma.subscription.deleteMany({ where: { subjectId: { in: Object.values(ids) } } });
    await prisma.user.deleteMany({ where: { email: { startsWith: P } } });
  });

  describe("daily budget", () => {
    it("claims fewer, then none, says so, alerts the admins once, and leaves the rest queued", async () => {
      for (const name of ["a", "b", "c"]) await queue(name);
      await roomFor(2);
      const first = await call(claimRoute, { limit: 10, executionId: "rev-b1" });
      expect(first.json.jobs).toHaveLength(2);
      expect(first.json.budgetReached).toBe(true);
      const second = await call(claimRoute, { limit: 10, executionId: "rev-b2" });
      expect(second.json).toMatchObject({ jobs: [], budgetReached: true });
      expect(await prisma.roleSearchRequest.count({ where: { user: { email: { startsWith: P } }, status: "queued" } })).toBe(1);
      // A retry of the first execution still gets its own two.
      const again = await call(claimRoute, { limit: 10, executionId: "rev-b1" });
      expect(again.json.jobs).toHaveLength(2);
      expect(again.json.budgetReached).toBe(false);
      expect(await prisma.notification.count({ where: { userId: adminId, kind: "ALERT", payload: { contains: '"search_budget"' } } })).toBe(1);
    });

    it("counts what was recorded today, and a timed-out search that reported nothing at the full ceiling", async () => {
      const a = await queue("a");
      await queue("b");
      await roomFor(1);
      await prisma.aiUsage.create({ data: { provider: "openai", kind: "casting.search", ref: a, costMicroUsd: 400_000 } });
      expect(await claimCastingJobs({ limit: 10, executionId: "rev-c1" }, { mode: "staging" })).toMatchObject({ jobs: [], budgetReached: true });
      await prisma.aiUsage.deleteMany({ where: { ref: a } });
      await prisma.roleSearchRequest.update({ where: { id: a }, data: { status: "failed", error: "timed out", startedAt: new Date() } });
      expect(await claimCastingJobs({ limit: 10, executionId: "rev-c2" }, { mode: "staging" })).toMatchObject({ jobs: [], budgetReached: true });
    });

    it("holds under two claims at once", async () => {
      for (const name of ["a", "b", "c"]) await queue(name);
      await roomFor(2);
      const [x, y] = await Promise.all(["rev-d1", "rev-d2"].map((executionId) => claimCastingJobs({ limit: 2, executionId }, { mode: "staging" })));
      expect(x.jobs.length + y.jobs.length).toBe(2);
      expect(await prisma.roleSearchRequest.count({ where: { status: "running" } })).toBe(2);
    });

    it("takes the claim lock before it reads anything, and an unreadable sum hands out nothing", async () => {
      const id = await queue("a");
      let locked = 0;
      await expect(
        claimCastingJobs({ limit: 10, executionId: "rev-e1" }, {
          mode: "staging",
          spentToday: async (tx) => {
            const [r] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = (hashtext('casting-claim')::bigint & 4294967295)::oid AND granted`;
            locked = r.n;
            throw new Error("unreadable");
          },
        })
      ).rejects.toThrow("unreadable");
      expect(locked).toBeGreaterThan(0);
      expect((await row(id)).status).toBe("queued");
      const nan = await claimCastingJobs({ limit: 10, executionId: "rev-e2" }, { mode: "staging", spentToday: async () => Number.NaN });
      expect(nan).toMatchObject({ jobs: [], budgetReached: true });
    });
  });

  describe("a failed search that cost money", () => {
    const fail = async (usage: unknown[]) => {
      const id = await queue("basic");
      expect((await call(claimRoute, { limit: 1, executionId: "rev-f1" })).json.jobs).toHaveLength(1);
      await call(completeRoute, { executionId: "rev-f1", results: [{ requestId: id, status: "cost_ceiling", roles: [], usage }] });
      return id;
    };
    it("gives the search back but keeps its slot for the gap, in the queue and at the claim", async () => {
      await fail([{ provider: "openai", costUsd: 0.49 }]);
      expect((await getRoleSearchQuota(ids.basic)).held).toBe(0);
      const next = await startRoleSearch(ids.basic, `${P}key-after`, new Date(), "staging", false);
      if (!next.ok) throw new Error("refused");
      expect(next.scheduledFor!.getTime()).toBeGreaterThan(Date.now() + 5 * HOUR);
      // Even forced due, the claim waits too.
      await prisma.roleSearchRequest.update({ where: { id: next.id }, data: { scheduledFor: null } });
      expect((await call(claimRoute, { limit: 1, executionId: "rev-f2" })).json.jobs).toEqual([]);
    });
    it("one that cost nothing frees its slot at once", async () => {
      await fail([]);
      const next = await startRoleSearch(ids.basic, `${P}key-free`, new Date(), "staging", false);
      if (!next.ok) throw new Error("refused");
      expect(next.scheduledFor!.getTime()).toBeLessThanOrEqual(Date.now());
      expect((await call(claimRoute, { limit: 1, executionId: "rev-f3" })).json.jobs).toHaveLength(1);
    });
  });

  it("saving the list keeps the mode, saving the mode keeps the list, also at once", async () => {
    await setting("search.run", { mode: "on", allowlist: [`${P}old@example.com`], since: "2027-01-01T00:00:00.000Z" });
    await Promise.all([
      settings.updateSearchRunAllowlist(adminId, { add: [`${P}new@example.com`] }),
      settings.setSearchRunMode(adminId, "off"),
      settings.updateSearchRunAllowlist(adminId, { remove: [`${P}old@example.com`] }),
    ]);
    expect(await settings.searchRunState()).toMatchObject({ mode: "off", allowlist: [`${P}new@example.com`] });
  });

  describe("late completion", () => {
    const claimed = async (ageMs: number, sweep = true) => {
      const id = await queue("basic");
      await call(claimRoute, { limit: 1, executionId: "rev-l1" });
      const startedAt = new Date(Date.now() - ageMs);
      await prisma.roleSearchRequest.update({ where: { id }, data: { startedAt } });
      // As in life: the period began no later than the search.
      await prisma.user.update({ where: { id: ids.basic }, data: { searchPeriodStartedAt: startedAt } });
      if (sweep) {
        await call(claimRoute, { limit: 1, executionId: "rev-l2" });
        expect((await row(id)).status).toBe("failed");
      }
      return id;
    };
    const finish = (id: string) =>
      call(completeRoute, { executionId: "rev-l1", results: [{ requestId: id, status: "completed", roles: [role(1)], usage: [{ provider: "openai", costUsd: 0.1 }] }] });
    const drafts = () => prisma.applicationDraft.count({ where: { profile: { userId: ids.basic } } });

    it("is taken within two hours", async () => {
      const id = await claimed(LATE_TTL_MS - 5 * MIN);
      expect((await finish(id)).json.results[0]).toMatchObject({ outcome: "done", drafts: 1 });
    });
    it("after two hours keeps the cost and drops the roles, swept or not, a retry included", async () => {
      for (const sweep of [true, false]) {
        await clean();
        const id = await claimed(LATE_TTL_MS + MIN, sweep);
        expect((await finish(id)).json.results[0].outcome).toBe("too_late");
        expect((await finish(id)).json.results[0].outcome).toBe("too_late");
        expect(await drafts()).toBe(0);
        expect(await row(id)).toMatchObject({ status: "failed", error: "timed out" });
        expect(await prisma.aiUsage.count({ where: { ref: id } })).toBe(1);
      }
    });
    it("never overruns the allowance once replacements fill it", async () => {
      const id = await claimed(CLAIM_TTL_MS + MIN);
      const { limit } = await getRoleSearchQuota(ids.basic);
      for (let i = 0; i < limit; i++) await queue("basic");
      expect((await finish(id)).json.results[0].outcome).toBe("too_late");
      expect(await drafts()).toBe(0);
      expect((await getRoleSearchQuota(ids.basic)).held).toBe(limit);
      expect(await prisma.aiUsage.count({ where: { ref: id } })).toBe(1);
    });
    it("is still taken when a replacement leaves room", async () => {
      const id = await claimed(CLAIM_TTL_MS + MIN);
      await queue("basic");
      expect((await finish(id)).json.results[0].outcome).toBe("done");
      expect((await getRoleSearchQuota(ids.basic)).held).toBe(2);
    });
  });

  it("times out stuck searches while paused and while searches are off", async () => {
    for (const [key, value] of [["pause", { paused: true }], ["search.run", { mode: "off", allowlist: [] }]] as const) {
      await clean();
      await setting("pause", { paused: false });
      const id = await queue("a");
      await prisma.roleSearchRequest.update({ where: { id }, data: { status: "running", claimedBy: "gone", startedAt: new Date(Date.now() - CLAIM_TTL_MS - MIN) } });
      await setting(key, value);
      expect((await call(claimRoute, { limit: 1, executionId: "rev-s1" })).json.jobs).toEqual([]);
      expect(await row(id)).toMatchObject({ status: "failed", error: "timed out" });
    }
  });

  it("drains the deals webhooks after a completion and from the daily cron", async () => {
    await call(completeRoute, { executionId: "rev-o1", results: [] });
    expect(drains).toEqual([undefined]);
    const res = await cronRoute.GET(new Request("https://app.test/api/cron/ai-spend", { headers: { authorization: "Bearer test-cron-secret-r13rev" } }));
    expect(res.status).toBe(200);
    expect(drains).toEqual([undefined, 25]);
  });
});
