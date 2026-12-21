# Unjam: Unblock Assistant for Jira

> **Blocked work, meet the person who can unblock it.**

Dependency maps show the chain and stop. They tell you which issue is in the
way, then leave the hard part to you: figuring out who can actually open it,
writing the ask, and chasing it until something moves.

Unjam does that hard part. For every blocked issue it answers **who can
unblock this** with a ranked shortlist and the reasons behind every point,
drafts the request ready to send, shows the exact wording for confirmation,
posts it, and tracks it until
the work moves, following up on its own if nothing happens within the
configured SLA (48 hours by default). The ranking is deterministic and
explainable, built from Teamwork Graph and Jira signals with fixed weights,
not an LLM guess: the same data always produces the same answer, and every
point carries its reason.

Built for **Codegeist 2026** in the **Apps for Software Teams** category,
entered for the **Best apps with Teamwork Graph integration** bonus prize.
Teamwork Graph signals are core to the ranking, not decoration: assigned work
feeds availability, comment history feeds familiarity, and team membership
feeds team fit. When graph data is thin or a scope is not approved yet, Unjam
says so in the answer and ranks on the Jira signals it can read, rather than
pretending the picture is complete.

---

## The problem

A blocked Jira issue does not fail loudly. It just stops. Jira shows *what* is
blocking it, but not *who* can open it or *how* to ask them. The person waiting
has to hunt down the owner of the blocking issue in another team, guess who is
free, write the message, and chase follow-ups by hand. Dependency views and
stall diagnostics stop at showing the problem. None of them route the request
to the right person and follow through until the work moves again. That last
mile, from knowing the chain to getting a human to act on it, is where blocked
work actually loses its days.

## What Unjam does

For every blocked issue, Unjam runs the full action loop:

1. **Finds who can unblock it.** The blocking issue's owner, its recent
   contributors, and people who resolved similar work, ranked by a
   deterministic, explainable score: ownership 35, expertise 25, availability
   20, familiarity 10, team fit 10. Availability, familiarity, and team fit
   come from the Teamwork Graph; ownership and expertise come from Jira.
   Every point shows its reason, and partial answers are reported as partial.
2. **Drafts the ask.** A polite @mention comment naming the blocker, what is
   waiting on it, and what is being asked, ready to send as written.
3. **Sends it and tracks it until it moves.** The exact draft is always shown
   first, and sending is confirmation-gated on the server: a draft issues a
   short-lived token bound to that wording (including any extra message),
   and the send action refuses to post without it, or with wording that
   was added only at send time. Confirming posts the request on the
   blocking issue and starts tracking; a second send for the same issue is refused while a
   request is already tracked, unless the user explicitly asks to resend.
   A daily watch then follows up automatically if the blocker is still open
   when the configured SLA expires (on its next run after the expiry, so up
   to a day later). When the blocker clears, tracking ends, the waiting
   issue is notified, and the outcome is measured: how long the wait
   lasted, whether it cleared inside the SLA, and whether a follow-up
   had to be sent first. The project page shows those measured
   outcomes, and a person who has cleared two or more past requests
   carries that track record as a reason in later rankings. Impact is
   measured by the product itself, not claimed.
4. **Prices the wait.** A block-cost score from age, waiting count, deadline,
   and priority, with a plain-language sentence explaining the cost, so teams
   fix the most expensive blocker first.
5. **Traces the chain underneath.** Multi-hop blocker chains across projects
   and teams via `is blocked by` links, with cycle detection and safe limits.
   The chain is the input to the loop above, not the end product.

## Features

