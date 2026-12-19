# Privacy Policy: Unjam (Unblock Assistant for Jira)

Effective: 14 December 2026

Unjam is a Forge app by Andi Pangeran, built for the Codegeist 2026
hackathon. It helps Jira users find who can unblock their work.

## What Unjam accesses

When you open the Unjam panel, project page, or Rovo agent, the app reads
from your own Jira site, through Atlassian's APIs, only what it needs to
rank unblockers:

- Issue data: keys, summaries, statuses, priorities, due dates, assignees,
  reporters, and issue links (blocker relationships), for the waiting
  issue, its blocker chain, and recently resolved similar issues.
- Workload and team signals via the Atlassian Teamwork Graph: assigned
  work items, team memberships, and comment authors on the waiting issue
  and its open blockers (last 90 days).
- User display names and account IDs for the people it recommends, and
  your own Jira permissions, to check whether you may change Unjam
  settings, run the daily watch manually, or load the demo data.

Reads run as the invoking user, so Unjam only ever sees issues and people
that user can already see. When data cannot be read (for example, a
blocker you have no permission to view, or Teamwork Graph scopes an org
admin has not approved), Unjam says so in the result instead of guessing.

## What Unjam stores

Unjam stores the following in Atlassian Forge storage on your own site:

- Unblock-request tracking records: the waiting issue key and numeric ID,
  the blocker issue key and numeric ID, the unblocker's Atlassian account
  ID and display name, the follow-up SLA in hours, the request status, and
  sent and followed-up timestamps. This powers
  the "Request in progress" banner and the SLA follow-up. The numeric
  IDs keep a record attached to the exact issues it was sent for: if a
  project or issue is deleted and recreated with the same key, the stale
  record is removed instead of attaching to the new issue. A site admin
  can also clear a tracked request from the settings page at any time.
- The site settings an admin saves (follow-up SLA, follow-up on or off,
  critical threshold).
- Short-lived draft confirmation tokens. When a draft request is shown to
  you, Unjam stores a token record holding the waiting issue key, the
  blocker issue key, the unblocker's account ID, a hash of the exact
  draft text (including any additional message you added to the draft),
  and the issued and expiry times, for 30 minutes. The draft text and
  the additional message text themselves are never stored; only the hash
  is kept, so the server can prove the wording sent is the wording you
  confirmed. Sending requires the token, which is deleted when used;
  this is how Unjam enforces that nothing is sent before you have seen
  and confirmed the draft. Expired tokens that are never used are
  deleted when a send is attempted with them.
- A small summary of the last daily watch run (counts, time, and whether
  it ran on schedule or was run manually), shown on the settings page.
- Measured request outcomes, recorded when a tracked request actually
  clears: the waiting and blocker issue keys, the unblocker's account
  ID (no display name), the sent and cleared timestamps, the hours the
  wait lasted, the SLA that applied, whether it cleared inside the SLA,
  whether a follow-up was sent first, and how it cleared. At most the
  200 most recent outcomes are kept. Surfaces show aggregates (requests
  cleared, median hours to clear, share inside the SLA) and, in a
  ranking, a count of past clears for a candidate who has cleared two
  or more requests. A deleted blocker or a finished waiting issue is
  never recorded as a clear.

No email addresses or issue content are stored. Nothing is stored outside
Atlassian.

## What Unjam sends elsewhere

Unjam itself makes no network calls to any third-party service, and it
declares no egress permissions. All data stays within Atlassian's
platform (Jira, Teamwork Graph, Forge storage), with one exception that
is under your admin's control: if an admin enables Atlassian's MCP
server for the site and connects an external AI client, the results of
Unjam's actions are delivered to that client when it invokes them, the
same way Jira data is delivered to any connected MCP client. Unjam does
not sell data, does not show ads, and does not use tracking cookies.

## Comments posted by Unjam

- When you confirm a draft and send it, Unjam posts the request comment
  on the blocker issue as you, mentioning the unblocker. The exact text
  is shown to you first, and the server refuses to send without the
  confirmation token for that draft.
- After a request is sent, the daily watch posts two kinds of automatic
  comments as the app itself: a follow-up on the blocker issue if it is
  still open when the SLA expires, and a "cleared" comment on the
  waiting issue when the blocker is resolved. An admin can switch
  follow-up off in Unjam settings. When an admin runs the watch manually
  from the settings page, those comments are posted as that admin.
- If an admin loads the optional demo data, Unjam creates five demo
  issues and their blocker links in the empty ORB project as that admin.

Unjam never posts a request you have not seen and confirmed. The only
comments posted without a fresh confirmation are the follow-up and
cleared comments described above, which are part of tracking a request
you already sent.

## Deleting your data

Uninstalling the app removes its Forge storage data from your site.
Comments already posted stay in Jira as ordinary issue comments; delete
them from the issue if you want them gone.

## Contact

Questions about this policy: andijiphone@gmail.com.
