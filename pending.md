# TTMS — Pending work

Source of truth: `Jira-like Project Management App.pdf` (the build brief). Section numbers below
(§) refer to it. Companion document: [completed.md](completed.md).

**Audit date:** 2026-08-14 · **last updated:** 2026-08-19
**Method:** static read of every file under `apps/`, `packages/`, and the root config. As of the
2026-08-15 session `node_modules/` is populated again, so `typecheck`, `lint` and `test` were all
run — see §0. Every claim below is anchored to a file path so it can be re-checked cheaply.

**Landed since the audit:** `README.md` (§5), `.env.example` (§0), `.husky/pre-commit` (§1.4), and
then on 2026-08-15: the Reports screen (§2.1, which also closes §1.1), issue previous/next (§2.2),
the `a` assignee picker (§2.3), tenant switching without re-login (§3.8, closing §1.5), the offline
mutation queue (§3.7, closing §1.6), the workbook → Postgres importer (§4.3, closing §1.2), Overflow
chunking (§5.5, closing §1.7), the unit-test suites of §3.3 and the component tests of §3.4.

**On 2026-08-16:** the frozen OpenAPI document and the contract suite (§4.1 and §3.6, which were
half-written in the working tree), the drift guard that keeps them true, previous/next from the
backlog (the §2.2 remainder), and the reports window control and printable view (part of the §2.1
remainder). The contract suite found five defects on its first run, all fixed — §1.11 and §1.12
below. All of it is in [completed.md](completed.md).

**On 2026-08-17:** the Postgres adapter for real and the shared conformance suite (§3.1 and §3.2),
which between them move the first definition-of-done clause off zero. Also fixed: `README.md` had a
16-byte UTF-16 fragment appended to it, which made every tool treat the file as binary — `grep`,
`git diff` and the GitHub renderer all refused it. Truncated back to the intact UTF-8 body; nothing
was lost.

**Later on 2026-08-17:** §1.8, the issue screen that mounted twice, is *fixed* rather than mitigated
— and the diagnosis it had been mitigated under turned out to be wrong, which is why the mitigation
was all it was. §1.4 closed itself: the tree is a git repository now, so the pre-commit hook installs
and fires. The epic burndown landed, which finishes §8.10 and the §2.1 remainder. §4.4's variable
name is settled. And the §3.10 edge cases stopped being claims: three suites, 31 tests, over the
token refresh, the offline queue, a stale tab across a key rename, two tabs on one issue, a locked
workbook and a corrupt one — plus 41 more for the query evaluator (§3.3), which was the last pure
module with a tested parser and an untested matcher. The suite went from 274 tests over 19 files to
376 over 26. Details in [completed.md](completed.md).

**On 2026-08-19, second half:** the accessibility pass's automated half (§3.9) — 24 axe specs and 61
computed contrast assertions, which between them found **six real defects**, all fixed; **§3.4 is
complete** (board, list view, workflow editor, then the palette, the top bar and the storage banner —
78 tests); §3.3's audit-log clause (15 tests); and **§3.10's last clause**, which turned out to be a
missing feature — unsaved text now survives a lost session (`lib/client/drafts.ts`, 19 unit tests and
5 browser specs). Suite: **579 tests over 38 files**, 78 end-to-end specs, 6 mock specs.

**On 2026-08-19:** the two §10 scale clauses that were still claims (13 tests at the real
numbers — 500 cards, 20,000 rows, 60 statuses, an audit log past the 100,000-row rotation
threshold); right-to-left text, which turned out to need a code change rather than a test
(`dir="auto"` on user-authored text) as well as 8 tests; **§4.2, the Java skeleton** —
generated from the route table, the DDL and the permission keys, with its own drift guard;
and **§4.4, the Prism mock run**, which is now a suite rather than an intention. Suite: 408
tests over 29 files, plus 6 mock specs. Details in [completed.md](completed.md).

---

## 0. Before anything runs

```bash
npm install
```

Then, from the repo root:

```bash
npm run seed
```

```bash
npm run doctor
```

`data/ttms.xlsx` and two backups already exist, so `seed` needs `--force` and will copy the current
file to `data/backups/pre-seed-*.xlsx` first. `JWT_SECRET` must be set for a production start; dev
falls back to a baked-in development secret (`packages/core/src/config.ts:67`).

Environment variables are documented in [.env.example](.env.example) — copy it to
`apps/web/.env.local` for the web app and export the values in your shell for the CLI scripts. Nothing
is loaded automatically; there is no dotenv dependency.

The baseline at the end of 2026-08-17, all of it green:

```bash
npm run typecheck   # clean
npm run lint        # clean
npm run test        # 579 tests, 38 files, ~80s
npm run build       # required before the end-to-end suite
npm run test:e2e    # 78 specs, seeds and serves its own workbook
npm run test:mock   # 6 specs, ~1 minute, the §4.4 proof against a Prism mock
```

The end-to-end suite includes the 24 accessibility specs (§3.9), which are the slow half: axe
analyses a whole document per screen.

**All 78 pass — verified a file at a time, 2026-08-20, from a fresh seed.** Every spec executed, each
exactly once:

