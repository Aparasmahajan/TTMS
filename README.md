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

If you intend to commit, initialise the repository first — the pre-commit hook in `.husky/` needs a
`.git` directory to install, and `npm install` silently skips it otherwise:

```bash
git init
```

---

## Environment

No variable is loaded automatically; there is no dotenv dependency. Copy `.env.example` to
`apps/web/.env.local` for the web app (Next.js reads env files from the app directory, not the
monorepo root), and export the variables in your shell for the CLI scripts, which read `process.env`
only.

Every variable, its default and its meaning are documented in [.env.example](.env.example). The two
that matter most:

- `JWT_SECRET` — **required in production**; boot fails without it. Development falls back to a
  baked-in string.
- `STORAGE_DRIVER` — `local_xlsx` (supported) or `graph` (seam present, driver unimplemented).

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
| `npm run test:e2e` | Playwright — **not yet wired up**, see [pending.md](pending.md) §1.3 |
| `npm run import:pg` | Workbook → Postgres importer. Writes `data/postgres-import.sql` by default; `--reset` truncates the target tables first, `--out <file>` chooses the path, `--execute` applies it directly against `$DATABASE_URL` (needs `pg` installed — it is not a dependency) |

---

## Architecture

```
apps/web              Next.js 14 App Router, including app/api/v1/* route handlers
packages/core         Services, repositories, workbook driver, write queue — framework-free
packages/shared       Zod schemas, types, permission keys, workflow engine — runs on both sides
contracts             OpenAPI document (phase two — not yet created)
services/api-java     Spring Boot skeleton (phase two — not yet created)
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

- `ExcelRepositories` — complete, in use.
- `SqlRepositories` — interface-complete, unwired: every method throws until phase two supplies a
  `pg`-backed client. The Postgres DDL it targets is `packages/core/src/repos/sql/schema.sql`.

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

`packages/shared/src/api.ts` holds the zod schemas that validate every boundary. Freezing them as an
OpenAPI 3.1 document under `contracts/` is phase-two work; see [pending.md](pending.md) §4.1.

---

## Testing

```bash
npm test
```

114 tests over 9 files. Vitest runs in a Node environment with the workspace aliases wired in
`vitest.config.ts`.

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

Component tests (the dependencies are installed but `vitest.config.ts` still says
`environment: 'node'`) and the Playwright suite are **not** written yet. [pending.md](pending.md)
§3.4–§3.6 lists them with the files they need to cover.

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

Step 6 has landed; the rest is milestone 10, tracked in [pending.md](pending.md) §4.

1. **Freeze the contract.** Publish `contracts/openapi.yaml` (OpenAPI 3.1) covering the full surface.
   `packages/shared/src/api.ts` is the de facto contract today; the document must mirror it exactly,
   and from then on the document is the source of truth and the zod schemas mirror *it*.
2. **Build the contract test suite.** It must run against whichever implementation is configured, so
   both the Next.js routes and the Java service have to satisfy the same tests. Do this before the
   Java work, not after — it is what makes the swap provable.
3. **Complete the Postgres adapter.** `packages/core/src/repos/sql/repositories.ts` already has every
   method signature; supply a `pg`-backed `SqlClient` and real statements against
   `packages/core/src/repos/sql/schema.sql`.
4. **Prove adapter parity.** Factor the repository assertions into one suite and run it against the
   Excel adapter and the Postgres adapter. Identical results is a definition-of-done clause.
5. **Generate the Java skeleton** into `services/api-java`: controllers, DTOs and JPA entities from
   the OpenAPI document, Flyway migrations mirroring the SQL DDL, Spring Security wired to the same
   permission keys as `packages/shared/src/permissions.ts`.
6. **Write the importer.** ✅ `npm run import:pg`
   (`packages/core/src/scripts/import-postgres.ts`). It reads the workbook through the same cache
   every other reader uses and emits ordered, batched `INSERT`s inside one transaction, carrying ids
   across unchanged so the two stores can be compared row for row. Issues load in two passes, because
   `parent_id` and `epic_id` point back into the same table. It has been run against the seeded
   workbook (799 rows over 15 tables) but **not yet applied to a live database** — do that before
   trusting it.
7. **Prove the front end is unchanged** by pointing it at a Prism mock of the frozen spec, then at the
   real service. Settle the variable name first: the brief calls it `API_BASE_URL`, this build reads
   `NEXT_PUBLIC_API_BASE_URL`.
8. **Then, and only then, relax the deployment restriction.** Postgres provides the serialisation the
   workbook could not, so the write queue disappears and autoscaling becomes safe. Until every step
   above is done, the single-instance rule stands.

---

## Known gaps

Kept in one place so this file does not drift: [pending.md](pending.md). The short version — every
screen the brief asks for now exists, and the two client behaviours that used to promise more than
they did (the offline queue, the tenant switcher) do what they say. What remains: the Postgres
adapter is still a stub, there are no component or end-to-end tests, the accessibility pass has not
been run, and the OpenAPI freeze and the Java skeleton have not started.
#   T T M S  
 