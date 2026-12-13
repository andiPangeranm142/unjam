# Demo Data: the ORB (Orbit Mobile) Scenario

This document fully specifies the fictional demo scenario used in the video demo
([DEMO_SCRIPT.md](DEMO_SCRIPT.md)) and the judge walkthrough
([JUDGE_SETUP.md](JUDGE_SETUP.md)). Anyone who creates this data on a Jira site
should see the same conclusions from Unjam.

**About the keys:** ORB-1..ORB-5 are the keys Jira assigns when the five
issues are created in a fresh, empty ORB project, in the creation order in
the table below. Keys depend on the project's history: if ORB already held
issues, numbering continues from there. The scenario is defined by the
summaries, types, and links, not by the numbers. The "Load demo data"
button reports the keys it actually created.

## The story

**ORB** is a mobile app team whose release is stuck. The App Store release is
waiting on a checkout crash fix, the crash fix is waiting on a payments API
that rate-limits under load, and a new payment option is waiting on both the
payments API and a legal approval that nobody owns. One unowned blocker, one
overloaded platform engineer, one release at risk.

## The team (5 people)

| Person | Role | Team |
| --- | --- | --- |
| Maya Chen | Mobile lead | Orbit Mobile |
| Priya Nair | Platform engineer | Platform |
| Jonas Weber | Backend engineer | Orbit Mobile |
| Sofia Marino | QA engineer | Orbit Mobile |
| Daniel Okafor | Legal counsel | Legal |

These five people are scenario characters, not created users. The
**Load demo data** button creates only the five issues and four links; it
cannot create Atlassian users, so on a single-user site the issues are
assigned to the person who loaded the data (ORB-5 stays unassigned) and the
ranking points at that person, marked "(you)". The table below is the
multi-user design the scenario models; the assignment pattern is what
matters, not the exact accounts.

## The issues (5)

Create all five in project **ORB**. Set due dates **relative to the day you
create the data** (day 0 = today).

| Key | Summary | Type | Priority | Status | Assignee | Reporter | Due | Age* |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ORB-1 | Release 4.2 to the App Store | Task | High | To Do | Maya Chen | Sofia Marino | day +5 | 2 days |
| ORB-2 | Checkout crashes on iOS 19 when applying promo codes | Bug | Highest | In Progress | Maya Chen | Sofia Marino | day +3 | 4 days |
| ORB-3 | Payments API returns rate-limit errors under load | Bug | High | In Progress | Priya Nair | Maya Chen | day +4 | 6 days |
| ORB-4 | Add Apple Pay as a checkout option | Story | Medium | To Do | Jonas Weber | Maya Chen | day +10 | 3 days |
| ORB-5 | Legal approval for new payment terms | Task | Medium | To Do | **Unassigned** | Jonas Weber | day −2 (overdue) | 12 days |

\* Age = days since the issue was created. On a fresh dev site, issues are
created today, so the age signal starts at 0 and the cost scores below start
lower than the "day 6 / day 12" values quoted in the demo script. That is
expected: Unjam scores live data, and the **ranking and top unblockers are the
same** regardless of age. To reproduce the exact scores in the script, either
backdate the issues (not possible through the Jira UI) or simply read the
scores as shown: the story does not depend on the absolute numbers.

Components / labels (used by the expertise signal: set them if your project
has components enabled; labels alone are enough):

- ORB-2: component `Checkout`, label `ios`
- ORB-3: component `Payments API`, label `payments`
- ORB-4: component `Checkout`, label `payments`
- ORB-5: label `legal`
- ORB-1: label `release`

## The links (4 × "is blocked by")

On each waiting issue, add a link of type **is blocked by** pointing at the
blocker:

| Waiting issue | is blocked by |
| --- | --- |
| ORB-1 | ORB-2 |
| ORB-2 | ORB-3 |
| ORB-4 | ORB-3 |
| ORB-4 | ORB-5 |

## The blocker chain

```
ORB-1  Release 4.2 to the App Store        (Maya, High, due +5d)
  └─ blocked by ─► ORB-2  Checkout crashes on iOS 19   (Maya, Highest, due +3d)
                       └─ blocked by ─► ORB-3  Payments API rate-limit errors
                                                 (Priya, High, 6 days open)
ORB-4  Add Apple Pay as a checkout option  (Jonas, Medium, due +10d)
  ├─ blocked by ─► ORB-3  (same payments blocker)
  └─ blocked by ─► ORB-5  Legal approval for new payment terms
                             (UNASSIGNED, 12 days open, overdue)
```

