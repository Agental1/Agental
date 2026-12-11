import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

/**
 * Round 13, group 1b: the three site links, against the local database.
 * The pause switch is faked (never written to the shared database).
 */
let paused = false;
vi.mock("@/lib/app-settings", () => ({ isPaused: async () => paused, approvedEmailCategories: async () => new Set() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));

const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const { dealsConfig, enqueueDealDecision, enqueueDealPending, cancelPendingDecline, drainDealsOutbox } = await import("@/lib/n8n/deals");
const { drainAgentNotices, agentNoticeText } = await import("@/lib/limelight/agent-notice");
const { limelightUrlForProfile, limelightUrlForUser } = await import("@/lib/limelight/page-url");
const { brandedEmail } = await import("@/lib/email-branded");

const P = "test-r13-g1b-";
const TOKEN = "t".repeat(32);
const env = { N8N_DEALS_WEBHOOK_BASE: "https://acme.app.n8n.cloud/webhook", N8N_DEALS_TOKEN: TOKEN };

describe("deals config (fail closed)", () => {
  it("needs https, an n8n Cloud host and a long token", () => {
    expect(dealsConfig(env)).toEqual({ base: "https://acme.app.n8n.cloud/webhook", token: TOKEN });
    expect(dealsConfig({ ...env, N8N_DEALS_WEBHOOK_BASE: "https://acme.app.n8n.cloud/webhook/" })?.base).toBe("https://acme.app.n8n.cloud/webhook");
    expect(dealsConfig({})).toBeNull();
    expect(dealsConfig({ ...env, N8N_DEALS_TOKEN: "short" })).toBeNull();
    expect(dealsConfig({ ...env, N8N_DEALS_WEBHOOK_BASE: "http://acme.app.n8n.cloud/webhook" })).toBeNull();
    expect(dealsConfig({ ...env, N8N_DEALS_WEBHOOK_BASE: "https://evil.example.com/webhook" })).toBeNull();
    expect(dealsConfig({ ...env, N8N_DEALS_WEBHOOK_BASE: "https://app.n8n.cloud.evil.com/x" })).toBeNull();
    expect(dealsConfig({ ...env, N8N_DEALS_WEBHOOK_BASE: "https://u:p@acme.app.n8n.cloud/webhook" })).toBeNull();
  });
});

describe("email link line", () => {
  it("shows the Limelight link only when given", () => {
    const base = { locale: "en", subject: "s", preheader: "p", heading: "h", paragraphs: ["x"], cta: { label: "Go", url: "https://www.agental.co/en" }, base: "https://www.agental.co", footer: { why: "w", unsubscribeLabel: "u", unsubscribeUrl: "https://www.agental.co/u", settingsLabel: "s", settingsUrl: "https://www.agental.co/s", signature: "sig" } };
    expect(brandedEmail(base).text).not.toContain("Limelight");
    const withLink = brandedEmail({ ...base, link: { label: "Your Limelight page", url: "https://www.agental.co/en/s/mia-test" } });
    expect(withLink.text).toContain("Your Limelight page: https://www.agental.co/en/s/mia-test");
    expect(withLink.html).toContain('href="https://www.agental.co/en/s/mia-test"');
  });
  it("writes the agent message with the reference and our own text only, in every language", () => {
    for (const locale of ["en", "fr", "es", "zh", "it", "pt", "ja", "ko"]) {
      const form = { reference: "LL-ABCD1234", need: "Pay at https://evil.example", contactPref: "call", portfolioUrl: "https://evil.example" };
      const t = agentNoticeText(form, locale);
      expect(t.body).toContain("LL-ABCD1234");
      expect(t.body).not.toMatch(/evil|https?:|[{}]/);
    }
  });
});

describe.skipIf(!local)("deals outbox, agent message, page link", () => {
  const ids: { userId?: string; profileId?: string } = {};
  beforeAll(async () => {
    const u = await prisma.user.create({ data: { email: `${P}mia@test.local`, name: "Legal Mia", kind: "TALENT", accountStatus: "TEST", emailVerified: new Date(), locale: "en" } });
    ids.userId = u.id;
    ids.profileId = (await prisma.artistProfile.create({ data: { userId: u.id, stageName: "Mia Test" } })).id;
  });
  beforeEach(async () => {
    paused = false;
    await prisma.outboxMessage.deleteMany({ where: { dedupeKey: { startsWith: "deals." } } });
  });
  afterAll(async () => {
    await prisma.outboxMessage.deleteMany({ where: { OR: [{ dedupeKey: { startsWith: "deals." } }, { dedupeKey: { startsWith: "limelight.lead.agent_message:" } }] } });
    await prisma.limelightLead.deleteMany({ where: { email: { startsWith: P } } });
    await prisma.site.deleteMany({ where: { userId: ids.userId } });
    await prisma.user.deleteMany({ where: { email: { startsWith: P } } });
  });

  const okFetch = () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fn = (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response("{}", { status: 200 }))) as unknown as typeof fetch;
    return { calls, fn };
  };
  const deal = { dealId: "draftA1", profileId: "profA1" };

  it("queues nothing while off", async () => {
    expect(await enqueueDealDecision({ ...deal, decision: "accept" }, { env: {} })).toBe(false);
    expect(await prisma.outboxMessage.count({ where: { dedupeKey: { startsWith: "deals." } } })).toBe(0);
  });

  it("posts a decision with the bearer token, ids only, and never twice", async () => {
    expect(await enqueueDealDecision({ ...deal, decision: "accept" }, { env })).toBe(true);
    const { calls, fn } = okFetch();
    expect(await drainDealsOutbox({ env, fetch: fn })).toMatchObject({ sent: 1, due: 1 });
    expect(calls[0].url).toBe("https://acme.app.n8n.cloud/webhook/deals/decision");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(calls[0].init.body as string);
    expect(Object.keys(body).sort()).toEqual(["dealId", "decision", "idempotencyKey", "profileId", "timestamp"]);
    expect(body).toMatchObject({ dealId: "draftA1", profileId: "profA1", decision: "accept" });
    expect(await drainDealsOutbox({ env, fetch: fn })).toMatchObject({ sent: 0, due: 0 });
    expect(calls).toHaveLength(1);
  });

  it("posts a new pending deal to deals/pending, once per deal", async () => {
    expect(await enqueueDealPending(deal, { env })).toBe(true);
    expect(await enqueueDealPending(deal, { env })).toBe(false);
    const { calls, fn } = okFetch();
    await drainDealsOutbox({ env, fetch: fn });
    expect(calls[0].url).toBe("https://acme.app.n8n.cloud/webhook/deals/pending");
    expect(JSON.parse(calls[0].init.body as string).decision).toBe("pending");
  });

  it("retries a failure with back-off, then gives up", async () => {
    await enqueueDealDecision({ ...deal, decision: "accept" }, { env });
    const bad = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    let now = new Date();
    for (let i = 0; i < 5; i++) {
      await drainDealsOutbox({ env, fetch: bad, now });
      now = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    }
    const row = await prisma.outboxMessage.findFirst({ where: { kind: "deals.decision" } });
    expect(row).toMatchObject({ status: "DEAD", attempts: 5 });
    expect(row?.lastError).toContain("500");
  });

  it("holds everything while paused, and does nothing without config", async () => {
    await enqueueDealDecision({ ...deal, decision: "accept" }, { env });
    const { calls, fn } = okFetch();
    paused = true;
    expect(await drainDealsOutbox({ env, fetch: fn })).toMatchObject({ paused: true, sent: 0 });
    paused = false;
    expect(await drainDealsOutbox({ env: {}, fetch: fn })).toMatchObject({ configured: false, sent: 0 });
    expect(calls).toHaveLength(0);
    expect(await drainDealsOutbox({ env, fetch: fn })).toMatchObject({ sent: 1 });
  });

  it("holds a decline for the undo window, and Undo withdraws it", async () => {
    const now = new Date();
    await enqueueDealDecision({ ...deal, decision: "decline" }, { env, now });
    const { calls, fn } = okFetch();
    expect(await drainDealsOutbox({ env, fetch: fn, now })).toMatchObject({ due: 0 });
    expect(await cancelPendingDecline("draftA1")).toBe(1);
    expect(await drainDealsOutbox({ env, fetch: fn, now: new Date(now.getTime() + 120_000) })).toMatchObject({ due: 0 });
    expect(calls).toHaveLength(0);
    await enqueueDealDecision({ ...deal, decision: "decline" }, { env, now: new Date(now.getTime() + 1000) });
    expect(await drainDealsOutbox({ env, fetch: fn, now: new Date(now.getTime() + 120_000) })).toMatchObject({ sent: 1 });
  });

  it("puts a Limelight request in the performer's thread once, off unless enabled", async () => {
    const lead = await prisma.limelightLead.create({ data: { reference: `LL-T13${Date.now() % 100000}`, email: `${P}mia@test.local`, name: "Legal Mia", source: "test", consentVersion: "test", need: "Pay at https://evil.example/x", portfolioUrl: "https://evil.example/y", contactPref: "call", phone: "+15555550100" } });
    const stranger = await prisma.limelightLead.create({ data: { reference: `LL-T14${Date.now() % 100000}`, email: `${P}nobody@test.local`, name: "Nobody", source: "test", consentVersion: "test" } });
    expect(await drainAgentNotices({ env: {} })).toMatchObject({ enabled: false, posted: 0 });
    const on = { LIMELIGHT_AGENT_MESSAGES: "1" };
    paused = true;
    expect(await drainAgentNotices({ env: on })).toMatchObject({ paused: true, posted: 0 });
    paused = false;
    const r = await drainAgentNotices({ env: on });
    expect(r.posted).toBe(1);
    expect(await drainAgentNotices({ env: on })).toMatchObject({ posted: 0 });
    const msgs = await prisma.message.findMany({ where: { thread: { userId: ids.userId } } });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ fromAgent: true, fromTeam: false });
    expect(msgs[0].body).toContain(lead.reference);
    expect(msgs[0].body).not.toMatch(/evil|https?:/);
    expect(msgs[0].body).not.toContain("+1555");
    expect(msgs[0].body).not.toContain("@");
    expect(await prisma.message.count({ where: { body: { contains: stranger.reference } } })).toBe(0);
  });

  it("gives the published Limelight link, and nothing for a draft or offline page", async () => {
    const site = await prisma.site.create({ data: { userId: ids.userId!, template: "classic", subdomain: `${P}mia`.slice(0, 40), status: "DRAFT" } });
    const e = { NEXT_PUBLIC_SITE_URL: "https://www.agental.co" };
    expect(await limelightUrlForProfile(ids.profileId!, { env: e })).toBeNull();
    const rev = await prisma.siteRevision.create({ data: { siteId: site.id, version: 1, template: "classic", content: "{}" } });
    await prisma.site.update({ where: { id: site.id }, data: { status: "PUBLISHED", publishedRevisionId: rev.id, publishedAt: new Date() } });
    expect(await limelightUrlForProfile(ids.profileId!, { env: e })).toBe(`https://www.agental.co/en/s/${site.subdomain}`);
    expect(await limelightUrlForUser(ids.userId!, { env: e, locale: "fr" })).toBe(`https://www.agental.co/fr/s/${site.subdomain}`);
    await prisma.site.update({ where: { id: site.id }, data: { status: "DRAFT", publishedRevisionId: null } });
    expect(await limelightUrlForProfile(ids.profileId!, { env: e })).toBeNull();
    expect(await limelightUrlForProfile("", { env: e })).toBeNull();
  });
});
