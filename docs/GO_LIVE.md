# Go-live checklist: switching production from test mode to live

Round 9, group 9 (2026-11-22). Production runs in **test mode** today: `WORKFLOW_MODE` is not set,
so the AI searches, the assistant's model, the automatic emails and the texts reach **Test accounts
only**, and both n8n workflows are inactive. This page is the list to finish before the founder
switches to live, then the exact steps. **Only the founder makes the switch.** The agent never sets
`WORKFLOW_MODE` and never activates a workflow.

Tick every line. If one cannot be ticked, do not switch.

## 1. Legal

- [ ] The Terms of Service (`docs/legal/TERMS_DRAFT.md`) reviewed by the lawyer, every `LAWYER:`
      point answered, and published (`TERMS_PAGE_ENABLED=true` in Vercel, then check
      www.agental.co/en/talents/conditions).
- [ ] The Privacy Policy reviewed by the lawyer (account security and abuse, cookies, retention,
      texts), including `docs/legal/ACCOUNT_MONITORING.md`.
- [ ] The text-message consent wording reviewed (TCPA), if texts will be on.

## 2. Keys, DNS and budgets (docs/HANDOFF.md, "Waiting for Jérôme")

- [ ] Resend: domain verified, `RESEND_API_KEY`, `EMAIL_FROM` = `Agental <contact@agental.co>`,
      `RESEND_WEBHOOK_SECRET` (W1 to W3).
- [ ] `CRON_SECRET` in Vercel (W6) and in GitHub Actions with the hourly workflow in place (W16).
- [ ] `N8N_SHARED_SECRET` in Production and the `Agental app (production)` credential in n8n (W8).
- [ ] `ANTHROPIC_API_KEY` (W10), with the Anthropic Console monthly limit set ($50 proposed).
- [ ] OpenAI monthly budget set at platform.openai.com ($50 proposed); Perplexity auto top-up off,
      balance about $20 (W11).
- [ ] Admin dashboard, AI accounts card: a monthly budget typed for each provider, so the 80% alert
      works (Admin > AI accounts then shows the share used).
- [ ] admin.agental.co answers over HTTPS and only to admins with two-factor (W4).

## 3. Every email tested (docs/EMAILS.md)

- [ ] Each row of `docs/EMAILS.md` tested on production with a Test account and an address the
      founder controls, the result written (inbox or spam) with the date.
- [ ] Admin > Emails shows them as delivered (the Resend webhook works).
- [ ] The D3 test passed (W13): one reply, in the original thread, after a click on Send.

## 4. Every test passed

- [ ] Provider test in n8n (`mode` = `providers`): OpenAI, Perplexity Search, Perplexity Context and
      Gmail green.
- [ ] The casting search end to end on staging with the three fictional performers, then on
      production with Test accounts: claim, ranked roles with sources and "Get more details",
      drafts, cost per provider in Admin > Applications and AI jobs, no search over its ceiling.
- [ ] The assistant on a Test account: the seven injection prompts in `docs/ASSISTANT.md` give the
      expected answers (results written there).
- [ ] The automatic emails approved one by one in Admin > Controls and received by a Test account.
- [ ] The full test suite passes on the commit being deployed.

## 5. The pause switch tested

- [ ] Admin > Controls > Pause everything: a Test account's search stays queued, the assistant
      answers in rules mode, no automatic email or text goes out, the Direct Replies workflow
      drafts nothing. Admin > Audit shows the pause. Then Resume, and each starts again. Note:
      emails that reach contact@agental.co during a pause are not drafted after Resume; answer
      them in Gmail.

## 5b. The "Run searches" switch (round 11.1)

- Admin > Controls > **Run searches** is off by default. While off, every search (the first
  automatic one at 100% and each click) is queued and stays there: the n8n claim returns an empty
  list, nothing reaches n8n, nothing costs money, and performers read "Your search is queued.
  Searches start soon: we'll let you know." with no start time.
- "AI searches are open to" now only decides who may queue; its default is "All verified performers
  at 100%". A search uses the plan's allowance when it starts; queued + running + used never passes it.
- [ ] Turn Run searches on (the confirmation box is required) only after section 4 passed. Even on,
      test mode still runs Test accounts only; real performers' searches wait for `WORKFLOW_MODE=live`.
      Admin > Audit shows `admin.searchRun.on` / `admin.searchRun.off`.

## 6. Accounts

- [ ] Junk accounts deleted or marked Spam in Admin > Accounts.
- [ ] The demo account with the admin role (W14) fixed.
- [ ] Decide which Test accounts stay Test (a Test account never runs in live mode).

## Round 13: opening searches to every verified performer (founder only)

Draft of 2026-12-10, before any real search has run. It replaces "The switch" below for searches. Figures marked "estimate" get replaced by the measured ones after the Test account searches.

**Before**
- [ ] The three fictional performers and the two Test account searches gave roles you would trust.
- [ ] Spending limits set at the providers, auto top-up off: OpenAI $50 a month, Perplexity $20, Anthropic $50 (proposals).
- [ ] n8n plan checked: "Agental Beta V2" wakes every 10 minutes, about 4,300 executions a month even when no search is due. If the plan allows fewer, set "Every Ten Minutes" to 30 minutes (about 1,440 a month).
- [ ] In n8n, "Agental Beta V2" points at https://www.agental.co with the credential "Agental app (production)" and is active.

**Open** (two things, because production is in test mode)
1. Vercel > agental > Settings > Environment Variables: add `WORKFLOW_MODE` = `live`, **Production** only, then redeploy. From then on Test accounts no longer run.
2. Admin > Controls > **Run searches**: choose On, tick the confirmation box, save.

**First month's budget (estimate)**: about $0.01 for a typical search and $0.07 at worst, so 1,000 searches cost about $13, at most $70. n8n's own subscription is extra. The app stops new searches for the day before spending can pass $5 (`SEARCH_DAILY_BUDGET_USD` in Vercel): raise it before opening to everyone if more than a few hundred searches a day are expected.

**First 48 hours, what to watch in the admin**
- Applications and AI jobs: searches move from queued to done; any Failed shows its reason; cost per search stays near the estimate.
- AI accounts: spend per provider against the budget.
- Messages, "Waiting for the Agental team", and Replies to approve: someone answers every day.

**Stop**: Admin > Controls > Run searches > Off stops new searches. **Pause everything** also stops the agent's AI and drafted replies. A search already running finishes and is recorded.

## The switch (founder only)

1. In Vercel > agental > Settings > Environment Variables, add `WORKFLOW_MODE` = `live` for
   **Production** only. Save.
2. Redeploy production (Vercel > Deployments > the current one > Redeploy), or ask the agent to
   redeploy. The variable is read when the site starts: nothing changes before the redeploy.
3. In n8n, open "Agental Beta V2 - Direct Replies" (and "Beta V2" if it was unarchived): check the
   app nodes point at **https://www.agental.co/api/n8n/...** with the production credential and no
   bypass header, then click **Active** (top right) on each workflow. ("Beta Test Settings" only
   drives the manual test runs; leave it on `providers`.)
4. Within six hours (the workflow claims searches every six hours): Admin > Applications and AI
   jobs shows searches claimed. Within the hour: Admin > Emails shows automatic emails (once their
   categories are approved); Admin > Replies to approve fills as emails arrive.
5. If anything looks wrong: Admin > Controls > **Pause everything** or turn **Run searches** off
   (both immediate), then tell the agent.

## Going back to test mode

Remove `WORKFLOW_MODE` (or set it to anything but `live`), redeploy, and set the two workflows
inactive in n8n. The pause switch works at any time without a redeploy.
