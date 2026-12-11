# App and n8n: how they connect (round 7, Part C)

Workflows used: "Beta V2" (casting and website support) and "Beta V2 - Direct Replies"
(email replies). The exports stay outside this public repository
(`~/Downloads/agental-workflows/n8n/agental-pilot/`).

## C1. Today's flows (before round 7)

| Flow | UI action | Backend handler | Database record | Workflow run |
|---|---|---|---|---|
| Performer message | Messages, pick a topic, Send | `sendMessage` server action, then `replyAsAssistant` (`src/app/actions/messages.ts`) | `Message` in the performer's TEAM `Thread`; assistant answer as a `fromAgent` message; `Thread.waitingForTeamSince` on handoff | none: rules (or the Anthropic model if `ASSISTANT_MODEL_ENABLED`), no n8n |
| Staff reply | Admin, Messages, open thread, Send | `replyAsTeam` | `Message` with `fromTeam`; clears `waitingForTeamSince`; audit `message.team.reply` | none |
| Casting search | Dashboard, green "Start finding roles" | `startFindingRoles` then `startRoleSearch` (`src/lib/role-search.ts`) | `role_search_requests` row, status `queued` | none: rows stayed queued, nothing claimed them |
| Agental Find preview | Messages, choose Samantha or Adrian, Save | client state only (`agent-find-preview.tsx`) | none | none |

## C2 and C3. What round 7 adds

All n8n calls use `Authorization: Bearer <N8N_SHARED_SECRET>`; every route answers 404 while
the secret is not set (or shorter than 24 characters), 401 on a wrong one.

| Route | Called by (node) | Body | Answer |
|---|---|---|---|
| `POST /api/n8n/casting/claim` | Beta V2, "Claim Opted-In Profiles" | `{ limit, executionId }` | `{ jobs: [{ requestId, profile }], scheduled, canceled, mode }` |
| `POST /api/n8n/casting/complete` | Beta V2, "Record Scheduled Results" | `{ executionId, results: [{ requestId, status, roles }] }` | `{ results: [{ requestId, outcome, drafts }] }` |
| `POST /api/n8n/inbox/claim` | Direct Replies, "Claim Reply for This Message" | `{ threadId, messageId, executionId }` | `{ status: claimed or existing, threadId, messageId, claimId }` |
| `POST /api/n8n/inbox/complete` | Direct Replies, "Save Reply Receipt and Review Flag" | the workflow's receipt | `{ recorded, status, duplicate }` |
| `POST /api/n8n/inbox/review` | Direct Replies, "Queue Inbox Review" | `{ threadId, messageId, reason, queue, priority }` | `{ queued, status }` |

Rules the code enforces:

- **Eligibility twice.** At the click (Part A) and again at claim: a search whose account is no
  longer eligible is cancelled, never sent to n8n.
- **Atomic, idempotent.** Claim uses `FOR UPDATE SKIP LOCKED` and records the n8n execution id
  (`claimedBy`); a retried claim of the same execution gets the same rows. A completion is
  accepted once, only from the execution that claimed the row; a retry answers
  `already_recorded` and writes nothing.
- **Source links.** A role's source must be an https page on one of the casting sites the
  workflow searches (Actors Access, Casting Networks, Backstage, Playbill, Project Casting);
  the performer sees the host name next to the link.
- **Minimum data.** The profile sent is: profile id, country, adult flag, city, languages,
  skills (specialty kinds and tags), preferred project types. No name, email, birth date, media
  or contact detail.
- **Model output is checked.** Each ranked role is validated (https source URL, lengths, at most
  8); anything else is dropped.
- **Drafts only.** Each role becomes a `Brief` (source `n8n-beta-v2`, with its source URL) and an
  `ApplicationDraft` in status `DRAFT`. The performer sees them in Applications, "Roles found
  for you", with the source link and the draft text. Nothing is sent or submitted.
- **States.** Performer (Applications) and admin (Applications and AI jobs) see queued, running,
  completed, failed, canceled. A failed or cancelled search gives the search back.
- **Six-hour search.** Each claim first queues one search per six-hour window for performers who
  turned it on (`User.autoSearchOptIn`), under the same gate and quota. There is no switch for
  performers in the UI yet.
- **Messages (C3).** With `AGENTAL_FIND_STAGING=1`, `N8N_SUPPORT_WEBHOOK_URL` (an
  `*.app.n8n.cloud` URL) and `N8N_SUPPORT_SECRET` (its own value, never the inbound secret), the
  assistant sends the question alone to the workflow's "Website Support Request" entry, for
  accounts marked Test only and under the assistant's daily cap. Its answer is posted; when it
  recommends a handoff, the thread is marked waiting first, then the answer and the handoff line
  are posted. A failure or an odd answer falls back to the in-app rules. The Agental Find preview
  stays UI-only.