**ORB-3 is the most expensive blocker in the project**: two issues wait on it
directly (ORB-2, ORB-4) and a third waits transitively (ORB-1, via ORB-2).

## What Unjam should conclude

Scores below are computed from the scoring model in the README, using the ages
and due dates in the table above. Live scores on a fresh site will differ in
the age driver only; the top unblocker and the relative ranking are stable.

### ORB-2: the demo's hero issue

- **Blocked by:** ORB-3 (depth 1). No deeper chain.
- **Top unblocker: Priya Nair.** She owns ORB-3 (ownership 100/100), has
  resolved similar payments issues, and is the only person who can fix the
  rate limiting. Expected score roughly 75–90 depending on her live workload
  and comment history.
- **Cost: High (~55).** Age 6 days (15) + 2 waiting (16) + due in 3 days (14)
  + Highest priority (10) = 55.
- **Draft:** a request to Priya on ORB-3 mentioning the crash, the 6-day wait,
  and the 2 issues waiting.

### ORB-1: the release

- **Blocked by:** ORB-2 (depth 1) → ORB-3 (depth 2). A two-hop chain.
- **Top unblocker: Maya Chen.** She owns the nearest open blocker, ORB-2
  (ownership 100/100 for a depth-1 assignee, vs 57 for Priya as a depth-2
  assignee). Priya should appear as the second-ranked candidate.
- **Cost: High (~52).** Most expensive blocker ORB-3: age 6 days (15) +
  2 waiting (16) + ORB-1 due in 5 days (14) + High priority (7) = 52.

### ORB-4: two blockers, one unowned

- **Blocked by:** ORB-3 and ORB-5 (both depth 1).
- **Top unblocker: Priya Nair** (owns ORB-3). **Daniel Okafor** should appear
  as a candidate for ORB-5: it is unassigned, so Unjam falls back to experts
  on similar (legal) work: this is the "blocker without an owner" case.
- **Cost: Medium (~44).** Most expensive blocker ORB-5: age 12 days (25) +
  1 waiting (8) + ORB-4 due in 10 days (7) + Medium priority (4) = 44.

### ORB-3 and ORB-5: the blockers themselves

- **Not blocked.** Opening either issue and clicking Unjam shows the
  not-blocked empty state: "Nothing blocking this issue: you're clear."
  (They *are* blockers; they are not *blocked*.)

### Project page (ORB): expected ranking

| Rank | Waiting issue | Blocked by | Cost | Top unblocker |
| --- | --- | --- | --- | --- |
| 1 | ORB-2 | ORB-3 | High (~55) | Priya Nair |
| 2 | ORB-1 | ORB-2 → ORB-3 | High (~52) | Maya Chen |
| 3 | ORB-4 | ORB-3, ORB-5 | Medium (~44) | Priya Nair |

Header summary at the designed ages: **3 blocked issues, 0 critical, 5 open
issues**, four blocked-pair rows. Verified live on a fresh single-user site
the day the data is loaded (age 0): the same four rows in the same order
with costs 45, 34, 32, and 24, an **Ask first** column naming the blocker
assignee or, for unassigned ORB-5, its reporter.

### Rovo agent: expected answers

- *"Who can unblock ORB-2?"* → Priya Nair, with reasons (owns ORB-3,
  similar payments work, current workload).
- *"What is the most expensive blocker in ORB?"* → ORB-3, driving the two
  highest-cost rows (ORB-2 and ORB-1).
- *"Draft an unblock request for ORB-2."* → A draft to Priya on ORB-3,
  followed by a confirmation question. Nothing is sent until the user says yes.

## Reproducing the demo exactly

1. Create the project and issues as specified above (or use the seeded demo
   data: create an empty project with key ORB first, then click "Load demo
   data" on its Unjam tab, which adds the five issues and four links).
2. Set the four links.
3. Optional, for a richer ranking: have Priya comment once on ORB-3 ("Looking
   into the rate limiter now") and resolve one older payments bug, so the
   familiarity and expertise signals have live data.
4. Open ORB-2, click **Unjam**, and compare against "ORB-2" above.