| Chunk | Result |
|---|---|
| `auth` + `board` + `permissions` | 17 passed, 2.1m |
| `issue` + `screens` | 22 passed, 1.9m |
| `contract` + `api-concurrency` + `session-loss` | 18 passed, 1.0m |
| `accessibility` | 24 passed, 3.6m, no crashes |
| `test:mock` (own config, needs the network) | 6 passed, 4.2m |

(The first four sum to 81 rather than 78 because each chunk re-runs the shared `setup` project — 77
chromium specs plus one setup, four times over. `--list` reports 78.)

**A single-process pass of all 78 is not currently achievable on this machine, and that is a machine
problem.** In a chunked run each spec takes ten to twenty seconds; in one pass the same specs degrade
to minutes each — four in nineteen minutes before it was abandoned. One Playwright worker holding one
browser and one Next server across 78 tests grows, and with 2.2 GB free of 16 GB that growth lands in
swap. Run it in chunks here, or run it whole somewhere with memory to spare.

**Two things had to be fixed to get there, and one of them was not the code.**

*A second spec defect, found on the 2026-08-20 run.* The keyboard-drag test in
`accessibility.spec.ts` asserted `getByText(key, { exact: true })` after the drop — and dnd-kit
renders a floating copy of the lifted card, so during the drag the key genuinely is on screen twice.
It now waits for `.card-overlay` to go and asserts exactly **one** `.card-key` with that text, which
is the invariant worth holding: the card landed somewhere and the board neither lost nor duplicated
it.

*The first spec defect.* Three tests in `issue.spec.ts` clicked
`getByRole('button', { name: 'Create', exact: true })` on a **board** page — and the board renders an
inline "Create" at the foot of every column, so on the five-column OPS board that locator matches
six buttons. Strict mode then fails. It had been passing on a race: unscoped, the click landed
before the columns finished rendering, when only the top bar's button existed. All three now go
through a `chromeCreate(page)` helper scoped to `.topbar`, which is what they always meant.

*The environment.* The runs that died with `Target crashed` — ten of them, one per spec file, in a
minute flat — were the browser being killed, not assertions failing. This machine was at **2.2 GB
free of 16 GB with a 36 GB commit charge**: deep in swap, with Teams, Brave, an Edge WebView and
Defender resident. Chromium renderers get culled first, and axe is the first to notice because it
holds a whole document per scan. A crash there is an environment signal, not an accessibility
finding.

Two things make the suite workable on a machine like that, both now wired:

```bash
E2E_WORKBOOK=%TEMP%\ttms-e2e.xlsx npm run test:e2e        # workbook off a synced disk
E2E_SKIP_SEED=1 npx playwright test board                 # reuse the seed, run a file at a time
```

`e2e/workbook.ts` resolves the path and both `playwright.config.ts` and `e2e/global-setup.ts` read
from it, so the suite and the server it starts can never disagree about which file they are using.
`E2E_SKIP_SEED` exists for chunked runs only — the specs assert on `OPS-4` by name, so a chunked run
still has to start from a real seed, and it is documented as never-in-CI.

Two more traps worth knowing before blaming a spec:

- **A leftover listener on the e2e port is adopted silently.** `reuseExistingServer: !CI` is
  deliberate, so an orphaned `next start` from an interrupted run serves the *old* build to the new
  run. `netstat -ano | findstr :3100` first.
- **`TaskStop`-style kills leave grandchildren.** Stopping an `npx …` wrapper does not stop the Node
  process it spawned; both the e2e server and the Prism mock survived that way during this session.

`test:mock` is the only one that needs the network: it fetches Prism with `npx`. It is
deliberately outside the commit gate — a contract mock being unreachable is not a reason to
fail someone's commit.

Two conformance lanes are opt-in and are **not** in that 376 (§3.2):

```bash
CONFORMANCE_XLSX=1 npm run test                          # adds the 35 xlsx-lane assertions, ~65s
CONFORMANCE_DATABASE_URL=postgres://…/scratch npm test   # drops and recreates `public`
```

Two trees are generated, not written. After any change to the route table in
`packages/shared/src/contract.ts`, the SQL DDL or the permission keys:

```bash
npm run contracts:emit
```

```bash
npm run emit:java
```

`npm run test` fails on either difference — `contract.test.ts` for the document,
`java-skeleton.test.ts` for the skeleton.

---

## 1. Broken references — fix first, all cheap

