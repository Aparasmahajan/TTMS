# TTMS — Completed work

What is built and where it lives, so nobody rebuilds it. Companion document:
[pending.md](pending.md). Section numbers (§) refer to `Jira-like Project Management App.pdf`.

**Audit date:** 2026-08-14 · **last updated:** 2026-08-15
**Verification level used below:**

- **tested** — a Vitest test asserts it.
- **read** — verified by reading the implementation; not covered by a test.
- **built, unproven** — the code exists and looks complete, but neither a test nor a manual run
  confirmed it.

Roughly 21,000 lines of TypeScript across `packages/shared`, `packages/core` and `apps/web`.
Milestones 1–8 are complete. Milestone 9 is part-done — the two client behaviours that used to
overstate themselves are real now, and the pure modules are under test — and milestone 10 has its
importer and nothing else.

As of 2026-08-15 the toolchain runs again: `npm run typecheck` and `npm run lint` are clean and
`npm run test` is 114 tests over 9 files, so "built, unproven" now means what it says rather than
"nothing could be executed".

---

## Milestone 1 — Foundation (§3, §4, §5) — complete

| Piece | Where | Level |
|---|---|---|
| Monorepo: `apps/web`, `packages/core`, `packages/shared`, npm workspaces, strict TS with `noUncheckedIndexedAccess` | root `package.json`, `tsconfig.base.json` | read |
| Shared zod schemas mirroring the HTTP contract | `packages/shared/src/api.ts`, `domain.ts` | read |
| Workbook schema: one sheet per entity, headers validated **by name not position**, `_Meta`, `Overflow`, yearly `AuditLog_YYYY` rotation | `packages/core/src/workbook/schema.ts` | read |
| Storage-driver seam behind `STORAGE_DRIVER` | `workbook/driver.ts`, `local-xlsx-driver.ts`, `memory-driver.ts` | read |
| In-memory cache, authoritative for the process, with lookup maps | `workbook/cache.ts` | read |
| Single serial write queue — the only writer | `workbook/queue.ts`, `workbook/store.ts` | tested |
| Atomic flush: temp file → fsync → rename, previous file left intact on failure | `local-xlsx-driver.ts:135` | read |
| Debounced flush (300 ms) that never acknowledges before the flush lands | `workbook/store.ts:14` | tested |
| Rotating backups, capped at 20 (`MAX_BACKUPS`) | `config.ts`, `store.ts`; `data/backups/` | read |
| External-edit detection via mtime/etag, reload with a loud warning | `store.ts:362` | read |
| Read-only detection (workbook locked in desktop Excel) with reason surfaced to the UI | `store.ts:335`, `components/shell/StorageBanner.tsx` | read |
| Sixteen repository interfaces, `tenantId` first on every method | `repos/types.ts` | read |
| Excel adapter, all sixteen | `repos/excel/repositories.ts` (897 lines), `excel/base.ts` | tested |
| SQL adapter as an interface-complete stub + Postgres DDL | `repos/sql/repositories.ts`, `repos/sql/schema.sql` | read — real bodies are [pending §3.1](pending.md) |
| Cell hygiene: text coercion, `= + - @` quoting on write and stripping on read, Excel serial dates back to ISO, lists as JSON so a comma in a label is harmless | `workbook/codec.ts` | tested — `__tests__/codec.test.ts` (21) |
| **Overflow chunking**: a value too long for one cell is split across the `Overflow` sheet and reassembled on read | `workbook/cache.ts`, `workbook/codec.ts` | tested — `__tests__/overflow.test.ts` (12), including a real `.xlsx` round trip. Added 2026-08-15; see the section below |
| LexoRank-style ranking, base-36 midpoint insertion, rebalance when a gap cannot split | `packages/shared/src/rank.ts`, `services/issue.service.ts` | tested — `__tests__/rank.test.ts` (10) covers midpoint insertion at both ends, 40 successive splits of the tightest possible gap without a collision, and the typed `RankExhaustedError` that asks for a rebalance rather than returning an unusable rank; `concurrency.test.ts` covers ordering under parallel writes |
| Migrations driven by `_Meta.schema_version`, backup first, refuse to start on failure or on a newer version | `workbook/migrations.ts` (3 migrations) | tested — `__tests__/migrations.test.ts` (6): version order and no gaps, only the migrations above the file's version run, the alias-keys backfill lands, the new version persists so a second boot is a no-op, and a workbook from a newer build is refused with the file left untouched |
| Referential integrity enforced above the file: no orphans, no self-parenting, no parent/epic cycles, unique (tenant, email) and (tenant, project key) | `services/*`, `scripts/doctor-checks.ts` | read |
| `npm run doctor` — scans the workbook and reports violations | `scripts/doctor.ts`, `doctor-checks.ts` (239 lines) | read |
| `npm run seed` — deterministic, fixed seed `20260101`: 2 tenants, 8 users each, 3 projects per tenant (agile on / agile off / archived), differing workflows, 4 sprints, ~120 issues, epics, subtasks, blocking links, comments, audit log | `scripts/seed.ts`, `seed-data.ts` (518 lines) | read |
| **§5.4 concurrency test** — 50 parallel creates give 50 distinct sequential keys and 50 rows; 50 parallel rank updates leave a total order; mixed writes never interleave; the file on disk holds all 50 after the flushes settle | `packages/core/src/__tests__/concurrency.test.ts` (4 tests) | tested |
| **§5.1 tenant isolation test** — no read crosses tenants, same project key legal in two tenants, same email legal in two tenants, a valid foreign id still cannot reach across | `__tests__/tenant-isolation.test.ts` (4 tests) | tested |