- **Stale work.** A casting claim with no completion after 30 minutes is marked failed (the
  search is given back). An email claim with no receipt after 30 minutes appears in the admin
  list so it is never lost; staff press "Mark handled" once done in Gmail.
- **Email replies.** One claim per Gmail message (unique index), one receipt, review items
  listed in Admin, Messages, "Waiting for the Agental team". Only Gmail ids and reasons are
  stored.

## Round 13: the casting contract as of group 1

**Claim** `POST /api/n8n/casting/claim` `{ limit, executionId }` answers

```json
{ "jobs": [{ "requestId": "...", "profile": { "id": "...", "country": "US", "...": "..." } }],
  "scheduled": 0, "canceled": 0, "mode": "staging", "run": "allowlist", "budgetReached": false,
  "limits": { "costCeilingUsd": 0.5, "maxRoles": 8 } }
```

`limits` is in every answer, also the empty ones (`paused: true`, or `running: false` while
"Run searches" is off). The workflow must stop a search at `costCeilingUsd` and send at most
`maxRoles` roles (more are cut).

**Daily budget** (`SEARCH_DAILY_BUDGET_USD`, default 5, per UTC day). A claim hands out a search
only if today's recorded casting cost, plus the full `costCeilingUsd` for every running search,
for every search of today that timed out without reporting a cost, and for each search about to
be claimed, stays within it. Otherwise it hands out fewer or none, answers `budgetReached: true`,
and the admins are alerted once a day; the rest waits in the queue. One claim at a time (database
lock). If the cost cannot be read, the claim answers 503 and hands out nothing. The cap counts
what the workflow reports: a search that ignores `costCeilingUsd` can still pass it.

**Timeout sweep.** Every claim call first marks searches running for more than 30 minutes as
failed, also while paused or off.

**Failed but paid for.** A failed or canceled search with a recorded cost gives its place in the
allowance back, but its slot still waits the plan's gap (6 hours) before the next start.

**"Run searches"** (Admin > Controls, AppSetting `search.run`, `{ mode, allowlist }`):
`off` (default; also what a missing or unreadable value means), `allowlist` (only the searches
of the listed accounts are handed out), `on` (every eligible search). Entries are an email or
`sha256:<hex of the lowercased email>`. A listed real account runs in test mode
(`WORKFLOW_MODE` unset) even though it is not marked Test; every other check (verified email,
adult, 100% profile, opt-in, not spam, staff or revoked) still applies, unlisted real accounts
still wait in test mode, and a Test account never runs in live, listed or not. Every change is
audited (`admin.searchRun.off|listedOnly|on`, `admin.searchRun.allowlist`, hashed entries
counted, never written).

**Completion** `POST /api/n8n/casting/complete` `{ executionId, results: [{ requestId, status,
roles, usage }] }`. `status`: `completed`, `no_verified_matches`, `cost_ceiling` (failed with
the ceiling mark, the partial `usage` is recorded), `ineligible_pilot` (canceled), anything
else is a failure with that short reason. One role may carry:

```json
{ "rank": 1, "roleKey": "project|role", "project": "...", "role": "...",
  "sourceUrl": "https://www.backstage.com/...",
  "city": "Los Angeles", "remote": false, "category": "film",
  "deadline": "2027-02-01",
  "score": 87,
  "reasons": ["Plays the age range", "Lives in the city"],
  "briefing": "A short note for this performer, at most 1500 characters.",
  "draft": { "subject": "...", "body": "...", "route": "email" },
  "production": "...", "description": "...", "startsOn": "2027-01-10", "endsOn": "2027-01-14",
  "pay": { "paid": true, "rateUsd": 250, "text": "$250 a day" }, "union": "SAG-AFTRA",
  "submission": { "questions": ["..."], "videos": ["..."] } }
```

- `score` 0 to 100 (rounded; out of range is dropped, the role kept). `reasons` at most 6
  (more are cut), each at most 200 characters. `briefing` at most 1500 characters (longer is
  cut). `deadline` a date (`YYYY-MM-DD`, shown as a date) or a short text such as "Rolling"
  (at most 80 characters, shown as written).
- Score, reasons and briefing are stored on the performer's `ApplicationDraft` (never on the
  shared `Brief`); the deadline on the `Brief`. The performer sees them on the role card and
  under "Get more details". `draft {subject, body}` stays the team's note on the draft.