| # | Problem | Evidence |
|---|---------|----------|
| 1.1 | ~~Sidebar links every agile project to `/projects/<key>/reports`, and that route does not exist~~ | **Done** — the route exists: `apps/web/app/(app)/projects/[key]/reports/page.tsx` (§2.1) |
| 1.2 | ~~`npm run import:pg` points at a script that was never written~~ | **Done** — `packages/core/src/scripts/import-postgres.ts`, and the root `package.json` now proxies the script (§4.3) |
| 1.3 | ~~`npm run test:e2e` runs `playwright test`, but Playwright is not a dependency, there is no config and no `e2e/` directory~~ | **Done** — `@playwright/test` installed, `playwright.config.ts`, and 38 specs under `e2e/` (§3.5) |
| 1.4 | ~~`prepare: husky` is declared but there is no `.husky/` directory~~ | **Done 2026-08-17** — the tree is a git repository now, so `npx husky` wrote `.husky/_` and set `core.hooksPath`. `.husky/pre-commit` (lint → typecheck → test) fires on every commit |
| 1.5 | ~~Tenant switcher logs out and redirects to `/login?tenant=<id>`, but the login screen only reads `next`~~ | **Done** — `POST /auth/switch-tenant` issues a token for the target org from the existing session; the dead parameter is gone (§3.8) |
| 1.6 | ~~The offline banner and `apiRequest` both promise a queue that does not exist~~ | **Done** — the queue exists and replays on reconnect (§3.7) |
| 1.7 | ~~**New, found 2026-08-15.** The Overflow sheet is written by nothing, so a value past 32,000 characters is refused rather than chunked~~ | **Done, same day** — chunking is wired through `cache.ts` in both directions and proved against a real `.xlsx` file (§5.5, [completed.md](completed.md)) |
| 1.8 | ~~**New, found by the end-to-end suite 2026-08-15.** Opening an issue from a list renders the detail screen **twice**~~ | **Done 2026-08-17, and the 2026-08-15 diagnosis was wrong.** Opening from a list is fine; the failing sequence needed a **reload** first, which puts an issue screen in the `children` slot, after which the next soft navigation is intercepted into the modal slot without re-rendering `children`. The first attempt at a guard — compare the segment with the pathname via `useParams()` — does nothing, because in Next 14 `useParams` reads a context for the *current URL* rather than for the slot, so both copies report the same key. The route is now a server component handing the key down as a **prop**, which is fixed per slot; the stale copy renders nothing. `lib/client/browse-route.ts`, `components/issue/BrowseIssueScreen.tsx`; regression tests in `browse-route.test.ts` and `e2e/issue.spec.ts`, and the `.first()` calls that were papering over it are gone |
| 1.9 | ~~**New, found by the end-to-end suite 2026-08-15.** Nobody had any org-wide permissions: `admin.*` was unreachable, the Administration entry never appeared, and `/me.orgPermissions` was always empty~~ | **Done, same day.** Root cause was in the decoder: a blank text cell returned `''` even when the column declared `default: null` (`codec.ts`, `column.default ?? ''`), so an org-wide membership's blank `project_id` stopped being null and `resolveEffectiveAccess` — which asks `projectId === null` — silently dropped the grant. It only reproduced after a boot from a file, which is why no in-process test saw it. Fixed in `codec.ts`; regression suite `packages/core/src/__tests__/org-permissions.test.ts` |
| 1.10 | ~~**New, found by the end-to-end suite 2026-08-15.** §10 asks for **410** when an issue is deleted while someone edits it, and the service throws it — but the write routes resolved the issue first with `getByKeyOrId`, which throws 404, so the 410 could never reach the client and `IssueDetail`'s `gone` branch was dead code~~ | **Done, same day** — `apps/web/lib/server/issues.ts` answers 410 when the caller sent the `updated_at` it was holding, and 404 when it did not (nothing then distinguishes "deleted" from "never existed") |
| 1.11 | ~~**New, found by the contract drift guard 2026-08-16.** The Organisation screen's Save button called `PATCH /api/v1/admin/tenant`, and that route did not exist — so renaming an organisation answered 404. `admin.service.updateTenant` had been there since milestone 7 with nothing wired to it~~ | **Done, same day** — `apps/web/app/api/v1/admin/tenant/route.ts`, `UpdateTenantRequest`, and a route-table entry. The guard that found it now runs on every commit: `apps/web/test/api-surface.test.ts` checks every `api*()` call in the web app against the documented surface |
| 1.12 | ~~**New, found by the contract suite 2026-08-16.** `POST /issues/{key}/watch`, `/clone` and `/move` answered with raw issue rows while their callers typed the result as `IssueView`; anything that put one into its cache lost the type and status names a card is drawn from~~ | **Done, same day** — all three answer with the view, as every other issue write does. Nine further mismatches were in the route table rather than the server and are listed in [completed.md](completed.md) |

---

## 2. Milestone 8 remainder — screens

### 2.1 Reports UI (§8.10) — ~~the only entirely missing screen~~ **done 2026-08-15; complete 2026-08-17**

`apps/web/app/(app)/projects/[key]/reports/page.tsx` with `components/reports/Charts.tsx`. Details in
[completed.md](completed.md). The printable view and the cumulative-flow window control landed
2026-08-16; the epic burndown — the fourth and last §8.10 chart — landed 2026-08-17, with its own
picker in the URL (`?epic=<id>`), a scope line rather than an ideal one, and an issue-count fallback
for an epic nobody has estimated. **Still outstanding:** a screen-reader pass over the
chart-plus-hidden-table pairing, which is part of §3.9 rather than of this screen.

### 2.2 Issue detail previous/next through the originating result set (§8.5) — **done 2026-08-15**

`apps/web/lib/client/result-set.ts` plus the control in `IssueDetail.tsx`. Covers the list view, the
board, global search, and — 2026-08-16 — the backlog, which was the one gap. Every kind is
round-tripped through a URL in `lib/client/result-set.test.ts`.

### 2.3 `a` opens the assignee picker (§9) — **done 2026-08-15**

`components/issue/AssigneePicker.tsx`, bound on the board and the detail screen.