---

## Milestone 2 — Auth, tenancy, permissions (§6, §8.1, §8.2) — complete

- Email + password, bcrypt cost 12 (configurable), short-lived JWT access token plus rotating refresh
  token in an httpOnly cookie, structured so an OIDC/SAML provider could replace it without touching
  route handlers — `services/auth.service.ts` (331 lines), `lib/server/api.ts`. **read**
- Tenant resolved **from the JWT claim only** — never a query parameter, header or body field.
  `withAuth` is the single boundary; documented at `lib/server/api.ts:20`. **read**
- Login with a tenant chooser when the email exists in more than one tenant — `app/login/page.tsx`.
  **read**
- **Tenant switching without a second sign-in** (§8.1) — `auth.service.ts` `switchTenant` finds the
  account with the same email in the target organisation, checks that both it and the organisation
  are active, and issues a token for it; `api/v1/auth/switch-tenant/route.ts` sets the new cookies
  and revokes the previous refresh token, so one browser holds one session. The client clears the
  whole query cache and returns to the home screen. The tenant still never travels on the wire as an
  input — the route validates the target against the authenticated email and answers with a *token*,
  whose `tid` claim is what every later request is read from. **read** (added 2026-08-15)
- Invite acceptance via signed token link — `app/accept-invite/page.tsx`,
  `api/v1/auth/accept-invite/route.ts`. **read**
- Complete permission-key set, five seeded system roles that cannot be edited or deleted (only
  copied), org-wide ∪ project-specific scope resolution, and the `permissionDeniedReason` helper the
  client uses to explain disabled controls — `packages/shared/src/permissions.ts` (283 lines).
  **tested** — `packages/shared/src/__tests__/permissions.test.ts` (12 tests): the key set has a
  label for every key, the five roles nest admin ⊇ lead ⊇ member ⊇ contributor ⊇ viewer, no role but
  Org Admin holds an `admin.*` key, effective access is the union of the org grant and *that*
  project's grant only, unknown keys in a row are dropped, and nobody can grant what they do not hold
- Server-side enforcement in one place — `services/access.service.ts` (`require`, `requireAny`).
  **read**
- Guardrails: the last active Org Admin cannot be demoted or deactivated; system roles cannot be
  deleted; a role in use offers reassignment; nobody grants a permission they do not hold —
  `services/admin.service.ts:255`. **read**
- `/me` returning user, tenants, memberships and effective permissions per project. **read**
- App shell: fixed top bar (product mark, project switcher, global search, create, notifications,
  avatar menu), collapsible sidebar with the project's views and starred projects, persisted sidebar
  state and last-visited view per project — `components/shell/*`, `lib/client/stores.ts`. **read**
