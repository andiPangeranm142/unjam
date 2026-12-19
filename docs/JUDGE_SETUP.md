# Judge Setup: Unjam

## Quick path: about five minutes on a fresh site

Short on time? This is the fastest route from the installation link to a sent
unblock request: about five minutes if you start from a brand-new site, about
three if your site and an empty ORB space already exist. You need a Jira Cloud
site where you are a site admin. The issue panel, the board, the admin
settings, and the MCP tools work on any free Jira site. The Rovo agent needs
a Rovo-enabled site, such as a Codegeist dev site or a Premium plan; a generic
fresh free site does not include Rovo, so that surface is shown in the demo
video instead of promised here.

1. **Install (about 1 minute).** Open the installation link from the Devpost
   submission, choose your site, and confirm. Review the nine scopes and
   approve them; the five Teamwork Graph scopes need org admin approval. If
   that approval is still pending, install anyway: Unjam works, and the people
   signals that depend on the graph report themselves as unreadable instead of
   guessing. Scopes take about a minute to propagate, which is exactly the time
   the next step takes. When the install dialog reports success, close it and
   reload Jira; the Unjam tab appears after that reload.
2. **Create the demo space (about 30 seconds).** Jira now calls projects
   **Spaces**. Click the **+** icon, choose **Blank space** (the Kanban option
   seeds sample issues, and the demo loader only writes into an empty space),
   name it **Orbit Mobile**, set the key to **ORB**, and skip the invite step.
   A new space can take a minute or two to appear in the sidebar and the
   Spaces list; reload the page rather than creating it again.
3. **Load the demo data (one click).** Open the ORB space, click the
   **Unjam - Blocked Work** tab, and click **Load demo data**. Five issues and
   four "is blocked by" links appear: a mobile release held up by a checkout
   crash, held up by a payments bug, plus a second story waiting on the same
   payments bug and an unassigned legal approval. The button only works on an
   empty board and never overwrites existing data.
4. **See the board and the answer (about 1 minute).** The project page ranks
   the blocked pairs by block cost and names who to ask first for each. Open
   **ORB-2**. On your first visit the Unjam panel hides behind the app-actions
   grid icon at the top right of the issue; open it from there once, and after
   that first activation **Unjam** appears above the Activity section. The
   panel shows
   the blocker chain, the ranked person who can open it with a score and the
   reasons behind every point, and a ready-to-send request draft.
5. **Send one request (about 30 seconds).** Click **Review and send** on the
   ranked person's card in the panel: the exact draft appears first, and
   nothing is posted until you click **Post request** to confirm it (the
   server enforces this with a
   confirmation token bound to that draft). A real comment mentioning the
   unblocker is posted on the blocking issue, and tracking starts with a
   48-hour follow-up SLA. Open the blocking issue to see the comment. If
   nothing moves before the SLA expires, the daily watch posts a follow-up
   on its next run; when the blocker resolves, tracking clears
   and the waiting issue is told.

That is the whole loop: who can unblock it, the ask drafted for you,
confirmed by you before anything posts, and tracked until the work moves. The full guide below covers the
Rovo agent, the MCP tools, admin settings, the daily watch, and
troubleshooting, and takes about 15 minutes end to end.

Welcome, and thank you for evaluating Unjam. This guide takes about **15
minutes** end to end: install the app, create the demo data, and try every
feature. No code, no terminal, no Atlassian login beyond your own site admin
account.

## What you need

- A Jira Cloud site where you are a **site admin** (required to install apps).
  Any free Jira site works for the issue panel, the board, the admin
  settings, and the MCP tools. The Rovo agent additionally needs a
  Rovo-enabled site, such as a Codegeist dev site or a Premium plan; a generic
  fresh free or Standard-trial site does not include Rovo.
- The **installation link** from the Devpost submission.
- About five minutes from the installation link to a working board on a fresh
  site, about three if your site and an empty ORB space already exist. Or skip
  the demo data and use any space that already has an issue linked with
  "is blocked by".

## 1. Install Unjam (2 minutes)

1. Open the installation link from the submission.
2. You will be asked to choose a site. Pick your Jira site and confirm.
3. Review the permissions. Unjam requests 9 scopes:

   | Scope | Why |
   | --- | --- |
   | `read:jira-work` | Read issues, links, and statuses. |
   | `read:jira-user` | Resolve people by name. |
   | `write:jira-work` | Post unblock requests, follow-ups, and "cleared" comments. |
   | `storage:app` | Track sent requests and their SLA state. |
   | `read:graph:issue:jira` | Teamwork Graph: assigned work (workload). |
   | `read:graph:issue-status:jira` | Teamwork Graph: work-item status. |
   | `read:graph:issue-comment:jira` | Teamwork Graph: who commented (familiarity). |
   | `read:graph:user:atlassian` | Teamwork Graph: user identity. |
   | `read:graph:team:atlassian` | Teamwork Graph: team membership (team fit). |

   The five `read:graph:*` scopes touch the Teamwork Graph and need **org admin
   approval**. If you are the org admin, approve them during install; if not,
   ask your org admin to approve the app. The app still installs, but the
   people signals (workload, familiarity, team fit) will report as unreadable
   until approval lands.