---

## 3. Milestone 9 — hardening

### 3.1 Postgres adapter, for real (§3, §14.9, §15) — **done 2026-08-17**

All sixteen repositories are written against `schema.sql`, the `pg`-backed `SqlClient` is
`packages/core/src/repos/sql/pg-client.ts`, and `REPO_ADAPTER=sql` + `DATABASE_URL` boots. Details in
[completed.md](completed.md).

**Still outstanding, and the honest limit of the claim:** it has not been run against a live
Postgres server. The conformance suite (§3.2) exercises it against pg-mem, which parses and executes
the same statements over the same DDL — enough to prove the SQL and the row decoding, not enough to
prove isolation or locking, because pg-mem's driver does not implement `ROLLBACK`. The suite takes
`CONFORMANCE_DATABASE_URL` and runs unchanged against a real server; do that before trusting it in
production, and expect `timestamptz`, `numeric` and `date` to be where any surprise is (they are the
three types the adapter has to convert, and `tables.ts` is where that conversion lives).

### 3.2 Shared repository conformance suite — **done 2026-08-17**

`packages/core/src/__tests__/conformance.test.ts`: 35 assertions over the repository interfaces,
run over every adapter, with everything store-specific confined to
`packages/core/src/__tests__/adapters.ts`. Two lanes by default (workbook over the memory driver,
Postgres over pg-mem) and two opt-in (`CONFORMANCE_XLSX=1` adds the workbook over a real `.xlsx`
file; `CONFORMANCE_DATABASE_URL` points the sql lane at a real server). A test fails if a lane
silently stops running.

### 3.3 Unit-test gaps (§2 Testing) — **mostly done 2026-08-15**

Now covered (106 tests across six new files, all listed in [completed.md](completed.md)):

- ~~Permission matrix~~ — `packages/shared/src/__tests__/permissions.test.ts`.
- ~~Workflow engine~~ — `packages/shared/src/__tests__/workflow.test.ts`.
- ~~Query language~~ — `packages/shared/src/__tests__/query.test.ts`, including the text → JSON →
  text → JSON round trip that keeps the chip bar and the query box from drifting.
- ~~Rank~~ — `packages/shared/src/__tests__/rank.test.ts`.
- ~~Cell hygiene~~ — `packages/core/src/__tests__/codec.test.ts`, plus `overflow.test.ts` for the
  chunking path end to end.
- ~~Migrations~~ — `packages/core/src/__tests__/migrations.test.ts`.

- ~~Query evaluator~~ — `packages/shared/src/__tests__/evaluate.test.ts` (41), added 2026-08-17.
  Every comparator, id-or-name matching on all nine denormalised fields, emptiness on single- and
  multi-valued fields, the three functions against a frozen clock, and `applyQuery`'s ordering rules.
  The queries are written as text and parsed, so the parser and the matcher cannot drift apart
  without one of the two files failing.

- ~~The audit-log writer's field-level before/after~~ — **done 2026-08-19**,
  `packages/core/src/__tests__/audit-trail.test.ts` (15). `diffFields` on its own — a field absent
  from a patch is not a clearing, a reordered label list is not a change — then the trail an issue
  actually accumulates: a creation row, one row per changed field with both values, *nothing* for a
  no-op update, a transition recorded as status **names** because the activity feed reads it
  straight, a trail that survives the issue's deletion, and rows scoped to their tenant.

Still uncovered at the unit level: `services/*.ts` beyond what the integration suites touch.

### 3.4 Component tests (§2) — **complete 2026-08-19**

The four §2 targets landed 2026-08-15 (58 tests over five files); the four *screens* §3.4 named as
still uncovered landed 2026-08-19 (78 more, below). The runner keeps `environment: 'node'` and
component files opt in with a `// @vitest-environment jsdom` pragma, so the workbook suite is not
slowed down by a DOM it does not use.

**2026-08-19 — three of the four named targets landed**, 46 tests:

- `BoardView.test.tsx` (17) — columns from statuses, cards resolved by status id, counts, the WIP
  limit *and* the feature flag that gates it, quick filters, free-text filter, swimlanes and their
  persistence, and the keyboard path: arrows, Enter, `i`, `1` driving the shared workflow engine,
  `9` refusing with an explanation, and a viewer's keypress answered with the missing permission.
- `IssueListView.test.tsx` (15) — the chips ⇄ query round trip through the UI in both directions,
  "advanced query" for a shape the chips cannot show, the URL carrying the whole view, a broken
  query reported with its position and *not* sent to the server, sorting through the query, the
  resizer as an announced splitter, selection and bulk actions including a partial refusal.
- `WorkflowEditor.test.tsx` (14) — the from×to matrix: a row per status plus the wildcard, no cell
  on the diagonal, the wildcard stored as `*`, a cleared cell dropping its transition, a new status
  wired in before it has an id, order_index renumbered by a move, and every control disabled with
  its reason for a role without `workflow.edit`.

Two notes for whoever writes the next one. Toasts belong to the app shell, so a component test
asserts on `useTransientStore`, not on the DOM. And **jsdom reports every element as zero-height**,
so a real virtualizer renders an empty window: `IssueListView.test.tsx` stubs
`@tanstack/react-virtual` to window nothing, and what that removes from the test — the measurement —
is the one thing jsdom could not have exercised anyway.