- Rate-limited writes per user and structured request logging with tenant, user, route, duration and
  queue wait — `lib/server/api.ts:74`, `:138`. **read**

---

## Milestone 3 — Issues, workflow, detail screen (§7, §8.5, §8.7) — complete

- Issue CRUD with optimistic concurrency: every update carries the known `updated_at`, a mismatch
  answers 409 with the current row — `services/issue.service.ts` (981 lines), `errors.ts`. **read**
- Issue keys `PROJECTKEY-N` from `Projects.issue_counter`, incremented inside the same queued job
  that inserts the row — never from a row count — `repos/excel/repositories.ts:331`. **tested**
- Pure workflow engine shared by client and server: `allowedTransitions`, `*` wildcard, per-transition
  required fields and role keys, auto-assign to actor, `resolved_at` stamped on entering a done
  category and cleared on leaving — `packages/shared/src/workflow.ts` (210 lines).
  **tested** — `packages/shared/src/__tests__/workflow.test.ts` (13 tests), including the two
  behaviours that are easy to get wrong: the `*` wildcard matches the current status but the
  resulting self-move is dropped, and a resolution is required on the way into any done status
  whether or not the transition was configured with one
- Issue detail at `/browse/PROJ-123`, also a modal over the board through a parallel route slot with
  the URL updated, surviving refresh — `app/(app)/browse/[key]/page.tsx`,
  `app/(app)/@modal/(.)browse/[key]/page.tsx`. **read**
- Detail screen: inline-editable summary, markdown description with preview, subtasks with progress,
  links grouped by type, comment thread with markdown and @mentions and soft delete, activity feed
  from the audit log filterable to comments / history / all, right rail with every field inline
  editable and saving on blur, header actions watch / share / clone / move / delete —
  `components/issue/IssueDetail.tsx`, `lib/client/markdown.tsx`. **read**
- **Previous / next through the originating result set** (§8.5) — `lib/client/result-set.ts`. The
  ordering is not copied into the link; a *description* of it is (`?from=list&q=…`,
  `?from=board&project=…&sprint=…`, `?from=search&q=…`) and the detail screen re-derives the list
  from the same query key the originating screen used, so stepping through costs no extra fetch and
  the position survives a refresh or a paste. The control shows "4 of 37" and disables at both ends.
  Wired into the list view, the board (including the keyboard `Enter`) and global search; the
  backlog is not wired ([pending §2.2](pending.md)). **read** (added 2026-08-15)
- Non-destructive conflict banner naming the changed fields with keep-mine / take-theirs per field —
  `IssueDetail.tsx:767`. **read**
- 410 handled: a deleted issue closes the view with an explanation rather than an error —
  `IssueDetail.tsx:115`. **read**
- Create-issue modal: opens anywhere including `c`, remembers last project and type, "create another"
  retaining project/type/sprint, localStorage draft recovery, validation focusing the first error,
  toast linking to the new key — `components/issue/CreateIssueModal.tsx`. **read**
- Every mutation writes field-level before/after to the audit log, and both the activity feed and the
  audit screen read from it — `services/audit.service.ts`. **read**

---

## Milestone 4 — Board (§8.3) — complete

`components/board/BoardView.tsx` (746 lines), `BoardCard.tsx`, `api/v1/boards/[projectId]/route.ts`.
**read**

- Columns from the project's statuses; dnd-kit drag between and within columns with optimistic
  reordering and rollback on failure.
- Compact cards: key, summary, type marker, priority marker, labels, points, assignee avatar.
- Column headers with count and WIP limit, switching to a warning state when exceeded.
- Swimlanes by none / assignee / epic / priority.
- Quick filters (mine, unassigned, updated recently, by label) plus free-text.
- Column collapse, card context menu.
- Keyboard: arrows move focus, Enter opens, `a` opens the assignee picker, `i` assigns to me,
  `1`…`9` transition to the nth allowed status via the shared engine.
- Card context menu on right-click: open, assign, assign to me, copy link — the pointer route to the
  same actions the keyboard has.