4. When the install dialog reports success, close it and **reload Jira**;
   the Unjam tab appears after that reload. Scopes also take about **one
   minute** to propagate, so give it that minute before judging the people
   signals.

Unjam declares **no license key** and **no external egress**: all data stays
inside your Atlassian site.

## 2. Create the demo data (about 2 minutes)

The demo scenario is the fictional **ORB (Orbit Mobile)** project. Full
details are in [DEMO_DATA.md](DEMO_DATA.md).

1. First, create an empty Jira space with key **ORB** and name
   **Orbit Mobile**: Jira now calls projects **Spaces**, so click the **+**
   icon, choose **Blank space** (the Kanban option seeds sample issues, and
   the demo loader only writes into an empty space), set the key to `ORB`,
   and skip the invite step. It takes about 30 seconds, and the space stays
   empty for now. A new space can take a minute or two to appear in the
   sidebar and the Spaces list; reload the page rather than creating it
   again. (You can also create the whole scenario by hand; see Manual
   alternative below.)
2. Open the **ORB** space and click the **Unjam - Blocked Work** tab.
3. If the board is empty, you will see a **Load demo data** button. Click it.
   **Expected:** 5 issues (ORB-1, ORB-2, ORB-3, ORB-4, ORB-5) and 4
   "is blocked by" links are added to the empty ORB space, and the button
   reports the created issue keys. Issue keys depend on the project's
   history: on a fresh empty project Jira assigns ORB-1..ORB-5 in creation
   order (release first, legal approval last). If the project already held
   issues, numbering continues from there; the button reports the keys it
   actually created.
4. Stay on the **ORB** space and its **Unjam - Blocked Work** tab.
   **Expected:** the four ranked rows from section 4 (three blocked issues,
   four blocked pairs).

The button is opt-in and only appears on an empty board. It never runs on
its own and never overwrites existing data: if the ORB project already has
open issues, it creates nothing and says so. If the ORB project does not
exist yet, it also creates nothing and says so; create the empty project
first (step 1), then click again. You can delete the ORB project
afterwards to remove the demo data.

Two details worth knowing:

- The demo people (Maya Chen, Priya Nair, Jonas Weber, Sofia Marino) exist
  only in the scenario notes; the loader does not create users. It looks the
  names up, and on a site where they do not exist, which is almost every
  fresh site, their issues are assigned to you instead. ORB-5 stays
  unassigned either way. On a single-user site the ranking therefore points
  at you, marked "(you)"; that is the honest answer for that site, and the
  reasons still show their working.
- The issues are reported by you (the user who loaded them). ORB-2 and
  ORB-3 are moved to In Progress automatically when the project workflow
  allows it; otherwise move them manually. The ranking does not depend on
  status.

### Manual alternative (if you prefer to create the data yourself)

### 2a. Create the space

Click the **+** icon, choose **Blank space**, and create a space with key
**ORB** and name **Orbit Mobile**. Skip the invite step.

### 2b. Create five issues

| Key | Summary | Type | Priority | Assignee | Due (relative to today) |
| --- | --- | --- | --- | --- | --- |
| ORB-1 | Release 4.2 to the App Store | Task | High | (you, or any user) | +5 days |
| ORB-2 | Checkout crashes on iOS 19 when applying promo codes | Bug | Highest | (you, or any user) | +3 days |
| ORB-3 | Payments API returns rate-limit errors under load | Bug | High | (a second user, if available) | +4 days |
| ORB-4 | Add Apple Pay as a checkout option | Story | Medium | (any user) | +10 days |
| ORB-5 | Legal approval for new payment terms | Task | Medium | **Leave unassigned** | −2 days (overdue) |

Move ORB-2 and ORB-3 to **In Progress**. Leave the rest in To Do.

> Tip: with a single-user site, assign ORB-2 to yourself and ORB-3 to
> yourself as well: the ranking still works, and you will be the top
> unblocker, marked "(you)" in the panel.
> With two or more users, assign ORB-3 to someone else to see the cross-person
> ranking. The unassigned ORB-5 is the interesting case either way.

### 2c. Add four "is blocked by" links

On each waiting issue, click **Add link** (or the link icon), choose
**is blocked by**, and pick the blocker:

| Waiting issue | is blocked by |
| --- | --- |
| ORB-1 | ORB-2 |
| ORB-2 | ORB-3 |
| ORB-4 | ORB-3 |
| ORB-4 | ORB-5 |

