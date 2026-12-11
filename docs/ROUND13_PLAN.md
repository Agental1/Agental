# Round 13 plan (2026-12-10)

Written after reading the docs, the n8n exports, the live n8n account (through its API) and the app code. Before round 13 the live site is Version 79 (`v0.6.44.0`, tag `before-round-13`).

## Real state of each link

| Link | State | Where |
|---|---|---|
| Green button queues a search (slots, quotas) | Working | `src/lib/role-search.ts` |
| n8n claims a queued search | Built, off | `src/app/api/n8n/casting/claim`, switch `search.run` off, no shared secret in n8n |
| Claim and completion retries | Built | Same `executionId` gets the same rows back; one completion per search; unique keys on run, brief and draft |
| Research in n8n (search, page check, extraction, scoring) | Built, never run for real | Inside "Agental Beta V2 - Direct Replies"; Perplexity and OpenAI credentials bound, app nodes have no credential |
| Briefing per role | Missing | Neither the workflow nor the app has the field |
| Draft application | Partial | The app builds a template; no written draft from the research |
| Roles in Applications, Get more details, Accept, Decline | Built | `found-role-card.tsx`, `role-response.tsx` |
| Match score and reasons shown | Missing | Stored in raw JSON only |
| "Roles found" bell and email | Missing | Completion never creates the notification |
| Failed search shown to the performer in plain words | Missing | Admin sees it, the performer does not |
| Late completion (after 30 minutes) | Broken | Roles and cost are dropped |
| Cost per search and per provider in the admin | Built | `admin/recherches`, `admin/ia` |
| Per-search ceiling | Half built | The app records an overspend after the fact; the workflow never stops itself |
| "Run searches" for chosen accounts only | Missing | The switch is on or off for everyone |
| Limelight request reaches the agent | Missing | Email to the team only |
| Limelight link in the agent's emails | Missing | |
| Deals accepted or declined reach `deals/pending`, `deals/decision` | Missing | No code; the old n8n bridge is archived |
| Email replies drafted, staff approves, app sends | Built, off | `inbox/claim`, `inbox/draft`, Admin > Replies to approve |
| Agent in Messages: rules, then Haiku, then handoff | Built, rules only | No Claude key in Vercel; the level that answered is not stored |
| Pause switch | Built | Completion route does not check it (kept on purpose: a finished search is recorded) |

## What in the prompt is out of date

1. There is no workflow named "Agental Beta V2". "Beta V2" is archived and n8n refuses edits to it. The casting path lives inside "Agental Beta V2 - Direct Replies". I will create "Agental Beta V2" as a copy that keeps only the casting path and leave email in "Direct Replies", so each can be turned on alone.
2. The routes are not "signed". They use a bearer secret (`N8N_SHARED_SECRET`) over HTTPS, with the execution id as the retry key. I keep that: it already prevents duplicates and is tested. A second signature adds little on a private secret.
3. "Claude key from round 12.1": no doc or code shows it was added to Vercel. To check once Vercel access is back.
4. Round 12.1 is not finished: group 3 (chat changes, voice notes) sits on two local branches, never pushed. It does not block this round and stays parked.
5. `chasques@usc.edu` must be reachable by the switch while production stays in test mode. I add an "only these accounts" list to "Run searches" (same pattern as the onboarding chat switch).
6. The sources stay at five US sites (Actors Access, Casting Networks, Backstage, Playbill, Project Casting). The app refuses any other host, which is the safe choice.
7. The Vercel CLI on this Mac was signed in to another account on 2026-12-10. No deploy is possible until Jérôme signs in again.
8. 67 screenshot files were deleted locally on 2026-11-28 (disk cleanup). I leave them uncommitted.

## Order I follow

1. **App, group 1** (branch `r13-g1`): allow-list on "Run searches", late completions kept, score, reasons, deadline and briefing stored and shown, "roles found" notification, failed searches shown to the performer, test guard that refuses a non-local database, Limelight link in the claim profile, deals routes.
2. **n8n, group 1**: new "Agental Beta V2" (casting only): one search at a time, ceiling guard before each paid call, briefing and written draft, no fixture domains. Stays inactive until the secret is in place.
3. **Founder commands**: Vercel sign-in, then one script that creates the shared secret in Vercel and n8n without showing it.
4. Quality check on three fictional performers through the workflow's webhook, then Preview test with `tester-talent`, then deploy group 1.
5. **Group 2**: answer library in `docs/ANSWERS.md` compiled to a typed file at build (a file is reviewable in a pull request and costs no database read; the admin "turn into a script" button writes overrides to the database). Router: script, then Haiku, then human. Level stored on each message.
6. **Group 3**: production for Test accounts and the allow-list, pause test, Opus review.
7. **Group 4**: `GO_LIVE.md` and the waiting list.