- TanStack Virtual on columns past 100 cards.
- Sprint-scoped when agile is on, all open issues when off.
- dnd-kit keyboard sensor with drag announcements.

---

## Milestone 5 — Backlog and sprints (§8.4) — complete

`app/(app)/projects/[key]/backlog/page.tsx` (727 lines), `services/sprint.service.ts`,
`api/v1/sprints/*`, `api/v1/backlog/[projectId]/route.ts`. **read**

- Stacked sections per future/active sprint, then the backlog; drag between sections and rank within.
- Multi-select with shift-click and ctrl/cmd-click for bulk moves.
- Per-sprint header: name, dates, goal, issue count, point totals per status category.
- Create, edit, start and complete sprint. Start validates that no other sprint is active unless
  `parallelSprints` is enabled (`sprint.service.ts:98`); complete asks where incomplete issues go —
  next sprint, a specific sprint, or the backlog.
- Inline create at the bottom of every section.
- Hidden entirely when agile is off — the sidebar drops the entry and turning agile off hides sprint
  data without deleting it (§1).
- Keyboard sensor and announcements, as on the board.

---

## Milestone 6 — List view, query language, filters (§8.6) — complete

`components/list/IssueListView.tsx` (794 lines), `app/(app)/issues/page.tsx`,
`app/(app)/projects/[key]/list/page.tsx`, `packages/shared/src/query.ts` (526 lines),
`evaluate.ts` (212 lines), `services/filter.service.ts`. **read**

- Dense virtualized table; configurable and reorderable columns persisted per saved filter; sort by
  any column; compact row height. Column widths are draggable from the header separator and nudgeable
  with the arrow keys, but they are a per-session preference — they are *not* persisted with the
  saved filter, which is what an earlier version of this document claimed.
- Multi-select with a bulk action bar (transition, assign, add label, move to sprint, delete) over
  `POST /issues/bulk`.
- Inline edit of assignee, status and priority in the row.
- Chip filters (project, type, status, assignee, reporter, label, sprint, priority, created/updated
  ranges, text) with an escape hatch to the text query language.
- Hand-written tokenizer and recursive-descent parser producing the same JSON query object the chips
  produce, so both surfaces stay in sync. **tested** — `packages/shared/src/__tests__/query.test.ts`
  (32 tests). Thirteen text → JSON → text → JSON round trips pin the property the two surfaces
  depend on, including a comma inside a value and a value that looks like an Excel formula; the rest
  cover precedence (AND binds tighter than OR), the word forms (`IS EMPTY`, `CONTAINS`, `NOT IN`),
  the field aliases, and chips ⇄ query in both directions
- Save, rename, star and share filters; all filter state lives in the URL so a view can be pasted.
- Cursor pagination on `GET /issues`.

---

## Milestone 7 — Settings, admin, audit (§8.8, §8.9) — complete

- Project settings tabs — Details (including a key rename that rewrites every issue key inside one
  queued job and keeps the old key as an alias), Features (agile, sub-tasks, time estimates, parallel
  sprints, WIP limits), Issue types, Statuses and workflow, Members and roles with the last-lead
  guard, Danger zone with a typed confirmation — `app/(app)/projects/[key]/settings/page.tsx`
  (620 lines), `services/project.service.ts` (467 lines). **read**
- Workflow editor as a two-pane screen: reorderable statuses on the left, a from×to checkbox matrix on
  the right, per-transition settings in a side panel. No node graph, as specified —
  `components/settings/WorkflowEditor.tsx` (476 lines). **read**
- Deleting a status or issue type still in use requires remapping first — `project.service.ts`. **read**
- Admin users: status, role, last login, invite, deactivate, reactivate, force sign-out, bulk CSV
  invite; users are never hard-deleted, authorship is kept, and open issues can be reassigned in bulk —
  `app/(app)/admin/users/page.tsx` (443 lines), `admin.service.ts` (477 lines). **read**
- Admin roles: full permission matrix as a checkbox grid, role duplication, preview of what a role can
  reach — `app/(app)/admin/roles/page.tsx` (266 lines). **read**