That is the whole scenario: a release blocked by a crash, blocked by a payments
bug, plus a second story blocked by the same payments bug and an unowned legal
approval.

## 3. Try the issue panel (3 minutes)

1. Open **ORB-2**. On your first visit the Unjam panel hides behind the
   app-actions grid icon at the top right of the issue; open it from there
   once, and after that first activation **Unjam** appears above the Activity
   section.
2. **Expected:** the panel traces the chain (ORB-2 ← ORB-3), names the
   assignee of ORB-3 as the top unblocker with a score and reasons ("Owns the
   blocking issue ORB-3", plus workload/expertise reasons if data is
   available), and shows a draft request.
3. Click **Review and send** on the ranked person's card, read the exact
   draft that appears, then click **Post request** to confirm. The Draft
   request section lower in the panel is a read-only preview; this card
   button is the only send entry point, and nothing posts before the
   confirmation.
   **Expected:** a success message, a tracking banner ("Request in progress"),
   the send button disabled with an already-sent state, and a real comment
   posted on **ORB-3** mentioning the unblocker. Open ORB-3 to verify the
   comment.
4. Open **ORB-3** and open the **Unjam** panel the same way.
   **Expected:** the not-blocked empty state, "Nothing blocking this issue"
   and "You're clear." (ORB-3 *is* a blocker; it is not *blocked*.)

## 4. Try the project page (2 minutes)

1. Open the **ORB** space and click the **Unjam - Blocked Work** tab.
2. **Expected:** four rows ranked by block cost, one per blocked pair:
   - **ORB-2** blocked by ORB-3, the most expensive row.
   - **ORB-1** blocked by ORB-2.
   - **ORB-4** blocked by ORB-3, and **ORB-4** again blocked by ORB-5 (an
     issue with two open blockers gets one row per blocker).
   - The **Ask first** column names the blocker assignee, or its reporter
     when unassigned (ORB-5). The ranked list lives in the issue panel.

   The header counts distinct blocked issues (3 blocked issues), while the
   rows are blocked pairs. ORB-3 is the blocker behind the most expensive
   rows.

## 5. Try the Rovo agent (3 minutes)

Rovo needs a Rovo-enabled site, such as a Codegeist dev site or a Premium
plan. A generic fresh free or Standard-trial site does not include Rovo, so
on such a site this section cannot be tried live; the demo video shows this
surface on a Rovo-enabled site. The panel, the board, the admin settings, the
MCP tools, and the daily watch all work on the free site.

1. Open **Rovo chat** (top navigation), choose **Browse agents**, and pick
   **Unjam**.
2. Ask: **"Who can unblock ORB-2?"**
   **Expected:** the ORB-3 assignee, with score and reasons.
3. Ask: **"What is the most expensive blocker in this project?"**
   **Expected:** ORB-3, with its cost drivers (age, waiting count).
4. Ask: **"Draft an unblock request for ORB-4."** (ORB-4, not ORB-2: the
   request you sent from the panel in section 3 is already being tracked, so
   a second send for ORB-2 is refused as a duplicate. That refusal is itself
   worth seeing: ask for ORB-2 first if you want to watch it happen.)
   **Expected:** the agent shows the full draft and asks for confirmation. It
   does **not** send it on its own, and the server refuses any send that does
   not carry the confirmation token for the draft you were shown.
5. Reply **"Yes, send it."**
   **Expected:** the agent confirms the comment was posted on ORB-3 and that
   tracking has started for ORB-4.

## 6. Try the MCP tools (optional, 2 minutes)

1. In Atlassian Administration, go to **Apps → Sites → your site → Connected
   apps**, open Unjam, and enable the tools for external MCP exposure
   (disabled by default; this is per installation).
2. The endpoint is `https://mcp.atlassian.com/forge/<appId>`, where `<appId>` is
   the UUID portion of `app.id` in the submission's manifest.
3. Add it as a remote MCP server in Claude, Cursor, or VS Code and authorize
   with OAuth. The six tools (`get-blockers`, `find-unblockers`,
   `get-block-cost`, `draft-unblock-request`, `send-unblock-request`,
   `get-request-status`) appear
   and behave exactly as they do in Rovo chat.

## 7. Try the admin settings (1 minute)

1. Go to **Settings**, then **Marketplace apps**, then **Atlassian
   Administration Connected apps**, open **Unjam**, and click **Configure**.
   The settings page is not in the Apps sidebar and does not appear in admin
   search; this Connected apps route is the way in.
2. **Expected:** a settings page with three controls: the follow-up SLA
   (default 48 hours), an automatic follow-up on/off switch, and the cost
   threshold that counts a blocker as "critical" on the board (default 75).
   Below them, a **Daily watch** section lists tracked requests, shows the
   last watch run, and offers **Run watch now** plus a **Clear tracking**
   control per request.
