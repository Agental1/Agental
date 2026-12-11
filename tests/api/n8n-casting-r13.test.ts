import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { completeProfile } from "../helpers/complete-profile";

/**
 * Round 13, group 1, against the local database with fictional performers
 * (example.com addresses only):
 *   - "Run searches" off / listed accounts only / on, and a listed real account
 *     that runs in test mode;
 *   - a completion after the 30-minute timeout still records roles and usage;
 *   - a retried claim and a retried completion write no second row anywhere;
 *   - score, reasons, deadline and briefing are stored, the briefing never on
 *     the shared listing;
 *   - one "roles found" notification per search, none per draft.
 */
const P = "test-r13cast-";
const SECRET = "test-n8n-secret-with-enough-length-r13-0123";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const claimRoute = await import("@/app/api/n8n/casting/claim/route");
const completeRoute = await import("@/app/api/n8n/casting/complete/route");
const { startRoleSearch, searchesWillStart } = await import("@/lib/role-search");
const { CLAIM_TTL_MS } = await import("@/lib/n8n/casting");
const settings = await import("@/lib/app-settings");

const call = async (route: { POST: (r: Request) => Promise<Response> }, body: unknown) => {
  const res = await route.POST(
    new Request("https://app.test/api/n8n/casting", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, json: await res.json() };
};

const email = (name: string) => `${P}${name}@example.com`;
const sha = (e: string) => `sha256:${createHash("sha256").update(e).digest("hex")}`;

const role = (n: number, extra: Record<string, unknown> = {}) => ({
  rank: n,
  roleKey: `r13 project ${n}|lead ${n}`,
  project: `R13 Project ${n}`,
  role: `Lead ${n}`,
  sourceUrl: `https://www.backstage.com/casting/r13-sample-${n}/`,
  city: "Los Angeles",
  description: `A fictional role (${n}).`,
  draft: { subject: `Lead ${n}`, body: "Hello from the team draft", route: "email" },
  ...extra,
});

const ids: Record<string, string> = {};
let adminId = "";
let parked: { id: string; status: string }[] = [];
let savedRun: { key: string; value: string; updatedById: string | null } | null = null;

const setRun = async (value: unknown) => {
  const v = typeof value === "string" ? value : JSON.stringify(value);
  await prisma.appSetting.upsert({ where: { key: "search.run" }, create: { key: "search.run", value: v }, update: { value: v } });
};
const queue = async (name: string, key: string) => {
  const res = await startRoleSearch(ids[name], `${P}${key}`, new Date(), "staging", false);
  if (!res.ok) throw new Error(`could not queue for ${name}: ${JSON.stringify(res)}`);
  // Due now: the slot spacing is tested elsewhere (search-slots-r8d).
  await prisma.roleSearchRequest.update({ where: { id: res.id }, data: { scheduledFor: null } });
  return res.id;
};
const reset = async () => {
  // Each test starts from no open search of ours.
  await prisma.roleSearchRequest.updateMany({
    where: { user: { email: { startsWith: P } }, status: { in: ["queued", "running"] } },
    data: { status: "canceled", error: "test reset" },
  });
  // Earlier starts never hold a slot for the next test.
  await prisma.roleSearchRequest.updateMany({ where: { user: { email: { startsWith: P } } }, data: { startedAt: null } });
};

describe.skipIf(!local)("round 13: search pipeline", () => {
  beforeAll(async () => {
    vi.stubEnv("N8N_SHARED_SECRET", SECRET);
    // The daily budget has its own tests (r13-search-review).
    vi.stubEnv("SEARCH_DAILY_BUDGET_USD", "1000");
    vi.stubEnv("WORKFLOW_MODE", "");
    vi.stubEnv("SEARCH_COST_CEILING_USD", "0.50");
    savedRun = await prisma.appSetting.findUnique({ where: { key: "search.run" } });
    parked = await prisma.roleSearchRequest.findMany({ where: { status: { in: ["queued", "running"] } }, select: { id: true, status: true } });
    await prisma.roleSearchRequest.updateMany({ where: { id: { in: parked.map((r) => r.id) } }, data: { status: "parked_by_test" } });
    adminId = (await prisma.user.create({ data: { email: email("admin"), isAdmin: true, accountStatus: "STAFF" } })).id;
    // test: a Test account; real: a real account (not Test) to be listed; other: a real account never listed.
    for (const [name, status] of [["test", "TEST"], ["real", "UNREVIEWED"], ["other", "UNREVIEWED"], ["hashed", "UNREVIEWED"]] as const) {
      ids[name] = (
        await prisma.user.create({
          data: {
            email: email(name),
            kind: "TALENT",
            emailVerified: new Date(),
            accountStatus: status,
            agentsOptInAt: new Date(),
            artistProfile: {
              create: { stageName: `Fictional ${name}`, birthDate: new Date("1990-05-01T00:00:00Z"), mobilityCountries: '["US"]', ...completeProfile(`${P}${name}`) },
            },
          },
        })
      ).id;
      await prisma.subscription.create({ data: { subjectType: "ARTIST", subjectId: ids[name], plan: "ULTIMATE", status: "ACTIVE" } });
    }
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.appSetting.deleteMany({ where: { key: "search.run" } });
    if (savedRun) await prisma.appSetting.create({ data: { key: savedRun.key, value: savedRun.value, updatedById: savedRun.updatedById } });
    for (const r of parked) await prisma.roleSearchRequest.update({ where: { id: r.id }, data: { status: r.status } });
    const rows = await prisma.roleSearchRequest.findMany({ where: { user: { email: { startsWith: P } } }, select: { id: true } });
    await prisma.aiUsage.deleteMany({ where: { ref: { in: rows.map((r) => r.id) } } });
    await prisma.workflowRun.deleteMany({ where: { subjectRef: { in: rows.map((r) => r.id) } } });
    await prisma.auditLog.deleteMany({ where: { actorUserId: adminId } });
    const briefs = await prisma.brief.findMany({ where: { title: { startsWith: "R13 Project " } }, select: { id: true } });
    await prisma.subscription.deleteMany({ where: { subjectId: { in: Object.values(ids) } } });
    await prisma.user.deleteMany({ where: { email: { startsWith: P } } });
    await prisma.brief.deleteMany({ where: { id: { in: briefs.map((b) => b.id) } } });
  });

  describe("Run searches: off, listed accounts only, on", () => {
    it("hands out nothing while off, and an unreadable value counts as off", async () => {
      await reset();
      await queue("test", "off-1");
      await setRun({ mode: "off", allowlist: [email("real")] });
      let res = await call(claimRoute, { limit: 10, executionId: "r13off1" });
      expect(res.json).toMatchObject({ jobs: [], running: false, limits: { costCeilingUsd: 0.5, maxRoles: 8 } });
      await setRun("{not json");
      res = await call(claimRoute, { limit: 10, executionId: "r13off2" });
      expect(res.json.jobs).toEqual([]);
      await setRun({ mode: "sideways" });
      res = await call(claimRoute, { limit: 10, executionId: "r13off3" });
      expect(res.json.jobs).toEqual([]);
      expect(await searchesWillStart(ids.test, "staging")).toBe(false);
    });

    it("listed accounts only: a listed real account runs in test mode; a Test account not on the list waits", async () => {
      await reset();
      const realReq = await queue("real", "list-1");
      const testReq = await queue("test", "list-1");
      const otherReq = await queue("other", "list-1");
      await setRun({ mode: "allowlist", allowlist: [email("real")] });
      expect(await searchesWillStart(ids.real, "staging")).toBe(true);
      expect(await searchesWillStart(ids.test, "staging")).toBe(false);
      expect(await searchesWillStart(ids.other, "staging")).toBe(false);
      const res = await call(claimRoute, { limit: 10, executionId: "r13list1" });
      expect(res.status).toBe(200);
      expect(res.json.run).toBe("allowlist");
      const got = res.json.jobs.map((j: { requestId: string }) => j.requestId);
      expect(got).toEqual([realReq]);
      // The others wait in the queue, never canceled.
      const others = await prisma.roleSearchRequest.findMany({ where: { id: { in: [testReq, otherReq] } }, select: { status: true } });
      expect(others.map((o) => o.status)).toEqual(["queued", "queued"]);
    });

    it("matches a hashed entry without the address being stored", async () => {
      await reset();
      const req = await queue("hashed", "hash-1");
      await setRun({ mode: "allowlist", allowlist: [sha(email("hashed"))] });
      const res = await call(claimRoute, { limit: 10, executionId: "r13hash1" });
      expect(res.json.jobs.map((j: { requestId: string }) => j.requestId)).toEqual([req]);
    });

    it("on: Test accounts and listed accounts run in test mode, unlisted real ones wait", async () => {
      await reset();
      const testReq = await queue("test", "on-1");
      const realReq = await queue("real", "on-1");
      const otherReq = await queue("other", "on-1");
      await setRun({ mode: "on", allowlist: [email("real")] });
      const res = await call(claimRoute, { limit: 10, executionId: "r13on1" });
      const got = res.json.jobs.map((j: { requestId: string }) => j.requestId).sort();
      expect(got).toEqual([testReq, realReq].sort());
      expect((await prisma.roleSearchRequest.findUniqueOrThrow({ where: { id: otherReq } })).status).toBe("queued");
    });

    it("in live, a listed Test account still never runs", async () => {
      await reset();
      vi.stubEnv("WORKFLOW_MODE", "live");
      try {
        // Queued in staging, before live.
        await queue("test", "live-1");
        await setRun({ mode: "allowlist", allowlist: [email("test")] });
        expect(await searchesWillStart(ids.test, "live")).toBe(false);
        const res = await call(claimRoute, { limit: 10, executionId: "r13live1" });
        expect(res.json.jobs).toEqual([]);
      } finally {
        vi.stubEnv("WORKFLOW_MODE", "");
      }
    });

    it("admin changes are audited, hashed entries stay hidden, and the old on/off value still reads", async () => {
      await setRun({ running: true });
      expect((await settings.searchRunState()).mode).toBe("on");
      await setRun({ running: false });
      expect((await settings.searchRunState()).mode).toBe("off");
      await settings.setSearchRunMode(adminId, "allowlist");
      await settings.updateSearchRunAllowlist(adminId, { add: [email("real"), sha(email("hashed")), "not an email"] });
      const state = await settings.searchRunState();
      expect(state.mode).toBe("allowlist");
      expect(state.allowlist).toEqual([email("real"), sha(email("hashed"))].sort());
      const logs = await prisma.auditLog.findMany({ where: { actorUserId: adminId, resourceId: "search.run" }, orderBy: { createdAt: "asc" } });
      expect(logs.map((l) => l.action)).toEqual(["admin.searchRun.listedOnly", "admin.searchRun.allowlist"]);
      expect(JSON.stringify(logs)).not.toContain(sha(email("hashed")));
    });
  });

  describe("completion", () => {
    let req = "";
    beforeAll(async () => {
      await reset();
      await setRun({ mode: "on", allowlist: [] });
      req = await queue("test", "late-1");
      const res = await call(claimRoute, { limit: 1, executionId: "r13late1" });
      expect(res.json.jobs.map((j: { requestId: string }) => j.requestId)).toEqual([req]);
    });

    it("a retried claim gets the same rows back and creates nothing", async () => {
      const before = await prisma.roleSearchRequest.count({ where: { user: { email: { startsWith: P } } } });
      const again = await call(claimRoute, { limit: 1, executionId: "r13late1" });
      expect(again.json.jobs.map((j: { requestId: string }) => j.requestId)).toEqual([req]);
      expect(await prisma.roleSearchRequest.count({ where: { user: { email: { startsWith: P } } } })).toBe(before);
    });

    it("a completion after the timeout still records roles and usage, once", async () => {
      // 31 minutes later another execution's claim marks it timed out.
      await prisma.roleSearchRequest.update({ where: { id: req }, data: { startedAt: new Date(Date.now() - CLAIM_TTL_MS - 60_000) } });
      await call(claimRoute, { limit: 1, executionId: "r13other" });
      expect(await prisma.roleSearchRequest.findUniqueOrThrow({ where: { id: req } })).toMatchObject({ status: "failed", error: "timed out" });

      // From another execution: refused, nothing written.
      const stray = await call(completeRoute, { executionId: "r13stray", results: [{ requestId: req, status: "completed", roles: [role(9)], usage: [{ provider: "openai", costUsd: 0.01 }] }] });
      expect(stray.json.results[0].outcome).toBe("already_recorded");
      expect(await prisma.aiUsage.count({ where: { ref: req } })).toBe(0);

      const body = {
        executionId: "r13late1",
        results: [
          {
            requestId: req,
            status: "completed",
            roles: [
              role(1, {
                score: 87.4,
                reasons: ["Plays the age range", "Lives in the city", "Speaks English", "Has a reel", "Union fits", "Dates are open", "Seventh is cut"],
                deadline: "2027-02-01",
                briefing: "B".repeat(1600),
              }),
              role(2, { score: 150, deadline: "Rolling", reasons: "not a list" }),
              // A host outside the five casting sites: dropped.
              role(3, { sourceUrl: "https://casting.example.com/r13-3/" }),
            ],
            usage: [
              { provider: "openai", model: "gpt-x", inputTokens: 1000, outputTokens: 200, requests: 2, costUsd: 0.02 },
              { provider: "perplexity", inputTokens: 500, outputTokens: 100, requests: 1, costUsd: 0.01 },
            ],
          },
        ],
      };
      const first = await call(completeRoute, body);
      expect(first.json.results).toEqual([{ requestId: req, outcome: "done", drafts: 2 }]);
      expect(await prisma.roleSearchRequest.findUniqueOrThrow({ where: { id: req } })).toMatchObject({ status: "done", error: null });

      const counts = async () => ({
        runs: await prisma.workflowRun.count({ where: { subjectRef: req } }),
        drafts: await prisma.applicationDraft.count({ where: { profile: { userId: ids.test }, idempotencyKey: { startsWith: `n8n:${req}:` } } }),
        briefs: await prisma.brief.count({ where: { title: { startsWith: "R13 Project " } } }),
        usage: await prisma.aiUsage.count({ where: { ref: req } }),
        notes: await prisma.notification.count({ where: { userId: ids.test, kind: "ROLE_FOUND" } }),
        searches: await prisma.roleSearchRequest.count({ where: { userId: ids.test } }),
      });
      const after = await counts();
      expect(after).toMatchObject({ runs: 1, drafts: 2, briefs: 2, usage: 2, notes: 1 });

      // Retried completion: already recorded, no second row anywhere.
      const again = await call(completeRoute, body);
      expect(again.json.results).toEqual([{ requestId: req, outcome: "already_recorded" }]);
      expect(await counts()).toEqual(after);
      // A retried claim of the same execution after completion: nothing new either.
      const reclaim = await call(claimRoute, { limit: 1, executionId: "r13late1" });
      expect(reclaim.json.jobs.map((j: { requestId: string }) => j.requestId)).not.toContain(req);
      expect(await counts()).toEqual(after);
    });

    it("stores score, reasons, deadline and briefing; the briefing never on the shared listing", async () => {
      const b1 = await prisma.brief.findFirstOrThrow({ where: { title: "R13 Project 1" } });
      expect(b1.deadline?.toISOString().slice(0, 10)).toBe("2027-02-01");
      expect(b1.deadlineText).toBe("2027-02-01");
      expect(b1.raw).not.toContain("BBBB");
      expect(b1.raw).not.toContain("Plays the age range");
      const d1 = await prisma.applicationDraft.findFirstOrThrow({ where: { briefId: b1.id, profile: { userId: ids.test } } });
      expect(d1.matchScore).toBe(87);
      expect(JSON.parse(d1.matchReasons)).toHaveLength(6);
      expect(d1.briefing).toHaveLength(1500);
      // The n8n draft stays the team's note.
      expect(d1.note).toBe("Lead 1\n\nHello from the team draft");

      const b2 = await prisma.brief.findFirstOrThrow({ where: { title: "R13 Project 2" } });
      expect(b2.deadline).toBeNull();
      expect(b2.deadlineText).toBe("Rolling");
      const d2 = await prisma.applicationDraft.findFirstOrThrow({ where: { briefId: b2.id, profile: { userId: ids.test } } });
      expect(d2.matchScore).toBeNull();
      expect(d2.matchReasons).toBe("[]");
      expect(d2.briefing).toBeNull();
      expect(await prisma.brief.count({ where: { title: "R13 Project 3" } })).toBe(0);
    });

    it("writes one roles-found notification for the search, none per draft", async () => {
      const notes = await prisma.notification.findMany({ where: { userId: ids.test, kind: "ROLE_FOUND" } });
      expect(notes).toHaveLength(1);
      const payload = JSON.parse(notes[0].payload);
      expect(payload).toMatchObject({ search: req, count: 2, role: "Lead 1 · R13 Project 1" });
      expect(notes[0].link).toBe("/talents/app/candidatures");
    });

    it("a draft from anywhere else still notifies through the trigger", async () => {
      const profile = await prisma.artistProfile.findUniqueOrThrow({ where: { userId: ids.other }, select: { id: true } });
      const brief = await prisma.brief.findFirstOrThrow({ where: { title: "R13 Project 1" }, select: { id: true } });
      await prisma.applicationDraft.create({ data: { profileId: profile.id, briefId: brief.id, idempotencyKey: `${P}manual-1` } });
      expect(await prisma.notification.count({ where: { userId: ids.other, kind: "ROLE_FOUND" } })).toBe(1);
    });

    it("a search with no roles writes no notification", async () => {
      await reset();
      const r = await queue("test", "empty-1");
      await call(claimRoute, { limit: 1, executionId: "r13empty" });
      const res = await call(completeRoute, { executionId: "r13empty", results: [{ requestId: r, status: "no_verified_matches", roles: [] }] });
      expect(res.json.results[0].outcome).toBe("no_matches");
      expect(await prisma.notification.count({ where: { userId: ids.test, kind: "ROLE_FOUND" } })).toBe(1);
    });

    it("cost_ceiling with partial usage: failed with the ceiling mark, usage kept", async () => {
      await reset();
      const r = await queue("test", "ceiling-1");
      await call(claimRoute, { limit: 1, executionId: "r13ceil" });
      const res = await call(completeRoute, { executionId: "r13ceil", results: [{ requestId: r, status: "cost_ceiling", roles: [], usage: [{ provider: "openai", requests: 3, costUsd: 0.49 }] }] });
      expect(res.json.results[0].outcome).toBe("failed");
      expect(await prisma.roleSearchRequest.findUniqueOrThrow({ where: { id: r } })).toMatchObject({ status: "failed", error: "stopped at the cost ceiling" });
      expect(await prisma.aiUsage.count({ where: { ref: r } })).toBe(1);
    });
  });
});