- Tenant profile — `app/(app)/admin/organisation/page.tsx`. **read**
- Audit log with entity, actor, date-range and field filters, cursor-paginated, plus CSV export —
  `app/(app)/admin/audit/page.tsx`, `api/v1/admin/audit/route.ts`, `api/v1/admin/export/route.ts`.
  **read**

---

## Milestone 8 — Global behaviours (§9) — complete

- Notifications: in-app, written on assign, mention, comment on a watched issue and status change on a
  watched issue; bell with unread count, mark one/all read; email behind a stubbed adapter interface as
  §9 specifies — `services/notification.service.ts`, `TopBar.tsx`, `api/v1/notifications/*`. **read**
- Command palette: fuzzy search over issues, projects, people and actions —
  `components/shell/CommandPalette.tsx`. **read**
- Global search: type-ahead over key, summary and description, tenant-scoped, with recent-issue history
  when empty, implemented as a prefix + substring scan over the in-memory cache —
  `services/search.service.ts`, `TopBar.tsx`. **read**
- Keyboard layer with the "never fire while a text input has focus" rule enforced in one place, plus
  the shortcut sheet — `components/shell/GlobalShortcuts.tsx`, `ShortcutsSheet.tsx`,
  `lib/client/hooks.ts` (`isTypingTarget`). **read**
- Optimistic UI with rollback and an explanatory toast on failure; no card left visually moved after a
  rejected write — `BoardView.tsx`, `providers.tsx`. **read**
- Empty, loading, error and permission-denied states designed per screen, with skeletons matching final
  layout — `components/primitives.tsx` (340 lines). **read**
- Accessibility groundwork: skip link, visible focus rings, labelled controls, `aria-live` toast
  region, dnd keyboard sensors with announcements, `prefers-reduced-motion` — `app/globals.css`,
  `app/tokens.css`. **read** (the pass itself is [pending §3.9](pending.md))
- Offline mutation queue with replay on reconnect (§10) — see the milestone 9 section below.
---

## Reports (§8.10) — complete, added 2026-08-15

`app/(app)/projects/[key]/reports/page.tsx`, `components/reports/Charts.tsx`, and the chart block in
`app/globals.css`. The server half was already there: `services/report.service.ts` computes the
series and `api/v1/reports/[projectId]/route.ts` serves all three in one response. **read**

- **Sprint burndown** — points remaining per day against the ideal line, for the active sprint by
  default. The sprint lives in the URL (`?sprint=<id>`) like every other filter, so a report can be
  pasted and land on the same sprint.
- **Velocity** — committed against completed points over the last ten closed sprints, with the mean
  completed drawn across it.
- **Cumulative flow** — issue count per status per day over the last thirty days, stacked.
- **No charting dependency**, as §8.10 requires: the components turn the server's numbers into SVG
  paths by hand. `apps/web/package.json` is unchanged.
- **Nothing is carried by colour alone** (§12): burndown is a solid accent line with square markers
  against a dashed grey ideal; velocity is an outlined bar beside a filled one with both values
  printed; the cumulative-flow bands are six hatch geometries, labelled in the legend. Every stroke
  and fill resolves to a token through a CSS class, so the dark theme is still a token swap and there
  is no hex in the component.
- **Every chart also emits its numbers** as a visually-hidden table, so the drawing is never the only
  way to read it. The SVG itself is `aria-hidden`.
- **All four states** (§9): skeleton while loading, a denied state on 403, a retryable error state,
  and a distinct empty state per chart — "no sprint to burn down" links to the backlog, velocity
  explains that it needs a closed sprint.
- **Agile-gated at both ends**: the sidebar hides the entry when agile is off, and a pasted URL for a
  non-agile project explains why there is nothing to show and links to project settings rather than
  404-ing or showing an empty frame.

---

## Visual direction (§12) — complete

`app/tokens.css` and `app/globals.css`. **read**