**2026-08-19, later — the fourth target landed too, so §3.4 is complete**, 32 more tests:

- `CommandPalette.test.tsx` (12) — four kinds of result in one list, an issue key typed in full
  ranking above the actions, subsequence matching (`gta` → "Go to all issues"), the arrow keys with
  `aria-activedescendant` following them, Enter running the active row, and the create action handing
  over to the modal rather than navigating.
- `TopBar.test.tsx` (12) — global search asking for nothing until something is typed, recent issues
  when the box is empty, issues + projects + people together, Enter opening the first match **and
  handing the search over as the result set** for previous/next, the `/` shortcut arriving as an event
  rather than a reach into the component, the notification bell's count in its accessible name and its
  descriptions in words, and the offline badge whose wording has to match what the queue really does.
- `StorageBanner.test.tsx` (8) — read-only with its reason and queue depth, the external-reload
  warning, the reload warning expiring, and the lock winning when both are true. Nothing rendered
  when nothing is wrong: a reassuring bar is noise.

### 3.5 Playwright suite (§2, §14.9) — **done 2026-08-15**

51 specs under `e2e/`, one happy path per screen plus §5.4 at the HTTP layer. Details in
[completed.md](completed.md). It found three real defects on its first run — §1.8, §1.9 and §1.10 —
which is the argument for the layer in one line. All three are now fixed, and §1.8 is the one worth
remembering: the `.first()` calls added to keep the specs green while it was mitigated were the
defect, written down and passing. They are gone, replaced by an assertion that exactly one issue
screen is mounted.

**Not covered yet:** drag and drop (dnd-kit under a real pointer), the offline queue *in a browser*
(needs `context.setOffline`; the queue's logic is now covered at the unit level by
`apps/web/lib/client/api.test.ts`), the storage read-only banner on screen (the store behaviour
behind it is covered by `storage-resilience.test.ts`), and anything genuinely multi-user — the suite
runs as one session at a time. "Two tabs on the same issue" and "a stale tab after a key rename" are
proved at the service level now (`stale-tab.test.ts`), which is where the behaviour lives, but not
through two real browser contexts.

### 3.6 Contract test suite (§2) — **done 2026-08-16**

`e2e/contract.spec.ts` drives a base URL and validates every answer against the zod schemas
`contracts/openapi.yaml` is generated from — 59 of 61 operations, the other two named with reasons in
`SKIPPED`, and a test that fails if that list grows silently. Point it elsewhere with
`CONTRACT_BASE_URL=…`, which is what makes §4.4 and §14.10 checkable rather than assertable.
`apps/web/test/api-surface.test.ts` is the no-server half: handlers, route table and client calls,
checked against each other on every commit. Details, and the five defects the suite found, in
[completed.md](completed.md).

**Not covered:** the suite asserts *shapes*, not behaviour — that is what the rest of the e2e suite
is for. And nothing yet runs it against a second implementation, because there is not one (§4.2).

### 3.7 Offline mutation queue (§10 Session and client) — **done 2026-08-15**

`apps/web/lib/client/offline-queue.ts`, the enqueue path in `api.ts` and the drain in
`useOfflineWatcher`. **Known limits, deliberate:** a queued write still rolls its optimistic update
back on screen (the change is held, not shown), and a replay that the server rejects is reported in a
toast and dropped rather than offered for merge. A queued-changes review panel would be the next step.

### 3.8 Tenant switch without re-authentication (§8.1) — **done 2026-08-15**

`auth.service.ts` `switchTenant`, `api/v1/auth/switch-tenant/route.ts`, `TopBar.tsx`.

### 3.9 Accessibility pass (§9, §15) — **the automated pass is done 2026-08-19; six defects fixed**

Two suites, because neither could do the other's half:

- `e2e/accessibility.spec.ts` — 24 specs. axe (WCAG 2.1 A + AA, **no rule excluded**) over all
  fourteen screens, three of them again in the dark theme, plus the four overlays, which axe cannot
  see until they are open. Then the parts axe cannot check at all: a card moved between columns
  from the keyboard alone, the skip link landing on `#main`, and a focus ring at twelve consecutive
  tab stops.
- `apps/web/app/tokens.test.ts` — 59 assertions computing WCAG contrast ratios from the token file
  itself, both themes, 4.5:1 for text and 3:1 for the borders and rings that carry meaning. A
  browser cannot check the theme nobody is currently looking at; this can.

**Six real defects, all fixed:**

| Defect | Where |
|---|---|
| `--line-strong` (every control border) at 2.3:1 light / 2.2:1 dark, against 3:1 | `tokens.css` |
| `--ink-tertiary` (11px metadata) at 4.1:1 on the page ground | `tokens.css` |
| `--ink-tertiary` at 4.1:1 on `--accent-faint`, the active sidebar item, dark theme only | `tokens.css` |
| `aria-sort` on a `<button>` — invalid; the state now goes in the accessible name | `IssueListView.tsx` |
| A focusable `role="separator"` with no `aria-valuenow` — the column resizer announced nothing | `IssueListView.tsx` |
| `aria-selected` on rows that are not in a listbox, and a backlog row that was a `role="button"` wrapping a link (invalid, and Enter did nothing) — the drag handle is now the focusable control | `IssueListView.tsx`, `backlog/page.tsx` |