- The source host allow-list is unchanged (the five casting sites); any other host drops the role.
- **No links in role text.** Web addresses and email addresses are taken out of `briefing`,
  `reasons` and `pay.text` by the app (`src/domain/strip-contacts.ts`), whatever n8n sends.
- **Late completion.** Up to 2 hours after the claim, a completion that arrives after the
  30-minute timeout, from the execution that claimed the search, is recorded (roles, drafts, usage) and the search becomes
  done. From any other execution it answers `already_recorded` and writes nothing. Once
  recorded, a retry answers `already_recorded`: one WorkflowRun, one draft per role, one
  AiUsage row per provider. After 2 hours, or when the performer's other searches already fill
  the allowance, it answers `too_late`: the cost is recorded, the roles are dropped, and the
  search stays failed. The workflow should treat `too_late` like `already_recorded`.
- **Roles found.** A completion with at least one role writes one `ROLE_FOUND` notification for
  the search (payload `{ search, count, role, roles }`), once; drafts written by a search no
  longer notify one by one (other drafts still do, through the trigger). The bell and the daily
  digest read it.
- **Failed and canceled searches** are shown to the performer for a week with a reason in plain
  words (cost ceiling, timed out, provider error, no results, not eligible, no profile,
  canceled, other), never the stored error; Admin > AI searches shows both.

## Variables (Vercel, Preview first; the owner pastes them)

| Name | Value |
|---|---|
| `N8N_SHARED_SECRET` | random, at least 24 characters (`openssl rand -base64 32`); the same value goes in the n8n Header Auth credential as `Bearer <value>` under the header name `Authorization` |
| `WORKFLOW_MODE` | unset (staging: test accounts only) or `live` (approved accounts only) |
| `SEARCH_DAILY_BUDGET_USD` | optional, default `5`: the most all searches may cost in a UTC day; `0` stops every search |
| `AGENTAL_FIND_STAGING` | `1` to let n8n answer Messages (staging only) |
| `N8N_SUPPORT_WEBHOOK_URL` | the workflow's "Website Support Request" webhook URL (`*.app.n8n.cloud`) |
| `N8N_SUPPORT_SECRET` | a second random value, different from `N8N_SHARED_SECRET`; the same value goes in the n8n Header Auth credential of the "Website Support Request" webhook |
| `ADMIN_EMAILS` | optional; unset means contact@agental.co is the only admin in production |

## Can people email us from the app today?

Not through a form or a link. The address contact@agental.co appears as plain text in three
places: the Limelight student price line and the privacy page (twice). Messages is the in-app
channel. Emails sent to the team mailbox are the separate Gmail channel handled by the Direct
Replies workflow; the app has no Gmail trigger.

## Round 13, group 1b: the three site links (all off until their variable is set)

| Link | Variable(s) | What it does |
|---|---|---|
| Deals | `N8N_DEALS_WEBHOOK_BASE` (https, `*.app.n8n.cloud`, paths `deals/pending` and `deals/decision` are added), `N8N_DEALS_TOKEN` (24+ characters, sent as `Authorization: Bearer`) | A performer's Accept or Decline on a found role queues a post (`OutboxMessage` kinds `deals.pending`, `deals.decision`; no new table). Drained after the click, after a casting completion, and by `/api/cron/notify` and the daily `/api/cron/ai-spend`; retried with back-off, five tries, then DEAD. A decline is posted 65 s later so "Undo" withdraws it. The pause switch holds the posts. Payload: `dealId` (the ApplicationDraft id), `profileId`, `decision` (`pending`, `accept`, `decline`), `timestamp`, `idempotencyKey`; also an `Idempotency-Key` header. No name, phone or email. Code: `src/lib/n8n/deals.ts`. |
| Limelight request to the agent | `LIMELIGHT_AGENT_MESSAGES=1` | A request whose email address is a performer's account leaves an agent message in their Messages (subject "Limelight request"; the reference and our own fixed text only: the public form accepts any address, so nothing typed into it is posted). One per request (unique outbox key). Code: `src/lib/limelight/agent-notice.ts`. |
| Limelight link in emails | `LIMELIGHT_EMAIL_LINK=1` | The automatic emails (welcome, application update, replies, roles found) add "Your Limelight page: <link>" when the performer has a PUBLISHED page. Helpers `limelightUrlForProfile(profileId)` and `limelightUrlForUser(userId)` in `src/lib/limelight/page-url.ts`. |

`deals/pending` is queued by `src/lib/n8n/casting.ts` when it creates the draft. Not wired yet: the claim can return `limelightUrl: await limelightUrlForProfile(profileId)`.