| Surface | What you get |
| --- | --- |
| **Jira issue panel** (Custom UI) | "Blocked by ORB-31: ask Priya, here is why": ranked unblockers with avatars, animated score rings, and reasons; the blocker chain; the draft; a **Review and send** button that opens the exact draft for confirmation before anything posts; live tracking status. Clear empty state when the issue is not blocked. |
| **Jira project page** (Custom UI) | All blocked work in the project, ranked by block cost: waiting issue, blocked by, age, waiting count, cost badge, and who to ask first, with sorting, filtering, and a summary of blocked / critical / open work plus measured request outcomes (requests cleared, median hours to clear, share inside the SLA). The blocked count is distinct blocked issues; rows are blocked pairs. |
| **Admin settings page** (Custom UI, Configure) | Jira admins set the follow-up SLA duration (default 48h), turn automatic follow-up on or off, and set the cost threshold that counts a blocker as "critical" on the board. The page also lists tracked requests (with an admin clear control), shows the last watch run, and can run the watch on demand. Reach it from Settings → Marketplace apps → Atlassian Administration Connected apps → Unjam → Configure. |
| **Rovo agent "Unjam"** | Ask in plain language: "Who can unblock this issue?", "What is the most expensive blocker in this project?", "Draft an unblock request for me." The agent always shows the draft and asks for confirmation before sending anything; the server refuses to send without the confirmation token for the draft that was shown. |
| **Rovo skill `unblock-playbook`** | A step-by-step playbook that orchestrates the six actions (trace, rank, weigh, draft, confirm, send, track), including SLA rules and edge cases. |
| **MCP tools (`rovo:mcp`)** | The same six actions exposed as MCP tools for custom agents in Rovo Studio and external MCP clients (Claude, Cursor, VS Code). |
| **Daily watch** (scheduled trigger) | Once a day, checks every tracked request: escalates past-SLA requests with a follow-up comment, and clears tracking (with a "cleared" comment) when the blocker resolves, recording the measured outcome of every real clear. |

## How it works

```
                        ┌─────────────────────────────┐
                        │  Jira issue panel (Custom UI)│
                        │  Jira project page (Custom UI)│
                        │  Admin settings (Custom UI) │
                        └──────────────┬──────────────┘
                                       │ invoke()
                        ┌──────────────▼──────────────┐
                        │   resolver.js               │
                        └──────────────┬──────────────┘
                                       │
   Rovo chat ──► Rovo agent "Unjam" ──►│  index.js (6 action handlers)
   Rovo Studio / MCP clients ──► rovo:mcp ──►│
   Daily schedule ──► scheduled.js ──►│
                                       ▼
                        ┌─────────────────────────────┐
                        │   plan.js: the unblock     │
                        │   engine (one engine, every │
                        │   surface)                  │
                        └──────┬──────────────┬───────┘
                    ┌──────────▼───┐  ┌───────▼────────┐
                    │ chain.js     │  │ candidates.js  │
                    │ traceBlockers│  │ buildCandidates│
                    └──────┬───────┘  └───────┬────────┘
                           │                  │
                    ┌──────▼───────┐  ┌───────▼────────┐
                    │ scoring.js   │  │ draft.js       │
                    │ (pure,       │  │ (pure, ADF     │
                    │ deterministic)│ │ comment drafts)│
                    └──────────────┘  └────────────────┘
                           │                  │
                    ┌──────▼──────────────────▼───────┐
                    │  jira.js (Jira REST)            │
                    │  twg.js  (Teamwork Graph API)   │
                    │  tracking.js (Forge storage)    │
                    └─────────────────────────────────┘
```

One engine, five surfaces: the issue panel, the project page, the admin
settings page, the Rovo agent, and the MCP tools all run the same
`buildUnblockPlan` / `buildProjectBlocks` logic. The Rovo skill is the
playbook that tells the agent how to sequence the actions; the daily watch is
the only piece that runs without a user present (as the app, so it uses Jira
REST only; Teamwork Graph is user-scoped).

### Forge modules used