The last one was the most worth finding: the row *looked* keyboard-operable and was not.

**Still outstanding, and it is not automatable:** a real screen-reader pass, particularly over the
Reports screen, where each chart is `aria-hidden` beside a visually-hidden data table. Whether that
pairing reads sensibly is a judgement, not a rule — axe is satisfied by it either way.

### 3.10 Edge cases to prove, not just to read (§10) — **complete 2026-08-19**

These appeared handled in the services and nothing tested them, which is the same as saying the
handling was a claim. Three suites, 31 tests, now fail if the behaviour regresses — all listed in
[completed.md](completed.md):

- ~~410 and a closing explanation when an issue is deleted while another user edits it~~ —
  `stale-tab.test.ts`, and `e2e/api-concurrency.spec.ts` at the HTTP layer.
- ~~A stale tab writing after a project-key rename~~ — `stale-tab.test.ts`: the old key resolves,
  the save lands, two renames deep still resolves, and an alias never reaches across tenants.
- ~~Two tabs open on the same issue~~ — `stale-tab.test.ts`: the second save is refused with the
  current row and the changed fields attached, and the first tab's work is intact.
- ~~Access token expiring mid-write (transparent refresh, single retry)~~ — `api.test.ts`, including
  the two failure modes: a second 401 is reported rather than refreshed again, and a failed refresh
  does not hide a dead session.
- ~~Workbook locked by desktop Excel: read-only banner, queued writes, backoff~~ —
  `storage-resilience.test.ts`: read-only with a true reason while the lock lasts, the change
  readable from the cache meanwhile, and the write landing and the banner clearing when it goes.
- ~~Corrupt or truncated workbook: refuse to boot, restore newest good backup~~ —
  `storage-resilience.test.ts`, including no-backup, no-restore-facility and corrupt-backup.
- ~~The offline queue itself — enqueue while offline, replay in order on reconnect, a 409 on replay
  reported and dropped, and a queue that survives a tab close~~ — `api.test.ts`, plus a connection
  lost mid-drain leaving the remainder for next time.

- ~~Scale: a 500-card column, a 20,000-row list, a 60-status project, an audit log past
  100,000 rows~~ — **done 2026-08-19**, `packages/core/src/__tests__/scale.test.ts`: 13 tests at
  the real numbers, with their own fixture generator (one repository transaction, because the
  service is one queued job per issue by design). Worth knowing: the file adds ~44s to the
  suite, which is the price of the actual numbers rather than a token ten rows.
- ~~Right-to-left text in cards and table cells~~ — **done 2026-08-19**, and it needed a code
  change rather than a test. `[dir='rtl']` alignment was the only handling present; user-authored
  text now carries `dir="auto"` (card summary and labels, the list's summary cell, the summary
  editor, rendered markdown) so a right-to-left summary cannot drag the punctuation of the
  left-to-right key beside it. `Bidi.test.tsx`, 8 tests, including two that assert the
  stylesheet rules jsdom cannot apply.

- ~~Refresh failure preserving unsaved form state and restoring after re-login~~ — **done
  2026-08-19, and it was a missing feature rather than a missing test.** The prompt and the return
  already worked (a 401 the client cannot refresh sends the shell to `/login?next=…` and back), but
  everything typed into an inline editor lived in `useState`, so the trip through the login screen
  took it. `apps/web/lib/client/drafts.ts` now keeps unsaved text in localStorage under one rule —
  **a draft is forgotten the moment the server agrees with it** — wired into the summary editor, the
  description editor and the comment box, each keyed by issue and field. A restored draft says so
  and offers to discard, because silently showing text the server does not have is worse than losing
  it: the next blur would save something the person did not just write. 19 unit tests
  (`drafts.test.ts`) and 5 browser specs (`e2e/session-loss.spec.ts`) that delete both cookies, sign
  in again, and check the text is still there.

**§3.10 is complete.** Every clause in §10 that this repo can prove without a second machine now has
a test that fails if the behaviour regresses.

### 3.11 Microsoft Graph storage driver — deferred by design, still unbuilt

`packages/core/src/workbook/graph-driver.ts` throws "not implemented in this build. Set
STORAGE_DRIVER=local_xlsx". The driver seam and the env var exist as §2 requires, and the brief calls
the server-local route the faster, simpler one — so this is a legitimate deferral, not an oversight.
It becomes mandatory the moment the workbook is meant to live in SharePoint, and then it also owes
§10's Graph behaviour: 429 backoff with jitter and a request budget. `config.ts` already carries the
five `GRAPH_*` settings.

---

## 4. Milestone 10 — phase-two groundwork — **all four landed**

§4.1 the document, §4.2 the skeleton, §4.3 the importer, §4.4 the mock run. What is left of the
milestone is not code: one `mvn verify` on a JDK 21 machine (§4.2) and one run of the importer
against a live Postgres (§4.3).

### 4.1 Freeze and publish the OpenAPI 3.1 document (§2, §14.10) — **done 2026-08-16**

