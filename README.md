# TTMS — Ticket Management System

A multi-tenant issue and project tracker. Several unrelated companies share one deployment with
complete data isolation between them; each tenant has its own users, roles, projects, workflows and
issues. Agile features (sprints, points, epics, burndown, backlog ranking) are a per-project toggle, so
a project with agile off shows a board and a list with no agile vocabulary anywhere in its UI.

**Phase one — this build.** A Next.js 14 App Router application that owns an Excel workbook directly
through its own route handlers. One process, one writer, no separate service to deploy.

**Phase two — planned.** A Java 21 + Spring Boot 3 service on PostgreSQL exposing the identical HTTP
contract. The front end changes one environment variable to point at it. See
[Migrating to Java and Postgres](#migrating-to-java-21--spring-boot-3-on-postgres).

Everything is built against the brief in `Jira-like Project Management App.pdf`, which remains the
specification of record.

- **What is built, and where:** [completed.md](completed.md)
- **What is not:** [pending.md](pending.md)

---

## Quick start

Requires Node 20.11 or newer.

```bash
npm install
```

Generate the demo workbook (refuses to overwrite an existing one unless you pass `--force`, and copies
the previous file into `data/backups/` first):

```bash
npm run seed
```

Start the app on http://localhost:3000:

```bash
npm run dev
```

Sign in with any seeded account — the password for all of them is `password123`, printed by the seed
script along with the first ten addresses. `ada.blomqvist@northwind.example` exists in both
organisations, so use it to exercise the tenant chooser.

Check the workbook for integrity violations at any time:

```bash
npm run doctor
```

Committing runs the pre-commit hook in `.husky/` — lint, then typecheck, then the unit tests, cheapest
first, with no skip flag. `npm install` installs it through the `prepare` script. On a fresh clone
that has not run `npm install` yet, or if `git config core.hooksPath` is empty, put it back with:

```bash
npx husky
```

---

## Environment

No variable is loaded automatically; there is no dotenv dependency. Copy `.env.example` to
`apps/web/.env.local` for the web app (Next.js reads env files from the app directory, not the
monorepo root), and export the variables in your shell for the CLI scripts, which read `process.env`
only.

Every variable, its default and its meaning are documented in [.env.example](.env.example). The
three that matter most:

- `JWT_SECRET` — **required in production**; boot fails without it. Development falls back to a
  baked-in string.
- `STORAGE_DRIVER` — `local_xlsx` (supported) or `graph` (seam present, driver unimplemented).
- `REPO_ADAPTER` — `excel` (default) or `sql`. `sql` additionally needs `DATABASE_URL` and the
  optional `pg` package; the connection is opened at boot, so a bad value fails at start rather than
  on the first request.

---

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Next.js dev server on port 3000 |
| `npm run build` | Builds `@ttms/shared`, then `@ttms/core`, then the web app |
| `npm start` | Production server on port 3000 |
| `npm run seed` | Deterministic demo workbook (fixed seed `20260101`); `--force` to replace |
| `npm run doctor` | Scans the workbook for integrity violations; `--json` for machine output; exit 1 on any error |
| `npm test` | Vitest, once |
| `npm run test:watch` | Vitest, watching |
| `npm run typecheck` | `tsc -b` across all three projects |
| `npm run lint` | ESLint, zero warnings tolerated |
| `npm run format` | Prettier over the repo |
| `npm run test:e2e` | Playwright, 78 specs against a production build on port 3100 over its own workbook. Run `npm run build` first. Includes the axe accessibility sweep, which is the slow half |
| `npm run test:mock` | The §14.10 proof: the front end against a Prism mock of `contracts/openapi.yaml`, asserting no call reaches the app's own routes. Needs the network (Prism comes from `npx`) and is deliberately outside the commit gate |
| `npm run contracts:emit` | Regenerates `contracts/openapi.yaml` from the route table. Do not edit the YAML by hand — a test fails if it drifts |
| `npm run emit:java` | Regenerates `services/api-java` from the route table, the SQL DDL and the permission keys. Same rule: do not edit that tree by hand |
| `npm run import:pg` | Workbook → Postgres importer. Writes `data/postgres-import.sql` by default; `--reset` truncates the target tables first, `--out <file>` chooses the path, `--execute` applies it directly against `$DATABASE_URL` (needs `pg` installed — it is not a dependency) |

---

## Architecture

```
apps/web              Next.js 14 App Router, including app/api/v1/* route handlers
packages/core         Services, repositories, workbook driver, write queue — framework-free
packages/shared       Zod schemas, types, permission keys, workflow engine — runs on both sides
contracts             openapi.yaml — the frozen HTTP contract, generated from packages/shared/src/contract.ts
services/api-java     Spring Boot skeleton (phase two) — generated by `npm run emit:java`
data                  The workbook and its backups (git-ignored)
```

The layering is strict and load-bearing:

```
routes → services (business rules) → repositories (persistence) → storage driver
```

Routes never touch a repository. Services never know what a sheet is. Every repository method takes an
explicit `tenantId` as its first argument, filters by it, and asserts that each returned row's
`tenant_id` matches — a mismatch throws and is logged as a security event.

**No spreadsheet concept may appear above the repository layer** — not a sheet name, a row index, a
cell address or an A1 range. `packages/core/src/workbook/` is the only directory that knows those
exist. An ESLint rule (`no-restricted-syntax` in `.eslintrc.json`) fails the build on an A1-style
literal outside it. That discipline is what makes the whole persistence layer replaceable by a Java
service later; treat a violation as a bug, not a style nit.

There are two implementations of every repository interface, chosen by `REPO_ADAPTER`:

- `ExcelRepositories` — the workbook, and what this build runs on by default.
- `SqlRepositories` — Postgres, against `packages/core/src/repos/sql/schema.sql`. It talks to a
  `SqlClient` rather than to `pg` directly, so the package carries no database driver; the
  `pg`-backed client is `packages/core/src/repos/sql/pg-client.ts` and loads `pg` dynamically.

Both satisfy the same conformance suite on every `npm test` — see
[Adapter conformance](#adapter-conformance). Which one you get is the only difference between the
two deployments, and nothing above `repos/` can tell them apart.

The pure workflow engine in `packages/shared/src/workflow.ts` runs on both sides, so the board and the
issue detail screen can predict exactly what the server will allow and the two never disagree.

---

## The workbook

One sheet per entity, header row first, one row per record. IDs are UUIDv4. Timestamps are ISO 8601
UTC strings. Columns marked **JSON** hold stringified JSON — never delimiter-joined strings, so a
comma inside a label cannot break a column. Every sheet except `Tenants` and `_Meta` carries
`tenant_id`.

Defined in `packages/core/src/workbook/schema.ts`, which is the authority if this table and the code
ever disagree.

| Sheet | Columns |
|---|---|
| `Tenants` | id, name, slug, plan, logo_url, default_role_id, created_at, status |
| `Users` | id, tenant_id, email, password_hash, display_name, avatar_url, timezone, locale, status (`invited` \| `active` \| `deactivated`), last_login_at, created_at |
| `Roles` | id, tenant_id, key, name, description, is_system, **permissions** |
| `Memberships` | id, tenant_id, user_id, project_id (blank = org-wide), role_id, created_at |
| `Projects` | id, tenant_id, key, name, description, lead_user_id, issue_counter, **features**, default_assignee (`unassigned` \| `lead`), archived, created_at |
| `IssueTypes` | id, tenant_id, project_id, name, icon_key, color_key, is_subtask, is_epic, order_index |
| `Statuses` | id, tenant_id, project_id, name, category (`todo` \| `in_progress` \| `done`), order_index, wip_limit |
| `Transitions` | id, tenant_id, project_id, from_status_id (`*` = any), to_status_id, name, **allowed_role_keys**, **required_fields**, auto_assign_to_actor |
| `Issues` | id, tenant_id, project_id, key, type_id, summary, description, status_id, resolution, priority, assignee_id, reporter_id, sprint_id, parent_id, epic_id, story_points, original_estimate_min, **labels**, **components**, due_date, rank, created_at, updated_at, resolved_at, **watchers**, **alias_keys** |
| `IssueLinks` | id, tenant_id, source_issue_id, type (`blocks` \| `is_blocked_by` \| `relates_to` \| `duplicates` \| `is_duplicated_by`), target_issue_id, created_by, created_at |
| `Sprints` | id, tenant_id, project_id, name, goal, state (`future` \| `active` \| `closed`), start_date, end_date, completed_at, order_index |
| `Comments` | id, tenant_id, issue_id, author_id, body, **mentions**, created_at, edited_at, deleted_at |
| `SavedFilters` | id, tenant_id, owner_id, project_id, name, **query**, **columns**, shared, **starred_by**, created_at |
| `Notifications` | id, tenant_id, user_id, kind, issue_id, actor_id, **payload**, read_at, created_at |
| `AuditLog` | id, tenant_id, actor_id, entity, entity_id, action, field, old_value, new_value, at |
| `Overflow` | id, tenant_id, entity, entity_id, field, chunk_index, chunk |
| `_Meta` | key, value — holds `schema_version` and the migration history |

Two columns are additions to the brief's schema, both introduced by migrations:
`Issues.alias_keys` (old keys kept resolvable after an issue moves project or a project key is
renamed) and `SavedFilters.starred_by`.

### Things about it that are not obvious

**`rank` is a string, not a number.** Lexicographic, LexoRank-style, base-36, midpoint insertion. A
drag between two cards writes exactly one row instead of renumbering a column. When a gap can no
longer be split, the project's ranks are rebalanced.

**Issue keys come from a counter, never a row count.** `PROJECTKEY-N` where N is
`Projects.issue_counter`, incremented inside the same queued job that inserts the issue.

**Headers are validated by name, never by position.** Reorder columns in Excel freely; a *missing*
column fails loudly at boot rather than silently shifting every field by one. Unknown sheets are
ignored with a warning. Blank rows left behind by a user are skipped rather than becoming ghost
records.

**Every cell is written as text** (`t: 's'`, format `@`), and any user string starting with `=`, `+`,
`-` or `@` is prefixed with a single quote on write and stripped on read, so Excel never turns a
summary into a formula.

**Values past 32,000 characters are chunked into the `Overflow` sheet.** Excel's hard ceiling is
32,767; the codec reserves headroom at 32,000, and a longer value — a ten-page description, a very
large label list — is split across `Overflow` rows with a marker left in the original cell naming how
many chunks there are. Reassembly happens on load, so nothing above the workbook layer ever sees a
chunk. The sheet is rebuilt from scratch on every flush, so it cannot accumulate orphans.

There is still a limit, and it is a product limit rather than a crash: 64 chunks, about 2 MB in one
field. Past that the write is refused inside the transaction and the API answers **422** naming the
field, the length and the limit.

**The audit log rotates by year.** Past 100,000 rows it spills into `AuditLog_2026`, `AuditLog_2027`
and so on, all sharing the `AuditLog` column set.

**Migrations run on boot.** `_Meta.schema_version` drives an ordered list of migration functions
(`packages/core/src/workbook/migrations.ts`; current version **3**). The workbook is backed up first,
and a failed migration refuses to start the process rather than leaving a half-migrated file. A
workbook written by a *newer* build than the one booting is also refused.

---

## The single-writer constraint

Excel is a file-shaped database with no transactions, no row locks, no indexes and no full-text
search. This build makes that safe with exactly one mechanism: **a single in-process serial write
queue.**

- All reads hit an in-memory cache loaded at boot, which is authoritative for the process.
- Every mutation goes through `WorkbookStore.mutate()` (`packages/core/src/workbook/store.ts`), which
  runs jobs one at a time. Each job reads current state, validates, mutates memory, and schedules a
  flush. **This is the only place the workbook is ever written.**
- Writes arriving within 300 ms coalesce into one file write, but no API request is acknowledged
  before its own flush has landed.
- Flush is never in place: write `ttms.xlsx.tmp`, fsync, then rename over `ttms.xlsx`. A disk that
  fills mid-flush leaves the previous file intact.
- If the file changes underneath the process (someone edited it in Excel), the change is detected by
  mtime and size, the cache reloads, and a warning is logged — in-flight optimistic writes may then
  conflict, and clients see the normal 409 path.
- If the file is locked (desktop Excel leaves a `~$ttms.xlsx` owner file beside it), writes are queued
  and retried with backoff while the UI shows a persistent "read-only, retrying" banner.

### What that means for deployment

> **Phase one must run as exactly one long-lived Node process.**
>
> - Deploy to a single always-on instance. **Not** a serverless platform, which spawns concurrent
>   invocations that would each hold their own cache and their own queue and corrupt the workbook.
> - **Disable autoscaling.** Two replicas is data loss, not redundancy.
> - Do not run a second process against the same workbook — no cron job, no second dev server, no
>   `npm run seed` against a live file.
> - The Node runtime is required (not Edge): the workbook layer needs the filesystem and a
>   long-lived process.
>
> Horizontal scaling is a phase-two concern. In Postgres the write queue disappears, because the
> database provides the serialisation the workbook could not.

The concurrency guarantee is tested, not asserted: `packages/core/src/__tests__/concurrency.test.ts`
fires 50 parallel creates and asserts 50 distinct sequential keys and 50 rows on disk, then repeats
for 50 parallel rank updates in one column.

---

## Backup and restore

**Backups are automatic.** Before every rename-over, the current workbook is copied to
`data/backups/ttms-<ISO timestamp>.xlsx`. The newest `MAX_BACKUPS` (default 20) are kept and older
ones are pruned. `npm run seed --force` additionally writes a `pre-seed-<timestamp>.xlsx` copy before
replacing the file.

Backup filenames sort chronologically as strings, so "newest" is simply the last one alphabetically.

**Automatic restore.** If the workbook is corrupt or truncated at boot, the store logs the failure and
walks the backups newest-first, restoring the first one that parses. If none parse, the process
refuses to start rather than running on an empty file.

**Manual restore.**

1. Stop the application. This matters — a running process holds an authoritative in-memory cache and
   will flush it over whatever you put on disk.
2. Copy the chosen backup over the workbook:

```bash
cp data/backups/ttms-2026-08-10T18-58-25-422Z.xlsx data/ttms.xlsx
```

3. Verify before starting the app:

```bash
npm run doctor
```

4. Start the application. Note that restoring discards every change made after that backup was taken.

**What to back up off-box:** `data/ttms.xlsx` and `data/backups/`. Both are git-ignored by design —
the workbook is deployment state, not source. There is nothing else stateful; sessions live in signed
cookies.

**Editing the workbook by hand** is allowed — that is often why Excel was chosen. Prefer doing it
while the app is stopped. If you must do it live, expect the "read-only, retrying" banner while the
file is open, and expect the process to reload and warn once you close it. Never rename or delete a
header column: a missing one fails the next boot loudly.

---

## Auth and permissions

Email and password, bcrypt (cost 12), a short-lived JWT access token plus a rotating refresh token in
an httpOnly cookie. The auth module is structured so an OIDC/SAML provider can replace it without
touching route handlers.

**The tenant is resolved from the JWT claim and from nowhere else** — never a query parameter, a
header, or a body field a client controls. `withAuth` in `apps/web/lib/server/api.ts` is the single
boundary where that happens, and it also applies per-user write rate limiting and request logging
(tenant, user, route, duration, queue wait).

Permissions are string keys on roles. Roles are per-tenant and editable; five system roles (Org Admin,
Project Lead, Member, Contributor, Viewer) are seeded and cannot be deleted, only copied. A user's
effective permissions for a project are the union of their org-wide role and their project-specific
role.

A user who belongs to more than one organisation switches between them from the top bar without
signing in again: `POST /auth/switch-tenant` checks the target against the email the current token
already authenticated, issues a token for the account there, and revokes the previous refresh token.
The client then clears its entire query cache, so nothing from the previous organisation can survive
the switch.

Enforcement is server-side and non-negotiable. The client uses the same helper from
`packages/shared/src/permissions.ts` only to disable controls, and a disabled control always explains
itself — "Requires issue.transition in this project" — rather than silently doing nothing. Guardrails:
the last Org Admin cannot be demoted, deactivated or deleted; a role cannot be deleted while assigned
(reassignment is offered); nobody can grant a permission they do not hold.

---

## API

REST under `/api/v1`, all tenant-scoped from the token. Every response is enveloped as
`{ data, meta }` or `{ error: { code, message, details } }`.

Optimistic concurrency is mandatory on updates: send the row's known `updated_at`. If it differs from
stored, the response is **409** with the current row and the colliding fields, and the client shows a
non-destructive conflict banner offering keep-mine or take-theirs per field. Nothing is ever silently
overwritten. An issue deleted while you were editing it answers **410**.

`packages/shared/src/api.ts` holds the zod schemas that validate every boundary, and
`packages/shared/src/contract.ts` is the route table that says which schema belongs to which
operation. `contracts/openapi.yaml` is generated from that table by `npm run contracts:emit` — it is
the frozen contract phase two is built from, so change the table and re-emit rather than editing the
YAML. Three tests keep the three copies honest: the document against the table, the table against the
handlers on disk and against every call the web app makes, and — over a running server —
`e2e/contract.spec.ts`, which validates the answers themselves and takes a `CONTRACT_BASE_URL` so it
can be pointed at another implementation.

---

## Testing

```bash
npm test
```

375 tests over 26 files. Vitest runs in a Node environment with the workspace aliases wired in
`vitest.config.ts`; component tests opt into a DOM with a `// @vitest-environment jsdom` pragma at
the top of the file.

| Suite | Covers |
|---|---|
| `packages/core/src/__tests__/concurrency.test.ts` | §5.4: 50 parallel writes, keys, ranks, and what reaches the file |
| `packages/core/src/__tests__/tenant-isolation.test.ts` | §5.1: no read crosses a tenant boundary |
| `packages/core/src/__tests__/codec.test.ts` | Cell hygiene: formula quoting, Excel serial dates, JSON lists, the storable ceiling |
| `packages/core/src/__tests__/overflow.test.ts` | Chunking a long value across the `Overflow` sheet and back, including through a real `.xlsx` file |
| `packages/core/src/__tests__/migrations.test.ts` | Boot migrations: order, backfill, idempotence, refusal on a newer file |
| `packages/shared/src/__tests__/permissions.test.ts` | The permission matrix and the org ∪ project union |
| `packages/shared/src/__tests__/workflow.test.ts` | Transitions, the `*` wildcard, required fields, `resolved_at` |
| `packages/shared/src/__tests__/query.test.ts` | The query language, including the text ⇄ JSON round trip |
| `packages/shared/src/__tests__/rank.test.ts` | Midpoint insertion, exhaustion, rebalance |
| `apps/web/components/primitives.test.tsx` | Denied controls explain themselves; markers never rely on colour |
| `apps/web/components/board/BoardCard.test.tsx` | What the card shows, and that a single click does not open it |
| `apps/web/components/issue/ConflictBanner.test.tsx` | The 409 contract: both versions shown, nothing written until you choose |
| `apps/web/components/issue/CreateIssueModal.test.tsx` | Validation, "create another", draft recovery |
| `apps/web/components/reports/Charts.test.tsx` | Charts publish their numbers as a table and carry no literal colour |
| `packages/core/src/__tests__/org-permissions.test.ts` | Org-wide memberships survive a reload — the regression guard for the permission bug the e2e suite found |
| `packages/shared/src/__tests__/contract.test.ts` | `contracts/openapi.yaml` is what the route table emits, is valid YAML, references components by name only, and keeps the query language recursive |
| `apps/web/test/api-surface.test.ts` | Route table ⇄ handlers ⇄ client calls: nothing documented without a handler, nothing served undocumented, nothing called that is not answered |
| `apps/web/lib/client/result-set.test.ts` | Previous/next: every kind of result-set reference survives the trip through a URL |
| `packages/core/src/__tests__/conformance.test.ts` | §15's parity clause: one set of repository assertions, run over the workbook adapter and the Postgres adapter — see below |
| `packages/shared/src/__tests__/evaluate.test.ts` | The query evaluator: every comparator, id-or-name matching, emptiness, the functions against a frozen clock, and the ordering rules |
| `packages/core/src/__tests__/epic-burndown.test.ts` | The epic burndown: scope from the day an issue *joined* the epic, remaining from the day it was finished, issue counts when nothing is estimated |
| `packages/core/src/__tests__/stale-tab.test.ts` | A tab open across a key rename, two tabs on one issue, and 410 for a caller holding a row that has since been deleted |
| `packages/core/src/__tests__/storage-resilience.test.ts` | A corrupt workbook restoring a backup or refusing to start; a workbook locked by desktop Excel going read-only and recovering |
| `apps/web/lib/client/api.test.ts` | The envelope, the single-retry token refresh, and the offline queue: enqueue, ordered replay, a refusal dropped and named, a drain interrupted |
| `apps/web/lib/client/browse-route.test.ts` | The guard that keeps the canonical issue route from rendering a stale second copy under the intercepted modal |
| `apps/web/test/api-base-url.test.ts` | `API_BASE_URL` and its `NEXT_PUBLIC_` alias resolve to the one value the client reads |
| `packages/core/src/__tests__/scale.test.ts` | §10's four sizes at their real numbers: 500 cards in a column, 20,000 rows through the cursor, 60 statuses, an audit log past the rotation threshold |
| `packages/core/src/__tests__/audit-trail.test.ts` | The audit log's field-level before and after, including the no-op update that must write nothing |
| `packages/core/src/__tests__/java-skeleton.test.ts` | `services/api-java` is what its generator emits, down to every file's package matching its directory |
| `apps/web/app/tokens.test.ts` | WCAG contrast computed from the token file, both themes — text at 4.5:1, controls and rings at 3:1 |
| `apps/web/lib/client/drafts.test.ts` | Unsaved text surviving a lost session, and being forgotten the moment the server agrees with it |
| `apps/web/components/board/BoardView.test.tsx` | Columns, counts, WIP limits and the flag that gates them, quick filters, swimlanes, and the whole keyboard path |
| `apps/web/components/board/Bidi.test.tsx` | Right-to-left summaries and labels isolated from the left-to-right chrome around them |
| `apps/web/components/list/IssueListView.test.tsx` | Chips ⇄ query in both directions, the URL carrying the view, sorting, the resizer, bulk actions |
| `apps/web/components/settings/WorkflowEditor.test.tsx` | The from×to matrix, the `*` wildcard row, and every control disabled with its reason |
| `apps/web/components/shell/CommandPalette.test.tsx` | Four kinds of result in one list, fuzzy matching, and the keyboard |
| `apps/web/components/shell/TopBar.test.tsx` | Global search, the notification bell, and the offline badge |
| `apps/web/components/shell/StorageBanner.test.tsx` | Read-only and external-reload states — and nothing at all when nothing is wrong |

### Adapter conformance

`conformance.test.ts` is the suite both repository adapters have to satisfy. It talks only to the
interfaces in `packages/core/src/repos/types.ts`, and everything that differs between the two stores
lives in `packages/core/src/__tests__/adapters.ts`, so an assertion that could only be written
against one of them cannot get in.

Two lanes run by default: the workbook adapter over the memory driver, and the Postgres adapter over
[pg-mem](https://github.com/oguimbal/pg-mem), which loads the real `schema.sql` and executes the real
statements in process. Two more are opt-in:

```bash
CONFORMANCE_XLSX=1 npm test                                     # + the workbook over a real .xlsx file
CONFORMANCE_DATABASE_URL=postgres://…/scratch npm test          # the sql lane against a real server
```

pg-mem proves that every statement is valid against the DDL, that the clauses select what they claim,
and that a Postgres row decodes to the same domain object the workbook produces. It does **not**
prove isolation or locking — its driver does not implement `ROLLBACK`, so the suite's rollback is a
snapshot restore. `CONFORMANCE_DATABASE_URL` runs the identical assertions against a real server,
and **drops and recreates the `public` schema**, so point it at a throwaway database only.

End to end:

```bash
npm run build      # the suite serves a production build
npm run test:e2e   # 78 specs
```

It seeds and serves its own workbook (`data/e2e.xlsx`, port 3100), so it never touches the one you
are developing against. `e2e/accounts.ts` holds the seeded logins the specs use.

Two switches for a machine without memory to spare. One Playwright worker holds one browser and one
server across all 78 tests, and on a box already in swap that growth turns ten-second specs into
minute-long ones:

```bash
E2E_WORKBOOK=%TEMP%\ttms-e2e.xlsx npm run test:e2e   # workbook off a synced disk
```

```bash
E2E_SKIP_SEED=1 npx playwright test board            # reuse the seed, run one file at a time
```

`E2E_SKIP_SEED` is for chunked runs only — the specs assert on `OPS-4` by name, so a chunked run
still has to begin from a real seed. Never in CI.

If a run fails in ways that look impossible, check for a leftover server first:
`netstat -ano | findstr :3100`. `reuseExistingServer` is on locally by design, so an orphan from an
interrupted run gets adopted silently and serves the old build.

The contract suite is `e2e/contract.spec.ts` — 59 of the 61 documented operations validated against
the schemas `contracts/openapi.yaml` is generated from, driven by `CONTRACT_BASE_URL` so it can be
pointed at a second implementation. [pending.md](pending.md) §3.4 lists the screens component tests
do not reach, and §3.5 lists what the end-to-end suite does not cover — drag and drop, the offline
queue, and anything multi-user.

### Accessibility

Two suites, because neither can do the other's half.

`e2e/accessibility.spec.ts` runs axe at WCAG 2.1 A and AA over every screen, three of them again in
the dark theme, and the four overlays axe cannot see until they are open — **no rule is excluded**,
because an exclusion is a decision to ship a defect. It then checks what axe cannot: a card moved
between columns from the keyboard alone, the skip link, and a visible focus ring at twelve
consecutive tab stops.

`apps/web/app/tokens.test.ts` computes WCAG contrast ratios from `tokens.css` itself, for both
themes — 4.5:1 for text, 3:1 for the borders and rings that carry meaning. A browser can only check
the theme it is rendering; this checks the one nobody is looking at, which is where two of the three
contrast defects found during the pass were hiding.

Both run in the normal suites. Six real defects came out of writing them, listed in
[completed.md](completed.md); the one still open is a screen-reader pass over the reports screen,
where each chart is `aria-hidden` beside a visually-hidden data table — whether that pairing reads
sensibly is a judgement no rule settles.

---

## Seeded demo data

`npm run seed` is deterministic — fixed seed `20260101`, so tests can rely on it. It generates two
tenants, **Northwind Logistics** and **Cobalt Analytics**, each with 8 users spread across roles and
three projects:

| Key | Project | Agile | State |
|---|---|---|---|
| `OPS` | Platform Operations | on | active |
| `SUP` | Customer Support | off | active |
| `LEG` | Legacy Migration | on | archived |

Plus custom workflows differing per project, four sprints (one closed, one active, two future),
roughly 120 issues with realistic distributions, epics with children, subtasks, blocking links, 200
comments and a populated audit log.

Both tenants use the same project keys on purpose: keys are unique per tenant only, which is exactly
the case that catches a lookup missing its `tenantId`.

---

## Migrating to Java 21 + Spring Boot 3 on Postgres

The whole architecture exists to make this step boring. The repository boundary is the seam, the
HTTP contract is the insurance, and no spreadsheet concept has ever reached the browser.

Steps 1, 2, 3, 4 and 6 have landed; the rest is milestone 10, tracked in [pending.md](pending.md) §4.

1. **Freeze the contract.** ✅ `contracts/openapi.yaml` (OpenAPI 3.1), 61 operations over 40 paths,
   emitted from the route table in `packages/shared/src/contract.ts` by `npm run contracts:emit`.
   Every schema is named under `components/schemas`, so a generator produces DTOs rather than
   anonymous objects. One operation is not enveloped and says so: `GET /admin/export` is a download.
2. **Build the contract test suite.** ✅ `e2e/contract.spec.ts` validates a running implementation's
   answers against the same schemas the document is generated from — 59 of the 61 operations, the
   other two named with reasons — and takes `CONTRACT_BASE_URL`, so the Java service satisfies the
   same tests by being pointed at. `apps/web/test/api-surface.test.ts` is the static half. Both
   landed before any Java work, which is what makes the swap provable rather than asserted.
3. **Complete the Postgres adapter.** ✅ `packages/core/src/repos/sql/repositories.ts` — all sixteen
   repositories against `packages/core/src/repos/sql/schema.sql`, behind the `SqlClient` interface so
   nothing in the package imports a database driver. `packages/core/src/repos/sql/pg-client.ts`
   supplies the `pg`-backed one; `pg` is an optional dependency, loaded dynamically, and
   `REPO_ADAPTER=sql` + `DATABASE_URL` is all the runtime needs. Uniqueness is checked with a SELECT
   rather than left to the constraint, so both adapters raise the same error with the same message,
   and reads inside a unit of work run on that unit's connection, so a job sees its own earlier
   writes exactly as it does on the workbook.
4. **Prove adapter parity.** ✅ `packages/core/src/__tests__/conformance.test.ts` — one set of
   assertions over the repository interfaces, run over both adapters on every `npm test`. See
   [Adapter conformance](#adapter-conformance) for what each lane does and does not prove.
5. **Generate the Java skeleton.** ✅ `npm run emit:java`
   (`packages/core/src/scripts/emit-java.ts`) writes all 171 files of `services/api-java` — 12
   controllers over 61 operations from the route table, DTOs from the same zod schemas the routes
   validate against, 15 JPA entities whose field types come from the DDL rather than from the
   adapter's column kinds, `schema.sql` copied verbatim as the Flyway migration, and the 34-key
   `Permission` enum from `packages/shared/src/permissions.ts`. Nothing in that tree is written by
   hand and `java-skeleton.test.ts` fails if it drifts. **It has never been compiled** — this
   machine has JDK 8 — so treat the first `mvn -q verify` on a JDK 21 box as part of the work.
6. **Write the importer.** ✅ `npm run import:pg`
   (`packages/core/src/scripts/import-postgres.ts`). It reads the workbook through the same cache
   every other reader uses and emits ordered, batched `INSERT`s inside one transaction, carrying ids
   across unchanged so the two stores can be compared row for row. Issues load in two passes, because
   `parent_id` and `epic_id` point back into the same table. It has been run against the seeded
   workbook (799 rows over 15 tables) but **not yet applied to a live database** — do that before
   trusting it.
7. **Prove the front end is unchanged.** ✅ `npm run test:mock` stands up Prism over
   `contracts/openapi.yaml` and a front end pointed at it, and asserts that every API call went to
   the mock and none to the app's own routes — with no application change beyond the one variable.
   Repeat it against the real service when there is one. The variable is `API_BASE_URL`, as the
   brief names it —
   `NEXT_PUBLIC_API_BASE_URL` is accepted as an alias and `API_BASE_URL` wins if both are set. The
   two are reconciled in `apps/web/next.config.mjs`, because a value the browser reads has to be
   inlined under a `NEXT_PUBLIC_` name; the consequence is that it is baked at build time, so
   changing it means rebuilding rather than restarting.
8. **Then, and only then, relax the deployment restriction.** Postgres provides the serialisation the
   workbook could not, so the write queue disappears and autoscaling becomes safe. Until every step
   above is done, the single-instance rule stands.

---

## Known gaps

Kept in one place so this file does not drift: [pending.md](pending.md). The short version — every
screen the brief asks for now exists, the two client behaviours that used to promise more than they
did (the offline queue, the tenant switcher) do what they say, the contract is frozen and tested in
both directions, and the Postgres adapter is real and held to the same suite as the workbook one.

Milestone 10 is finished in code: the document is frozen, the Java skeleton is generated from it, the
importer exists, and the front end is proved against a Prism mock of it. The accessibility pass has
run and the six defects it found are fixed, and every §10 edge case this repo can prove without a
second machine now has a test.

What remains is mostly *runs on machines this one is not*:

- **`mvn -q verify`** in `services/api-java` on a JDK 21 box. The tree has never been compiled — this
  machine has JDK 8 and Maven 3.0.5.
- **The conformance suite and the importer against a live Postgres.** `CONFORMANCE_DATABASE_URL` and
  `npm run import:pg -- --execute` are both wired; neither has met a real server, so the pg-mem
  caveats above are the honest limit.
- **A screen-reader pass**, which is a judgement rather than a rule.
- **The Microsoft Graph driver** (§3.11), deferred by design until the workbook lives in SharePoint.
- Smaller: component tests for the shell, and unit tests for the services beyond what the integration
  suites already reach.