| Module | Key | Why |
| --- | --- | --- |
| `jira:issuePanel` | `unjam-issue-panel` | The unblock answer where the blocked work lives: on the issue itself. |
| `jira:projectPage` | `unjam-project-page` | The project-wide view: every blocked issue ranked by what the wait costs. |
| `jira:adminPage` | `unjam-admin-page` | Admin settings (Configure page): SLA duration, follow-up on/off, critical cost threshold. |
| `rovo:agent` | `unjam-agent` | Plain-language access to the same engine ("Who can unblock this?"). |
| `action` × 6 | `get-blockers`, `find-unblockers`, `get-block-cost`, `draft-unblock-request`, `send-unblock-request`, `get-request-status` | The executable capabilities the agent, the skill, and MCP all share. Five read-only (`GET`), one write (`CREATE`, confirmation-gated by a server-issued draft token). |
| `rovo:skill` | `unblock-playbook` | The multi-step playbook: trace → rank → weigh → draft → confirm → send → track, plus SLA and edge-case rules. |
| `rovo:mcp` | `unjam-mcp` | Exposes the six actions as MCP tools for Rovo Studio agents and external AI clients. |
| `scheduledTrigger` | `unjam-daily-watch` | Daily SLA watch: escalate past-SLA requests, clear resolved ones. |
| `function` × 8 | `resolver`, the six action functions, `watch` | Backing functions for the UI resolver, the Rovo actions, and the daily watch. |

## The scoring model

Both scores are **deterministic and explainable**: no LLM guessing. Every
recommendation carries human-readable reasons, and every answer carries `notes`
for sources that could not be read (a declined scope, a rate limit, missing
data). Partial answers are reported as partial, never presented as complete.

### Unblocker score (0–100)

| Signal | Weight | How it is scored (raw 0–100, then weighted) |
| --- | --- | --- |
| **Ownership** | 35 | Assignee of the nearest (depth-1) blocker = 100; its reporter = 63; assignee of a deeper blocker = 57; its reporter = 34; commenter/expert only = 0. |
| **Expertise** | 25 | Resolved similar issues (same components/labels): ≤30 days old count 1.0, 31–90 days 0.6, older 0.3. Value = min(100, weighted count × 16). |
| **Availability** | 20 | Measured open items right now: 0-2 = 100; 3-5 = 70; 6-9 = 40; 10+ = 15. When workload rows cannot be read (including an empty graph response, which is treated as unreadable, never as zero workload), availability is a neutral 50 estimate, marked not read in the breakdown and named in the partial-data banner. |
| **Familiarity** | 10 | Comments on the blocker or waiting issue in the last 90 days: 3+ = 100; 1–2 = 60; 0 = 0. |
| **Team fit** | 10 | Same team as the waiting issue's reporter/assignee = 100; same team as the blocker's assignee = 60; none/unreadable = 0 + note. |

`total = Σ (signal value / 100 × weight)`, rounded to the nearest whole number.

Example reasons a user actually sees: *"Owns the blocking issue ORB-31"*,
*"Resolved 6 similar issues in the last 90 days"*, *"Only 2 open items right
now"*, *"Commented on this blocker 3 days ago"*, *"Same team as the reporter"*.

### Block-cost score (0–100)

| Driver | Max points | How it is scored |
| --- | --- | --- |
| **Age** | 40 | 0–2 days = 5; 3–7 = 15; 8–14 = 25; 15–30 = 33; 30+ = 40. |
| **Waiting** | 30 | 0 waiting = 0; 1 = 8; 2–3 = 16; 4–6 = 23; 7+ = 30. Unknown count = 8 + note. |
| **Deadline** | 20 | Overdue = 20; due within 7 days = 14; within 30 days = 7; otherwise/no due date = 0. |
| **Priority** | 10 | Highest = 10; High = 7; Medium = 4; Low/Lowest = 1; none = 3. |

Labels: **Low** (<25), **Medium** (25–49), **High** (50–74), **Critical** (75+).

## Setup / installation (for judges)

> These steps need an Atlassian login and are run by the submitter. Judges
> install from the installation link in the Devpost submission. See
> [docs/JUDGE_SETUP.md](docs/JUDGE_SETUP.md) for the judge-facing walkthrough.

1. **Get a site.** The panel, board, admin settings, and MCP tools work on
   any free Jira site. The Rovo agent needs a Rovo-enabled site, such as a
   Codegeist dev site or a Premium plan; a generic fresh free site does not
   include Rovo, so that surface is shown in the demo video.
2. **Deploy the app.** The manifest already carries its registered `app.id`.
   Build the UI (`npm run build:ui`), then `forge deploy -e production`.