`contracts/openapi.yaml`, emitted by `npm run contracts:emit` from the route table in
`packages/shared/src/contract.ts`: 61 operations across 40 paths, every schema named under
`components/schemas`, the recursive query language intact, and a test that fails if the checked-in
file drifts from the table or stops being parseable YAML. The surface grew by two beyond the §11
list: `POST /auth/switch-tenant` (§8.1) and `PATCH /admin/tenant` (§1.11).

**Worth knowing before generating from it:** `GET /admin/export` is the one operation that is not
enveloped, flagged `enveloped: false` in the table, because it is a file download.

### 4.2 Java 21 + Spring Boot 3 skeleton (§14.10) — **done 2026-08-19**

`services/api-java`, 171 files, none of them written by hand: `npm run emit:java` generates the
tree from the route table (12 controllers, 61 operations, DTOs from the same zod schemas the
routes validate against), `packages/core/src/repos/sql/tables.ts` plus the DDL's own column
types (15 JPA entities and repositories), `schema.sql` copied verbatim as the Flyway migration,
and `permissions.ts` (the 34-key `Permission` enum). Spring Security verifies the same HS256
token phase one issues and turns its `permissions` claim into authorities under their own
names, so `@PreAuthorize("hasAuthority('issue.create')")` will mean what the matrix means.
`java-skeleton.test.ts` (11 tests) fails if the tree drifts from the generator, including a
check that every file's directory matches its package declaration.

**Still outstanding, and the honest limit of the claim: it has never been compiled.** This
machine has JDK 8 and Maven 3.0.5; Spring Boot 3 needs JDK 17+ and Maven 3.9+. Run
`mvn -q verify` in `services/api-java` on a JDK 21 box and expect to fix something — the DTO
generator falls back to `JsonNode` wherever a schema is a genuine union, and those are the
fields most likely to need a hand-written type. Both the generated README and this line say so
rather than leaving it to be discovered.

**Deliberately not generated:** which permission guards which operation. The route table does
not carry it, and guessing it is the silent authorisation hole §6 warns about; it comes with
the service layer, from the `access.require(...)` calls the TypeScript services already make.

### 4.3 Workbook → Postgres importer (§14.10) — **done 2026-08-15**

`packages/core/src/scripts/import-postgres.ts`. Emits an ordered, transactional SQL file by default
and can apply it directly with `--execute` when `pg` is installed. **Untested against a live
database:** the generated file has been read and the row counts check out against the workbook, but
no Postgres instance was available in this session, so `psql -f` has not actually been run. Do that
before trusting it — most likely fixes are around timestamp formats and the `due_date` column.

### 4.4 Prove the front end runs unchanged against a Prism mock (§14.10) — **done 2026-08-19**

```bash
npm run test:mock
```

`playwright.mock.config.ts` stands up Prism over `contracts/openapi.yaml` and a front end whose
only difference from a normal run is `API_BASE_URL`; `e2e/prism-mock.spec.ts` (6 specs) walks the
shell, the projects screen, the issue list and the login post, and asserts that **every** API
call went to the mock and **none** to the app's own `/api/v1`. No application code changes, which
is the whole claim.

Three things worth knowing before running it again:

- Prism serves the operations at the **root**, not under `/api/v1`, because the server entry in
  the document is a relative URL. Hence `API_BASE_URL=http://127.0.0.1:4010` with no path.
- Prism **enforces** the document's `bearerAuth`, and a mock has no login to issue a real
  session, so the browser context presents a token — the same scheme any client of the Java
  service will use. Nothing about the app is stubbed to make this pass.
- It runs a **dev server**, not `npm start`, because the base URL is a build-time inline and
  rebuilding the production bundle would overwrite the one the main e2e suite serves.
- The main config **ignores** `prism-mock.spec.ts` (`testIgnore`), because under that config it would
  drive the app's own base URL and fail for the wrong reason. Found by running the whole suite: three
  of these specs failed that way before the ignore went in.

**What the mock cannot prove:** behaviour. A static mock answers with the same example every
time, so the contract suite (§3.6) cannot run against it wholesale — it creates a project and
then reads it back, and it looks for the seeded `OPS` project by key. Shapes are what a mock
proves, and shapes are what this checks.

~~**Name mismatch to settle first**~~ — **settled 2026-08-17.** The variable is `API_BASE_URL`, as
the brief names it; `NEXT_PUBLIC_API_BASE_URL` is accepted as an alias and `API_BASE_URL` wins when
both are set. The two are reconciled in `apps/web/next.config.mjs`, because a value the browser reads
has to be inlined under a `NEXT_PUBLIC_` name, and `apps/web/test/api-base-url.test.ts` fails if
either end is renamed. **Worth knowing before the mock run:** it is a build-time inline, so pointing
the front end elsewhere means `npm run build`, not a restart — putting it in the runtime environment
of an already-built image does nothing.

**What is left is the run itself:** install Prism, serve the document, build the app against the mock
and walk it. Nothing blocks it now.

---

## 5. Definition of done (§15)