Square corners, hairline borders, light neutral ground, a single steel-blue accent, condensed sans
headings over a normal sans body, 1.5px thin-stroke icons drawn in-repo (`components/primitives.tsx`),
line-drawing cards and panels with the primary button as the only solid accent object. Priority and
type shown as geometric marker **plus text**, never colour alone. Density: 28–32px rows, 13px body,
11px metadata. Palette, type scale and spacing are CSS custom properties in one token file, referenced
everywhere — no hard-coded hex in components. Dark theme by swapping token values only, with a toggle
in the avatar menu.

---

## API surface (§11) — complete

All 35 route files under `apps/web/app/api/v1/`, every response enveloped as `{ data, meta }` or
`{ error: { code, message, details } }`, Node runtime, tenant from the token. Verified present against
the §11 list: auth (login, refresh, logout, accept-invite, **switch-tenant**), `/me`, projects
(+ workflow, members), issues (+ transition, rank, move, clone, comments, links, watch, bulk),
comments, sprints (+ start, complete), filters, search, notifications, reports, admin (users, roles,
audit, export). **read**

`POST /auth/switch-tenant` is the one route beyond the §11 list; it exists because §8.1 asks for a
switcher that does not re-authenticate, and it needs to be in the OpenAPI freeze
([pending §4.1](pending.md)).

---

## Overflow chunking (§5.5) — added 2026-08-15

`workbook/cache.ts` and `workbook/codec.ts`. **tested** — `__tests__/overflow.test.ts` (12).

Excel stops at 32,767 characters in a cell, and a ten-page description has to go somewhere. It is now
split across the `Overflow` sheet on write and reassembled on read, which is what §5.5 asked for and
what the README had been claiming.

- **The split happens on the encoded string**, after formula quoting and JSON stringifying, so
  reassembly is a plain join followed by the ordinary decode. Chunks are cut one character short of
  the ceiling, because a chunk that begins with `=` gains a quote when it is written into its own
  cell. A long JSON column — a 3,000-label list — chunks exactly like prose does.
- **The marker in the cell carries the chunk count**, so a reader can tell a complete reassembly from
  a truncated one. It is wrapped in control bytes, which is what makes it impossible for a summary
  someone types to be mistaken for a marker, or the reverse.
- **The Overflow sheet is derived, not maintained.** It is rebuilt from the live values on every
  flush, so a shrunk value's chunks and a deleted issue's chunks cannot outlive them, and there is no
  incremental bookkeeping to get wrong.
- **The size gate moved to write time.** `assertRowStorable` runs inside the transaction, so a value
  past what the workbook can hold (the cell ceiling times a 64-chunk limit, ~2 MB) is refused while
  the caller is still there to be told. Previously the check ran at flush time, which surfaced as a
  storage timeout on a queue nobody was waiting on. The API maps it to **422** naming the field, the
  length and the limit, rather than a 500.
- **Damage is survivable, and reported.** Chunks are ordered by `chunk_index` rather than by row
  order, so re-sorting the sheet in Excel is harmless. A missing chunk is logged loudly and reported
  by `npm run doctor` (orphan chunks, and runs that are not contiguous from 0), but it does not stop
  the boot — losing part of one description is not a reason to take the workbook down.
- **Proved against a real `.xlsx` file**, not just the memory driver: a 65,000-character description
  with a formula leader and a 3,000-entry JSON list, written, closed and reopened cold. That test is
  the only one in the suite that exercises `LocalXlsxDriver` end to end.

---

## Milestone 9 — hardening, part done

### Offline mutation queue (§10) — added 2026-08-15

`lib/client/offline-queue.ts`, the enqueue path in `lib/client/api.ts`, the drain in
`useOfflineWatcher`, and the banner in `app/providers.tsx`. **read**

- A write attempted with no connection is appended to a localStorage queue rather than lost, and the
  error it throws (`OfflineError`) says whether it was queued or refused, so the message on screen is
  true either way. Session calls (`/auth/*`) are never queued: replaying a credential exchange twenty
  minutes later is not a thing anyone wants.
- The banner counts what is waiting and says the queue is conflict-checked on the way in, which it
  now is: each entry keeps the `updated_at` the client held, so a replay meets exactly the same 409
  as a live write.