3. **Create the installation link.** Developer console → Distribution →
   Sharing (not "Sharing within organization") → select Jira → copy the link.
   The app declares **no license key** in its manifest, which is what makes
   installation-link sharing possible.
4. **Install.** A site admin opens the installation link and installs Unjam on
   their site. Unjam requests 9 scopes (see below); scopes that touch the
   Teamwork Graph need **org admin approval**, and scope changes take about a
   minute to propagate.
5. **Load the demo data** (one click): create an empty Jira space (Jira now
   calls projects Spaces; use the **+** icon and choose **Blank space** so no
   sample issues are seeded) with key ORB, open its Unjam board tab, and click
   **Load demo data**. After installing, close the install dialog and reload
   Jira for the Unjam tab to appear. About five minutes from installation
   link to a working board and a sent request on a fresh site, about three
   if the site and an empty ORB space already exist. Five ORB
   issues and four `is blocked by` links appear. The judge walkthrough is in
   [docs/JUDGE_SETUP.md](docs/JUDGE_SETUP.md); the full scenario is in
   [docs/DEMO_DATA.md](docs/DEMO_DATA.md).

### Scopes requested

| Scope | Why |
| --- | --- |
| `read:jira-work` | Read issues, links, and statuses. |
| `read:jira-user` | Resolve people by name; check the invoking user's permissions for admin-only actions (settings, manual watch, demo data). |
| `write:jira-work` | Post unblock requests, follow-ups, and "cleared" comments; create and link the five demo issues when an admin loads the optional demo data. |
| `storage:app` | Track sent requests and their SLA state; store site settings and short-lived draft confirmation tokens. |
| `read:graph:issue:jira` | Teamwork Graph: assigned work items (workload). |
| `read:graph:issue-status:jira` | Teamwork Graph: work-item status for the workload filter. |
| `read:graph:issue-comment:jira` | Teamwork Graph: who commented on a blocker (familiarity). |
| `read:graph:user:atlassian` | Teamwork Graph: user identity in graph queries. |
| `read:graph:team:atlassian` | Teamwork Graph: team membership (team fit). |

No egress: Unjam never calls an external service, and all data stays inside
the Atlassian site, with one admin-controlled exception: if an admin enables
Atlassian's MCP server and connects an external AI client, action results are
delivered to that client when it invokes them, the same way Jira data reaches
any connected MCP client.

## How to use

### Issue panel

Open any Jira issue. On your first visit the panel hides behind the
app-actions grid icon at the top right of the issue; after that first
activation **Unjam** appears above the Activity section. If the issue is
blocked you see the primary blocker, the ranked unblockers (avatar, score,
reasons), the blocker chain, and a read-only preview of the draft request.
**Review and send** on a person's card is the only send entry point: it shows
the exact draft first, and nothing posts until you confirm it. Confirming
posts the comment on the blocking issue and starts tracking. While a request
is tracked, the send button is disabled and the already-sent state is shown. If the issue is not
blocked, the panel says so plainly; if a blocker could not be read, it shows
a partial-data banner instead of an all-clear.

### Project page

Open the project and click the **Unjam - Blocked Work** tab. Every blocked
pair in the project, ranked by block cost, with its blocker, age, waiting
count, cost badge, and who to ask first (the blocker assignee, or its
reporter when unassigned; the ranked list lives in the issue panel). The
summary counts distinct blocked issues. Sort by cost, age, or waiting count,
and filter by key or summary text.

### Admin settings

A Jira admin opens **Settings → Marketplace apps → Atlassian Administration
Connected apps → Unjam → Configure** (the page is not in the Apps sidebar or
admin search) to change the follow-up SLA (default 48 hours), turn
automatic follow-up on or off, and set the cost threshold that counts a
blocker as "critical" on the board. Settings apply to requests sent after
saving; requests already in flight keep the SLA they were sent with.

### Rovo agent

On a Rovo-enabled site (a Codegeist dev site or a Premium plan; a generic
fresh free site does not include Rovo), open Rovo chat, choose **Browse
agents**, and pick **Unjam**. Try:

- *"Who can unblock this issue?"* (with an issue open)
- *"What is the most expensive blocker in this project?"*
- *"Draft an unblock request for me."*
- *"What is blocking ORB-42?"*