| DoD clause | State |
|---|---|
| Repository suite passes identically on Excel and Postgres | ◐ — one suite, both adapters, green on every commit ([§3.1](#31-postgres-adapter-for-real-3-149-15--done-2026-08-17), [§3.2](#32-shared-repository-conformance-suite--done-2026-08-17)). The Postgres lane runs against pg-mem, not a live server; `CONFORMANCE_DATABASE_URL` closes that last gap and has not been run |
| Contract suite passes against Next.js and the mocked Java spec | ◐ — it passes against Next.js (59 of 61 operations, [§3.6](#36-contract-test-suite-2--done-2026-08-16)). A Prism mock of the document now exists and the front end is proved against it ([§4.4](#44-prove-the-front-end-runs-unchanged-against-a-prism-mock-1410--done-2026-08-19)), but the contract suite itself is stateful — it creates a project and reads it back — so a static mock cannot satisfy it. The remaining half needs the Java service answering, not another mock |
| No cross-tenant leak in any endpoint | ✓ tested (`tenant-isolation.test.ts`) |
| 50 parallel writes produce 50 correct rows | ✓ tested (`concurrency.test.ts`) |
| Every mutating control disabled with an explanation | ✓ built (`GuardedButton`, `permissionDeniedReason`) and now covered: the workflow editor for a role without `workflow.edit`, a viewer's keypress on the board, and `e2e/permissions.spec.ts` |
| Every screen has empty / loading / error / denied states | ✓ — the Reports screen was the last gap and now has all four |
| Fully operable from the keyboard | ✓ — the documented shortcuts, and now asserted in a browser: a card moved between columns from the keyboard alone, the skip link, and a focus ring at every tab stop ([§3.9](#39-accessibility-pass-9-15--the-automated-pass-is-done-2026-08-19-six-defects-fixed)). One defect found doing it: a backlog row that looked operable and was not |
| Contrast at WCAG AA (§9) | ✓ — computed from the token file for both themes, 59 assertions; three failing pairs found and fixed |
| **README** documenting workbook layout, the single-writer constraint, the deployment restriction it implies, backup/restore, and the step-by-step migration to Java + Postgres | ✓ [README.md](README.md) |

The README covers all five required subjects, including the deployment restriction stated as a
blockquote: one long-lived Node process, no serverless, autoscaling disabled. Its "Migrating to Java 21
+ Spring Boot 3 on Postgres" section is the ordered version of §4 above, so keep the two in step when
either changes.

---

## 6. Suggested order

1. ~~§1 broken references~~ — **all twelve done.** 1.4 closed when the tree became a git repository;
   1.8 was the last one, and it was fixed rather than mitigated on 2026-08-17.
2. ~~§5 README~~ — **done**, see [README.md](README.md).
3. ~~§2.1 Reports UI~~ — **done**.
4. ~~§2.2, §2.3~~ — **done**.
5. ~~§3.4~~, ~~§3.5~~, ~~§3.6~~ — **done**. The contract suite landed with §4.1, which is the order
   that paid off: the document is generated from the same table the suite validates against.
6. ~~§3.7, §3.8~~ — **done**.
7. ~~§1.7~~ — **done**: chunking is built.
8. ~~§3.1, §3.2~~ — **done**: the Postgres adapter, gated behind the conformance suite, which is the
   order that paid off — the suite was written against the workbook adapter first, so every
   difference it found on the first run of the sql lane was a real difference and not a moved goal.
   What is left of it is one run against a live server, which needs a database rather than more code.
9. ~~§2.1's remainder, §3.3, §3.10~~ — **done 2026-08-17**, in that order, and the order mattered:
   the epic burndown was written with its service tests beside it, so the two decisions worth
   arguing about (join date, not creation date; issues when nothing is estimated) are pinned rather
   than remembered.
10. ~~§4 — the rest of phase two~~ — **done 2026-08-19.** The order paid off again: the skeleton is
    generated from the same route table the document is, so the drift guard came free, and the
    mock run needed no application change at all — which was the thing being tested.
11. ~~§3.10's scale and RTL clauses~~ — **done 2026-08-19.**
12. ~~§3.9's automated half, §3.3's audit-log clause, three of §3.4's four targets~~ — **done
    2026-08-19.** Doing the accessibility pass first paid off: it found six defects, and two of them
    were in the components §3.4 was about to get tests for, so the tests were written against fixed
    markup rather than pinning the bug.
13. What is left, in order of what it costs to close:
    - **One `mvn verify`** on a JDK 21 machine (§4.2). Needs a machine, not code.
    - **One conformance run** against a live Postgres, and one importer run against the same
      (§3.1, §4.3). `CONFORMANCE_DATABASE_URL` and `npm run import:pg -- --execute` are both wired.
      Docker is installed here but its daemon is not running, which is the whole blocker.
    - **A screen-reader pass** (§3.9), which is a judgement rather than a rule.
    - **The Graph driver** (§3.11), deferred by design until the workbook lives in SharePoint.
    - Smaller: unit tests for `services/*.ts` beyond what the integration suites already reach.

One thing chunking adds to §4.3: the importer reads through the cache, so it already sees
reassembled values and needs no change — but `text` columns in Postgres have no 32,000-character
ceiling, so the Overflow sheet has no counterpart there and simply disappears at the migration.

Do not renumber items when they land — strike them through here, move the detail to
[completed.md](completed.md), and leave the numbering alone, so links from commits and notes keep
resolving.