- Replay is strictly serial and in order — two edits to one issue must land in the order they were
  made. A rejected entry is named in a toast and dropped rather than retried forever, and the whole
  query cache is invalidated afterwards so the screen shows what the server holds.
- A queue left behind by a closed tab drains on the next load; going offline mid-drain stops it and
  leaves the remainder for next time.
- Known limits are written down in [pending §3.7](pending.md).

### Unit tests for the pure modules (§2 Testing) — added 2026-08-15

106 new tests over six files, all listed against the module they cover above:
`permissions.test.ts` (12), `workflow.test.ts` (13), `query.test.ts` (32), `rank.test.ts` (10) in
`packages/shared/src/__tests__/`, and `codec.test.ts` (21), `migrations.test.ts` (6),
`overflow.test.ts` (12) in `packages/core/src/__tests__/`. With the two suites that already existed
the total is 114 over 9 files.

---

## Repository documentation and tooling — added 2026-08-15

| File | Covers | Level |
|---|---|---|
| `README.md` | The §15 definition-of-done document: what the product is, quick start, environment, scripts, the strict layering and the no-spreadsheet-concepts-above-the-repository rule, the full workbook layout (every sheet and column, plus the non-obvious parts — string ranks, counter-derived keys, headers matched by name, forced text cells and formula quoting, Overflow chunking, yearly audit rotation, boot migrations), the single-writer constraint and the deployment restriction it implies, the backup and restore procedure, the auth and permission model, the API envelope and 409/410 contract, testing state, seeded demo data, and the ordered migration to Java 21 + Spring Boot 3 on Postgres | written from the source, not the brief |
| `.env.example` | Every variable `loadConfig()` reads, with defaults and consequences, plus the fact that nothing is loaded automatically — copy to `apps/web/.env.local` for the web app, export in the shell for the CLI scripts | verified against `packages/core/src/config.ts` |
| `.husky/pre-commit` | §2 Tooling: lint → typecheck → test, cheapest first, no skip flag | written; needs `git init` before husky can install it ([pending §1.4](pending.md)) |
| `packages/core/src/scripts/import-postgres.ts` | §14.10's one-off workbook → Postgres load, which `npm run import:pg` had pointed at an absent file since the script was named. Reads through the same cache every other reader uses, so decoding and formula unquoting are already done, and emits ordered, batched `INSERT`s inside one transaction against `repos/sql/schema.sql`. Ids carry across unchanged, so the two stores can be compared row for row. Issues load in two passes because `parent_id` and `epic_id` point back into the same table. `--reset` truncates first, `--out` chooses the file, `--execute` applies it directly when `pg` is installed (it is deliberately not a dependency — the runtime does not talk to Postgres in phase one). The audit log's yearly `AuditLog_YYYY` sheets all land in `audit_log` | run against `data/ttms.xlsx`: 799 rows over 15 tables, generated file read and checked; **not yet applied to a live database** ([pending §4.3](pending.md)) |

The workbook table in the README was transcribed from `packages/core/src/workbook/schema.ts` rather
than from the PDF, so it includes the two columns migrations added beyond the brief — `Issues.alias_keys`
and `SavedFilters.starred_by` — and it names the schema file as the authority if the two ever diverge.

Its "Overflow chunking" line overstated things when it was written — the codec had the primitives and
nothing called them. That is no longer a documentation problem, because the chunking was built the
same day; see below.

---

## What is deliberately not built

- **Microsoft Graph driver** — the seam and the `STORAGE_DRIVER`/`GRAPH_*` config exist; the driver
  throws and tells you to use `local_xlsx`. The brief calls the server-local route the faster, simpler
  one. [pending §3.11](pending.md)
- **Postgres adapter bodies** — interface-complete stub by design for milestone 1; becomes real work
  at milestone 9. [pending §3.1](pending.md)
- **Email delivery** — a stubbed adapter behind an interface is what §9 asks for in v1. The admin UI
  says so on screen: invite links are shared directly.
- **The rest of milestones 9 and 10** — the Postgres adapter bodies, the conformance and contract
  suites, component and end-to-end tests, the accessibility pass, the OpenAPI freeze and the Java
  skeleton. See [pending.md](pending.md).