The agent shows the draft and asks for confirmation before sending anything, and the server enforces it with the draft confirmation token.

### MCP endpoint

Each installation exposes the six tools at:

```
https://mcp.atlassian.com/forge/<appId>
```

where `<appId>` is the UUID portion of `app.id` in `manifest.yml`. External
exposure is disabled by default: a site or org admin enables it per
installation in Atlassian Administration → Apps → Sites → Connected apps.
Once enabled, add the URL as a remote MCP server in Claude, Cursor, or VS Code
and authorize with OAuth.

## Demo data

The demo scenario is the fictional **ORB (Orbit Mobile)** project: a mobile
app release held up by a chain of blockers: a crashing checkout, a
rate-limited payments API, and an unassigned legal approval. Full details
(issues, people, links, and what Unjam should conclude for each) are in
[docs/DEMO_DATA.md](docs/DEMO_DATA.md); the video script is in
[docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

## Bonus mapping

Unjam is entered for **Best apps with Teamwork Graph integration** only:
the graph supplies the people signals behind every ranking. It is not
entered for the Rovo Agents or Atlassian MCP bonus prizes. Those rows
below describe qualifying surfaces the product also ships, on the same
engine, so a judge can see the full surface area without mistaking them
for entered bonuses.

| Surface | How it works |
| --- | --- |
| **Teamwork Graph (entered bonus)** | Consumes the Teamwork Graph API (`requestTeamworkGraph`) for the people signals behind every recommendation: assigned work (workload), commenters (familiarity), and team membership (team fit). The graph is the reason the ranking knows about *people*, not just issues. |
| **Rovo Agents (qualifying surface, not an entered bonus)** | A full Rovo agent (`rovo:agent`) with a file-based prompt, three conversation starters, six actions, and a `rovo:skill` playbook that orchestrates them, not a single-action demo. |
| **Atlassian MCP (qualifying surface, not an entered bonus)** | A `rovo:mcp` module exposing the same six actions as MCP tools, usable from Rovo Studio agents and external MCP clients at `https://mcp.atlassian.com/forge/<appId>`. |

## Tested by an outside volunteer

On 21 December 2026, Maskur, an outside volunteer who is not on this project, installed Unjam from the installation link on his own fresh free Jira site and ran the judge path end to end. From clicking the installation link to seeing the demo board took about four minutes, separate from creating the site. The board ranked the demo blockers by cost at 45, 34, 32, and 24, the panel named him as the person to ask with its reasons, and the draft preview matched the comment that posted, with tracking shown afterwards. In his words: "The draft is polite and clear, and I would send it as written to a coworker. The preview before sending matched the comment that finally posted, and that reassured me because there was no hidden text." He would keep Unjam installed if his team often waits on other teams, and asked for the score arithmetic to be explained more clearly; the panel's Why this score breakdown shows each factor's points against its maximum, and those points sum to the total. For honesty: his browser steps were assisted by his own AI assistant, while the account, verification, and final decisions were his, so the setup time is not a pure first-time-alone measurement. Rovo was not available on his free site, so that surface was not part of his test.

## Limitations and verification items

Honest notes, because judges should know what is verified and what is not:

- **JQL `linkedIssues` direction semantics, VERIFIED 14 Nov 2026 on the live
  dev site.** The waiting-count query uses
  `issue in linkedIssues("KEY", "blocks")`: `linkedIssues` reads the link
  description from the *given* issue's point of view, so `"blocks"` returns
  the issues blocked *by* KEY (the ones waiting on it). On the ORB demo
  data, `countWaitingOn("ORB-3")` correctly returns ORB-2 and ORB-4, while
  `"is blocked by"` would return the issues blocking KEY instead. The main
  chain traversal does **not** depend on it (it uses `issuelinks` from the
  issue REST API).
- **`forge lint` passes clean.** Run 14 Nov 2026 after login: "No issues
  found." (The local validator, `npm run validate`, replicates the main checks
  for offline use.)