3. Change the SLA to 24 hours and save. **Expected:** a "Settings saved"
   confirmation. New requests now track against a 24-hour SLA; requests
   already in flight keep the SLA they were sent with. (You can change it
   back to 48 hours afterwards.)

## 8. Verify the daily watch (2 minutes)

Once a day, Unjam checks every tracked request. If a blocker is still open
when a request's SLA expires (48 hours by default, see section 7), a
follow-up comment is posted on the blocking issue and the escalation is shown
in the banner on the issue panel. If the blocker is resolved, tracking is
cleared, the waiting issue gets a "cleared" comment, and the outcome is
measured on the project page: requests cleared, median hours to clear, and
the share that cleared inside the SLA. You can verify all of this right
now, without waiting for the scheduled run.

**Quick check: the watch runs on demand:**

1. Send a request first (section 3, step 3), so there is something to watch.
2. Open the admin settings (section 7) and scroll to the **Daily watch**
   section.
   **Expected:** a **Tracked requests** list showing your request (ORB-2
   blocked by ORB-3, sent just now, waiting within SLA), plus a "Last watch
   run" line.
3. Click **Run watch now**.
   **Expected:** a run summary ("checked 1, cleared 0, escalated 0, errors
   0") and a refreshed "Last watch run" line. Nothing is escalated yet,
   because the request is still within its 48-hour SLA. The run proves the
   watch itself works, using the same check as the daily run.

**Full check: see a real escalation:**

1. In the admin settings, change the SLA to **1 hour** and save.
2. Send a fresh request for an issue that is not already tracked (for
   example ORB-1 from its panel, if you have not sent for it yet; a tracked
   issue refuses a second send, and **Clear tracking** in the admin settings
   removes a record if you need a clean start), then wait one hour.
3. Open the admin settings and click **Run watch now**.
   **Expected:** the summary shows "escalated 1", the request in the list
   now reads "escalated", and a follow-up comment is posted on **ORB-3**.
   Open ORB-2 to see the escalation in the banner on the issue panel.
4. Click **Run watch now** again.
   **Expected:** "escalated 0". Each request is escalated at most once.
   (You can change the SLA back to 48 hours afterwards.)

The watch itself starts about 5 minutes after install and runs once a day
at a consistent time per installation; the exact hour cannot be chosen. The
manual run exists so you never have to wait a day to confirm it works.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| The Unjam panel does not appear on an issue | On your first visit it hides behind the app-actions grid icon at the top right of the issue; open it from there once, and after that first activation it appears above Activity. You also need permission to edit the issue, and the app must be installed on this site. |
| The Unjam tab does not appear after installing | Close the install dialog and reload Jira. The tab appears after that reload. |
| The new ORB space does not appear in the sidebar | A new space can take a minute or two to appear in the sidebar and the Spaces list. Reload the page rather than creating it again; a second space with the same key will be refused or will confuse the demo loader. |
| The panel shows "could not be read" notes for workload / teams / comments | The Teamwork Graph scopes are not approved yet, or are still propagating (about 1 minute after install/approval). Scores fall back gracefully: availability becomes a neutral estimate and team fit scores zero. Approve the `read:graph:*` scopes as org admin, wait a minute, and reload. |
| The project page is empty | No open issue in the project has an open blocker. Double-check the four links in step 2c: the link type must be **is blocked by** on the waiting issue, not "blocks". |
| The Rovo agent is not listed | Rovo needs a Rovo-enabled site, such as a Codegeist dev site or a Premium plan; a generic fresh free site does not include it. The panel, board, admin settings, and MCP tools still work on the free site, and the demo video shows the Rovo surface. Also confirm the app is installed on the site you are chatting from. |
| The agent says it cannot find an issue | Ask with an exact key ("Who can unblock ORB-2?") or open the issue in Jira first so the agent has context. The agent never guesses keys. |
| A send fails | Check that you have permission to comment on the blocking issue. The panel and the agent both report the error instead of claiming success. |
| Scores look different from DEMO_DATA.md | Scores use live data: issue ages on a fresh site start at 0, so the age driver is lower than in the script's day-6/day-12 scenario. The ranking and the top unblocker are what to compare; they are stable. |

## Quick reference: what to click

| Feature | Where |
| --- | --- |
| Issue panel | Any issue → app-actions grid icon at top right on first visit, then **Unjam** above Activity |
| Board | Space navigation → **Unjam - Blocked Work** tab |
| Admin settings | Settings → **Marketplace apps** → **Atlassian Administration Connected apps** → **Unjam** → **Configure** |
| Rovo agent | Rovo chat → **Browse agents** → **Unjam** |
| MCP endpoint | `https://mcp.atlassian.com/forge/<appId>` (enable in Connected apps first) |
| Daily watch | Admin settings → **Daily watch** → **Run watch now** |