- **SLA is configurable (since the Custom UI rebuild, 14 Nov 2026).** A Jira
  admin sets the follow-up SLA (1–720 hours, default 48), the automatic
  follow-up on/off switch, and the critical cost threshold (default 75) on
  the Configure page. The previous UI Kit frontend is preserved on the
  `uikit-fallback` branch.
- **Scheduled trigger timing is per-installation.** The daily watch starts
  about 5 minutes after deploy and then runs at a consistent time per
  installation; the exact hour cannot be chosen.
- **Rovo needs a Rovo-enabled site.** On a generic fresh free site the Rovo
  agent and skill are unavailable, and the demo video shows that surface
  instead. The issue panel, board, admin settings, MCP tools, and daily watch
  all work on the free site.
- **Teamwork Graph is Preview.** Curated queries only, 25 rows per page, and a
  missing scope silently drops rows; Unjam reports unreadable sources in
  `notes` rather than pretending the data is complete.

## Project structure

```
unjam/
  manifest.yml                 Forge manifest: modules, resources, scopes
  package.json
  README.md
  src/
    index.js                   Rovo action handlers (thin)
    resolver.js                Custom UI resolver (panel, board, settings)
    scheduled.js               Daily watch handler
    lib/
      forge-clients.js         Forge API adapters (asUser/asApp Jira + TWG)
      twg.js                   Teamwork Graph client + curated queries
      jira.js                  Jira REST client
      chain.js                 Blocker-chain traversal
      candidates.js            Unblocker candidate gathering
      scoring.js               Pure scoring (unblocker + block cost)
      draft.js                 Pure draft builders (ADF comments)
      tracking.js              Request tracking (storage injected)
      settings.js              Admin settings (SLA, follow-up, threshold)
      plan.js                  Orchestrator: buildUnblockPlan, buildProjectBlocks
      permissions.js           Server-side admin authorisation for privileged methods
      consent.js               Forge consent error handling
      demo-data.js             One-click ORB demo scenario loader
      draft-token.js           Draft confirmation tokens (30 min, single use)
      watch.js                 Daily SLA watch (escalate, clear, ghost cleanup)
  static/
    unjam-ui/                  Custom UI: one Vite + React project, three
      package.json               entries (issue panel, project page, admin
      vite.config.js             settings). Build with `npm run build:ui`
      issue-panel.html           before `forge deploy`; Forge serves
      project-page.html          static/unjam-ui/build/
      admin-page.html
      src/
        shared/                Design tokens, bridge helpers, components
        issue-panel/           Issue panel app
        project-page/          Project board app
        admin/                 Admin settings app
  assets/
    icon.svg                   App icon
  prompts/
    agent.md                   Rovo agent prompt
  skills/
    unblock-playbook/SKILL.md  Rovo skill playbook
  scripts/
    validate-manifest.mjs      Local manifest validator (forge lint stand-in)
    smoke.mjs                  End-to-end smoke run against fake clients
  test/                        Jest tests (pure logic + fake clients)
  docs/
    DEMO_SCRIPT.md             Video demo script (< 5 minutes)
    JUDGE_SETUP.md             Judge installation + walkthrough
    DEMO_DATA.md               ORB demo scenario, fully specified
```

## Testing

```bash
npm test            # Jest: 200+ tests over pure logic (scoring, chain, draft,
                    # candidates, tracking, settings, plan), handler guards
                    # (admin gates, confirmation tokens, dedupe, ghosts), and
                    # TWG client tests with fake clients
npm run smoke       # End-to-end smoke run: plan, draft, send, escalate, report
npm run validate    # Local manifest validator (see scripts/validate-manifest.mjs)
npm run build:ui    # Build the Custom UI frontends (Vite), required before
                    # `forge deploy`; Forge serves static/unjam-ui/build/
```

`forge lint`, `forge deploy`, and `forge install` require a logged-in Forge CLI
and are run by the submitter outside this sandbox.

## License note

No license key is declared in `manifest.yml` **by design**: apps with a license
cannot be shared via an installation link, and the installation link is how the
Codegeist judges install Unjam. The source in this repository is the
submitter's original work for Codegeist 2026.
