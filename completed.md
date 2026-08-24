# TTMS — Completed work

What is built and where it lives, so nobody rebuilds it. Companion document:
[pending.md](pending.md). Section numbers (§) refer to `Jira-like Project Management App.pdf`.

**Audit date:** 2026-08-14 · **last updated:** 2026-08-17
**Verification level used below:**

- **tested** — a Vitest test asserts it.
- **read** — verified by reading the implementation; not covered by a test.
- **built, unproven** — the code exists and looks complete, but neither a test nor a manual run
  confirmed it.

Roughly 22,000 lines of TypeScript across `packages/shared`, `packages/core` and `apps/web`.
Milestones 1–8 are complete. Milestone 9 is most of the way there — the two client behaviours that
used to overstate themselves are real, the pure modules are under test, and as of 2026-08-17 the
Postgres adapter is real and held to the same suite as the workbook one — and milestone 10 has its
contract, its importer and its adapter, but no Java.

As of 2026-08-17 the toolchain runs: `npm run typecheck` and `npm run lint` are clean,
`npm run test` is 376 tests over 26 files in about seventy seconds, and `npm run test:e2e` is 51
end-to-end specs in about three minutes — so "built, unproven" now means what it says rather than
"nothing could be executed", and there is a good deal less of it than there was: the second half of
2026-08-17 moved the §3.10 edge cases, the query evaluator and the epic burndown from **read** to
**tested**.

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
| SQL adapter, all sixteen, against the Postgres DDL | `repos/sql/repositories.ts` (900 lines), `repos/sql/tables.ts`, `repos/sql/pg-client.ts`, `repos/sql/schema.sql` | tested — the conformance suite below runs the same assertions over it and the Excel adapter |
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
  `?from=board&project=…&sprint=…`, `?from=backlog&project=…`, `?from=search&q=…`) and the detail
  screen re-derives the list from the same query key the originating screen used, so stepping through
  costs no extra fetch and the position survives a refresh or a paste. The control shows "4 of 37"
  and disables at both ends. Wired into the list view, the board (including the keyboard `Enter`),
  global search, and — added 2026-08-16 — the backlog, where the order is every sprint section in
  turn and then the backlog, which is how the screen stacks them. **tested** —
  `lib/client/result-set.test.ts` (9) round-trips every kind through a URL, which is the only way the
  two ends can disagree, and `e2e/issue.spec.ts` steps through the backlog in a browser.
  (added 2026-08-15)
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

## Reports (§8.10) — complete, added 2026-08-15; the epic burndown 2026-08-17

`app/(app)/projects/[key]/reports/page.tsx`, `components/reports/Charts.tsx`, and the chart block in
`app/globals.css`. The server half was already there: `services/report.service.ts` computes the
series and `api/v1/reports/[projectId]/route.ts` serves all four in one response. **read**, except
the epic burndown, which is **tested** — `packages/core/src/__tests__/epic-burndown.test.ts` (8) and
the chart half of `components/reports/Charts.test.tsx`.

- **Sprint burndown** — points remaining per day against the ideal line, for the active sprint by
  default. The sprint lives in the URL (`?sprint=<id>`) like every other filter, so a report can be
  pasted and land on the same sprint.
- **Epic burndown**, added 2026-08-17 — the last §8.10 chart. Two lines, scope and remaining, per
  day for one epic, picked with `?epic=<id>`. Four things about it are decisions rather than
  arithmetic:
  - **No ideal line**, unlike the sprint burndown, because an epic has no agreed end date to draw
    one to. What it has instead is scope that moves, so the second line is the scope itself: when it
    climbs as fast as the remaining line falls, the epic is being added to as fast as it is being
    finished. That is the one thing an epic burndown can say that no other screen here says.
  - **An issue counts from the day it *joined* the epic**, read from the audit log's `epic_id`
    rows, not from the day it was created. Attributing a late arrival to its creation date would
    redraw history as though the epic had always been that big, hiding the scope creep the chart
    exists to show. `created_at` is the fallback for an issue that has been under the epic since it
    was made.
  - **An unestimated epic burns down by issue count**, decided once on the server and sent as
    `unit`. A points chart over children nobody has estimated is a flat line at zero, and the client
    should not have to guess whether a total of zero means "done" or "unknown". The axis, the
    legend and the data table all take their noun from it.
  - **The picker opens on the first unfinished epic**, not the first epic, because a burnt-down one
    is a flat line that says nothing about work in flight.
- **Velocity** — committed against completed points over the last ten closed sprints, with the mean
  completed drawn across it.
- **Cumulative flow** — issue count per status per day, stacked. Thirty days by default, as §8.10
  specifies, and 7, 14, 60 or 90 from the control added 2026-08-16. The window is a URL parameter
  (`?days=`) and the server echoes back the one it actually used, so a chart is never labelled with
  a window it was not drawn over. Anything outside the five falls back to thirty rather than making
  the server replay a year of audit log day by day. **tested** — `e2e/screens.spec.ts` changes the
  window, checks the URL, and reloads to prove the parameter is the state.
- **No charting dependency**, as §8.10 requires: the components turn the server's numbers into SVG
  paths by hand. `apps/web/package.json` is unchanged.
- **Nothing is carried by colour alone** (§12): burndown is a solid accent line with square markers
  against a dashed grey ideal; the epic burndown puts triangle markers on a long-short dashed scope
  line against the same square-marked remaining line, and names the shape in the legend; velocity is
  an outlined bar beside a filled one with both values printed; the cumulative-flow bands are six
  hatch geometries, labelled in the legend. Every stroke and fill resolves to a token through a CSS
  class, so the dark theme is still a token swap and there is no hex in the component.
- **Every chart also emits its numbers** as a visually-hidden table, so the drawing is never the only
  way to read it. The SVG itself is `aria-hidden`.
- **All four states** (§9): skeleton while loading, a denied state on 403, a retryable error state,
  and a distinct empty state per chart — "no sprint to burn down" links to the backlog, velocity
  explains that it needs a closed sprint.
- **Agile-gated at both ends**: the sidebar hides the entry when agile is off, and a pasted URL for a
  non-agile project explains why there is nothing to show and links to project settings rather than
  404-ing or showing an empty frame.
- **Printable**, added 2026-08-16: a Print button, and a print block in `app/globals.css` that drops
  the sidebar, top bar and every control, prints on white whichever theme is on screen, keeps each
  panel whole across a page break, and *unhides* the visually-hidden data tables — on paper they are
  both the accessible copy and the only way to read an exact figure off a chart. A print header names
  the project, the window and the time, because a printout that does not say what it is of is not
  evidence of anything.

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
switcher that does not re-authenticate. It is in the frozen document, below.

`PATCH /admin/tenant` is the second, added 2026-08-16: the Organisation screen's Save button and
`admin.service.updateTenant` had both existed since milestone 7 with nothing between them, so the
button answered 404. Found by the client-call half of the drift guard, below.

---

## The frozen contract (§2, §11, §14.10) — added 2026-08-16

`contracts/openapi.yaml`, generated by `npm run contracts:emit` from
`packages/shared/src/contract.ts`. **tested** — `packages/shared/src/__tests__/contract.test.ts` (11),
`apps/web/test/api-surface.test.ts` (6), `e2e/contract.spec.ts` (9).

One route table, `ROUTES`, describes all 61 operations — method, path, auth, query, request body,
response, and which error statuses each may answer. Three things read it, which is the whole point:
the emitter writes the OpenAPI 3.1 document, the surface test checks it against the handlers on disk,
and the end-to-end contract suite checks it against a *running server*.

**The document is generator-grade, not decorative.**

- Every schema is a named entry under `components/schemas` — `Issue`, `IssueView`, `QueryNode`, the
  enumerations, the atoms — so a generator emits an `Issue` DTO rather than forty anonymous copies.
- The query language survived. Inlined, `QueryNode` — which contains `QueryNode` — was silently
  flattened to `{}`, so the document claimed a saved filter's `where` could be any shape at all. It
  is now a named recursive schema, and a test fails if it stops being one.
- No `$ref` points *into* another schema. Those pointers are legal JSON Schema and unreadable to most
  code generators, so the emitter resolves them.
- The YAML is written by hand rather than with a serializer — `@ttms/shared` ships to the browser —
  so a test parses the checked-in file with `js-yaml` and asserts it round-trips to the same
  document. Quoting, block scalars and em dashes included.

**The drift guard runs in three directions** (`apps/web/test/api-surface.test.ts`, no server needed):
every handler under `app/api/v1/` is documented; every documented operation has a handler; and every
`apiGet`/`apiPost`/`apiPatch`/`apiPut`/`apiDelete` call in the web app hits a documented route with
the documented method. The third direction is the one that found `PATCH /admin/tenant`.

**The contract suite** (`e2e/contract.spec.ts`) drives an HTTP base URL and validates each answer
against the same zod schemas the document is generated from:

    CONTRACT_BASE_URL=http://localhost:8080 npx playwright test contract

59 of the 61 operations are exercised against the running Next.js server; the last test fails if any
operation is neither exercised nor listed in `SKIPPED` with a reason, so partial coverage cannot
read as assurance. The two skipped are `refreshSession` (its cookie is `Secure`, so a plain-http API
client is never sent one — `auth.spec.ts` drives it in a browser) and `switchTenant` (it replaces the
session mid-run; `auth.spec.ts` covers it). Everything it writes happens inside a project it creates
and deletes again, so it can run repeatedly against one workbook, beside specs that name OPS-4.

**What it found on its first run** — all fixed, and all of them things reading the code had missed:

| Defect | Fix |
|---|---|
| `POST /issues/{key}/watch`, `/clone` and `/move` answered with raw rows while the client typed them as `IssueView` — a caller writing one into its cache would lose the type and status names the card is drawn from | The three routes now answer with the view, like every other issue write |
| `GET /admin/export` was documented as "the audit log as CSV". It is a whole-organisation JSON export, and it is not enveloped — a backup wrapped in `{ data }` is a backup of the wrapper | Renamed `exportTenant`, given a schema, and marked `enveloped: false`, which the emitter and the suite both honour. The real CSV export is `GET /admin/audit?format=csv`, now documented |
| `DELETE /projects/{id}/members` was documented as taking `userId`; it takes `membershipId` | Contract corrected — the client and the server already agreed |
| `DELETE /admin/users/{id}` was documented as a deactivation. It is a force sign-out; deactivation is a status change through PATCH | Renamed `signOutUser`, summary says which is which |
| Seven responses were documented as shapes they are not: `listLinks`, `listMembers`, `addMember` (201, not 200), `listUsers`, `inviteUser`, `completeSprint` (`{ sprint, movedIssueCount }`), `markNotificationsRead` (`{ marked }`), `logout` (`{ ok }`), `acceptInvite` (it signs you in) | All corrected against what the server actually answers, each now checked by the suite |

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

### The Postgres adapter and the conformance suite (§3.1, §3.2, §15) — added 2026-08-17

`packages/core/src/repos/sql/repositories.ts` (900 lines), `repos/sql/tables.ts`,
`repos/sql/pg-client.ts`, `repos/cursor.ts`. **tested** —
`packages/core/src/__tests__/conformance.test.ts` (35 assertions × every lane).

All sixteen repositories are real, and the adapter that used to throw
`SqlAdapterNotWiredError` from every method now only throws it when no client was supplied at all.

**The suite came first, which is what makes the parity claim worth anything.** The 35 assertions
were written against the workbook adapter — the one already known to be right — and only then
pointed at the Postgres one. Every difference the first sql run showed was therefore a difference,
not a moved goalpost. Its lanes:

| Lane | What it is | When |
|---|---|---|
| `memory` | `ExcelRepositories` over `MemoryDriver` | always |
| `sql` | `SqlRepositories` over pg-mem, or over `CONFORMANCE_DATABASE_URL` when it is set | always |
| `excel` | `ExcelRepositories` over a real `.xlsx` file | `CONFORMANCE_XLSX=1` |

The `.xlsx` lane is opt-in because every write on it waits for the debounced flush — two seconds per
test against a tenth of that elsewhere, and the pre-commit hook runs this suite. It is the same
repository code as the memory lane with a file underneath, and what the *file* does to a value is
already `overflow.test.ts` and `codec.test.ts`. A test fails if the lane list changes without the
change being made deliberately, so a lane cannot go quiet.

**Four things about the adapter are deliberate, and all four are conformance findings:**

- **It talks to a `SqlClient`, not to `pg`.** The package still imports no database driver;
  `pg-client.ts` loads `pg` through a dynamic import and `pg` is an *optional* dependency, so phase
  one carries nothing it does not use and a missing driver produces a sentence rather than a stack.
- **Uniqueness is checked with a SELECT rather than left to the constraint.** The workbook has no
  constraints, so the Excel adapter checks by reading; doing the same here means a duplicate email
  raises the same `IntegrityError` with the same message on both, instead of one raising that and
  the other a driver error. The `UNIQUE` constraints in `schema.sql` remain as the backstop, and
  anything that does reach them is translated rather than escaping as a `pg` error.
- **Reads inside a unit of work run on that unit's connection.** The Excel adapter reads the live
  cache, so a job sees its own earlier writes; reads take no `tx` argument, so the open connection
  is carried in an `AsyncLocalStorage` rather than threaded through sixty signatures. Without it,
  `users.create`'s duplicate check could not see a user inserted moments earlier in the same job.
- **Four types need converting, and they are all in one file.** `tables.ts` is the SQL twin of
  `workbook/schema.ts`: `timestamptz` and `date` arrive as JS `Date`s, `numeric` arrives as a
  *string* because it is arbitrary precision, and `jsonb` arrives parsed. The `date` case is the one
  worth naming — reading `due_date` through local time moves 2026-03-01 to 2026-02-28 anywhere west
  of UTC, so it is read from the UTC parts and a conformance assertion pins it.

Cursors moved to `repos/cursor.ts` and are now shared, so a page token handed out by the workbook
still resolves after the migration rather than stranding a client across the cut-over.

`REPO_ADAPTER=sql` plus `DATABASE_URL` is all the runtime needs; the connection is opened during
boot, so a bad URL fails at start rather than on the first request, and `shutdown()` closes the pool.

**What this does not prove, stated plainly:** pg-mem executes the statements against the real DDL,
which covers the SQL, the clauses and the row decoding — but its driver does not implement
`ROLLBACK` (the suite's rollback is a snapshot restore) and it cannot show isolation or locking.
The `nextIssueNumber` row-lock argument for "50 concurrent callers, 50 distinct numbers" is
therefore tested but not *proved* on the sql lane. `CONFORMANCE_DATABASE_URL` runs the identical
assertions against a real server and has not been run in this build — see
[pending §3.1](pending.md).

---

### The duplicate issue screen, properly fixed (§1.8) — 2026-08-17

`app/(app)/browse/[key]/page.tsx`, `components/issue/BrowseIssueScreen.tsx`,
`lib/client/browse-route.ts`. **tested** — `lib/client/browse-route.test.ts` (8) and
`e2e/issue.spec.ts`'s "stepping to another issue leaves exactly one issue screen mounted".

The issue screen mounted twice, and since 2026-08-15 it had been *mitigated* — a keyboard guard so
that only the topmost copy acted on a keystroke — rather than fixed. It is fixed now, and the
diagnosis it was mitigated under was wrong, which is why the mitigation was all it was.

**What actually happened.** `/browse/[key]` is served twice over: as a page in the `children` slot
and, intercepted, in the `@modal` slot. Opening an issue from a list is fine — `children` stays on
the list. The failure needed one more step: **reload**, which lands on the canonical route so
`children` is now an issue screen too, and then press Next. The interception claims the modal slot
and does not re-render `children`, so the previous issue stayed mounted underneath the new one: two
fetches, two sets of document keyboard bindings, and a screen showing OPS-5 behind a dialog showing
OPS-6. The end-to-end suite had been papering over it with `.first()`.

**Why the first fix did not work.** The obvious guard is for the page to compare the segment it was
matched for against the live pathname. But `useParams()` in Next 14 reads a context the router keeps
for the *current URL*, not for the slot — so both copies report the newest key, they agree, and the
guard never fires. Confirmed in a browser rather than reasoned about: the count stayed at two.

**The fix.** The page is a server component that passes the key down as a **prop**; the client half
compares that prop with `usePathname()`. A prop is fixed when that slot was last rendered, so the
leftover copy still knows which issue it was for and renders nothing. Synchronous, no cross-slot
bookkeeping, no flash of two screens, and it covers every route into the bug at once — Next/Previous,
a subtask link, an epic link — rather than only the one the suite happened to walk.

The keyboard guard stays, with an honest comment: a dialog over the screen owns the keyboard, which
is true of the create modal and the assignee picker whatever the routing does.

### Edge cases that were handled but unproven (§10, §3.10) — 2026-08-17

Four suites, 72 tests, over behaviours that existed in the code and in the documentation and nowhere
in the test run. The first three are §3.10's bad-day paths — exactly the kind that rot unnoticed —
and the fourth is the query evaluator, which closes §3.3.

| File | What it holds in place |
|---|---|
| `apps/web/lib/client/api.test.ts` (16) | The transparent token refresh retries **once** and not forever, a second 401 is reported rather than refreshed again, a failed refresh does not hide a dead session, and login never triggers the refresh dance. Then the offline queue end to end: a write with no connection is queued and says so, a session call never is, the queue survives the tab closing because it is in localStorage, a replay is strictly in order, one the server refuses is dropped and named, and a connection lost mid-drain leaves the remainder for next time |
| `packages/core/src/__tests__/stale-tab.test.ts` (8) | A tab open across a project-key rename: the old key still resolves, the save lands, two renames deep still resolves, and an alias never reaches across tenants. Then two tabs on one issue — the second save is refused with the current row and the changed fields attached, and the first tab's work is intact — and 410 rather than 404 for a caller demonstrably holding a row that has since been deleted |
| `packages/core/src/__tests__/storage-resilience.test.ts` (7) | A corrupt or truncated workbook restores the newest good backup; with no readable backup it refuses to start and says what the underlying fault was; a driver with no backup facility surfaces the original error rather than one about a restore it never attempted; a corrupt backup is not retried forever. Then a workbook locked by desktop Excel: read-only with a true reason while the lock lasts, the change readable from the cache meanwhile, and the write landing and the banner clearing when the lock goes |
| `packages/shared/src/__tests__/evaluate.test.ts` (41) | The query evaluator, which was the one pure module with a tested parser and an untested matcher. Every comparator, id-or-name matching on all nine denormalised fields, emptiness on single- and multi-valued fields, `currentUser()`/`now()`/`startOfDay()` against a frozen context, AND binding tighter than OR *when evaluating* as well as when parsing, and `applyQuery`'s ordering — priority by severity rather than alphabetically, empty values first ascending, a key tie-break so the same query twice gives the same rows |

The queries in the evaluator suite are written as text and parsed, so a change to the parser that
quietly alters what a query means fails there rather than passing both files.

**What §3.10 still does not cover**, stated rather than implied: refresh failure preserving unsaved
form state and restoring it after re-login (it needs a rendered form and a re-login, so it belongs in
the browser suite); the scale cases — a 500-card column, a 20,000-row list, a 60-status project, an
audit log past 100,000 rows; and right-to-left text in cards and table cells, where the 200-character
single word half is covered by `BoardCard.test.tsx` and the RTL half is not.

---

### End-to-end tests (§2 Testing, §14.9) — added 2026-08-15, 51 specs as of 2026-08-17

51 specs under `e2e/`, driven by `playwright.config.ts`. **read**

- **Its own workbook.** `e2e/global-setup.ts` re-seeds `data/e2e.xlsx` before the server starts, and
  the server runs on port 3100 against that file — so the suite creates, transitions and deletes
  freely without touching the workbook anyone is developing against. The seeder is deterministic, so
  a spec can name OPS-4 and mean it.
- **A production build**, not the dev server, started by Playwright's `webServer` (`npm run build`
  first). One worker: the whole architecture is one process owning one file, and the specs share
  seeded data. The parallelism that matters is *inside* `api-concurrency.spec.ts`.
- **Signed in once** by `auth.setup.ts`, whose saved session every other project reuses.

| Spec | Covers |
|---|---|
| `auth.spec.ts` (4) | Sign-in, a wrong password refused without saying which half was wrong, the tenant chooser for an email in two organisations, and switching organisation without re-entering a password |
| `board.spec.ts` (7) | Columns, quick filters, text filtering, opening a card, the keyboard path, the agile gate, the archived banner. Nothing here hard-codes a status name — OPS runs Backlog → Ready → …, and a test that assumed "Open / In Progress / Done" would be asserting the seeder rather than the board |
| `issue.spec.ts` (8) | Create (and the client-side refusal of an empty summary), inline edit, comment, transition, previous/next through the originating list surviving a refresh, delete — and, added 2026-08-17, that stepping to another issue leaves **exactly one** issue screen mounted and fetches it once, which is the §1.8 regression check |
| `screens.spec.ts` (11) | A happy path each for backlog, list, reports, the non-agile reports explanation, settings and the workflow editor, admin users and roles, the audit log, global search, the command palette and the shortcut sheet — plus, added 2026-08-17, the epic picker writing to the URL and surviving a reload |
| `permissions.spec.ts` (5) | A viewer: **every** disabled control on the issue screen is checked for an explanation naming the permission, the API refuses a delete asked for from the console, and the admin entry is hidden |
| `api-concurrency.spec.ts` (5) | §5.4 through the whole stack — fifty simultaneous creates give fifty distinct sequential keys and fifty rows — plus 409 on a stale `updated_at`, 410 on a write against a deleted row, and that no header or query parameter can widen what a tenant sees |

**It earned its keep on the first run**, finding three defects that every other layer had missed:
the org-wide permission bug ([pending §1.9](pending.md)), the 410 contract that could not reach the
client ([§1.10](pending.md)), and the issue screen mounting twice ([§1.8](pending.md)). All three
are fixed — the third on 2026-08-17, and it also showed how a suite can *hide* a defect it found:
the `.first()` calls added to keep the specs green were the bug, written down and passing.

Two things the specs had to be written *around*, both worth knowing before adding more: an
`APIRequestContext` will not send `Secure` cookies over plain http, so API specs authenticate with a
bearer token; and a keystroke sent before React hydrates lands on a page with no listener attached,
so keyboard specs wait for an interactive element first.

### Component tests (§2 Testing) — added 2026-08-15

58 tests over five files, in a jsdom environment the component files opt into with a
`// @vitest-environment jsdom` pragma. The runner stays on Node by default, so the workbook suite
does not pay for a DOM it never touches. `apps/web/test/harness.tsx` supplies a per-render query
client with retries off, registers Testing Library's cleanup (Vitest globals are off, so it does not
register itself), and `apps/web/test/fixtures.ts` builds a complete `IssueView` so each test states
only the fields it is about. **read**

| File | What it holds in place |
|---|---|
| `components/primitives.test.tsx` (16) | The §15 clause that every mutating control is disabled *with an explanation*: a denied `GuardedButton` is disabled, carries the reason as its title and `aria-disabled`, and does not fire. Plus the §12 clause that priority and type are never colour alone, the four screen states, and that a bad date renders an em dash rather than "Invalid Date" |
| `components/board/BoardCard.test.tsx` (9) | Key, summary, markers, points hidden when agile is off, a 200-character single word wrapping instead of widening the column, one screen-reader label per card, and that a *single* click does not open an issue — that is how a card is selected and dragged |
| `components/issue/ConflictBanner.test.tsx` (8) | The 409 contract: both versions shown side by side, only the fields that actually differ listed (the server may name more than it changed), keep-mine handing back exactly those fields, and take-theirs writing nothing |
| `components/issue/CreateIssueModal.test.tsx` (9) | A missing or whitespace-only summary refused on the client with focus moved to the field, labels split on commas, "create another" keeping the project while clearing the summary, a server refusal surfaced rather than closed over, and the localStorage draft surviving an accidental dismissal |
| `components/reports/Charts.test.tsx` (16) | That each chart publishes its numbers as a table while the SVG itself is `aria-hidden`, that series are told apart by dash, hatch and printed value rather than hue, and — asserted directly — that no element carries a literal `fill` or `stroke`, so colour still comes only from the token file |

`ConflictBanner` was lifted out of `IssueDetail.tsx` into its own file to make it testable; that is
the only production change the component tests required.

### Unit tests for the pure modules (§2 Testing) — added 2026-08-15

106 new tests over six files, all listed against the module they cover above:
`permissions.test.ts` (12), `workflow.test.ts` (13), `query.test.ts` (32), `rank.test.ts` (10) in
`packages/shared/src/__tests__/`, and `codec.test.ts` (21), `migrations.test.ts` (6),
`overflow.test.ts` (12) in `packages/core/src/__tests__/`. With the two suites that already existed
the total is 114 over 9 files.

---

## The end-to-end suite, green — 2026-08-20

All 78 specs pass. Verified a file at a time (`auth`+`board`+`permissions` 17, `issue` 10, `screens`
13, `contract`+`api-concurrency` 14, `session-loss` 5, `accessibility` 24), which covers every spec
exactly once. The chunk-by-chunk numbers and the reason a single-process pass is not achievable on
this machine are in [pending.md](pending.md) §0.

**Both defects it surfaced were in the suite, not the product**, and both were the same kind of
mistake — a locator that matched more than the one thing it meant.

The keyboard-drag test in `accessibility.spec.ts` asserted on `getByText(key, { exact: true })` after
the drop, and dnd-kit renders a floating copy of the lifted card, so the key is legitimately on screen
twice mid-drag. It now waits for `.card-overlay` to clear and asserts exactly one `.card-key` with
that text — the card landed, and the board neither lost nor duplicated it.

And three tests in `issue.spec.ts` clicked
`getByRole('button', { name: 'Create', exact: true })` while on a board — and the board renders an
inline "Create" at the foot of every column, so that locator matches six buttons on the five-column
OPS board. They had been passing on a race, landing the click before the columns rendered. All three
now use a `chromeCreate(page)` helper scoped to `.topbar`, which is what they meant.

**Two switches added for running it on a constrained machine**, both properly wired rather than
documented as a suggestion:

- `E2E_WORKBOOK` moves the suite's workbook off `data/` — `e2e/workbook.ts` resolves it and both
  `playwright.config.ts` and `e2e/global-setup.ts` read from there, so the suite and the server it
  starts cannot disagree about which file they are using. A whole-file flush per mutation into a
  synced directory is a real hazard for this product.
- `E2E_SKIP_SEED=1` reuses an existing seed, which is what makes a chunked run practical. Documented
  as chunked-runs-only and never-in-CI, because the specs assert on `OPS-4` by name.

---

## The accessibility pass, and the component tests — 2026-08-19 (second half)

Suite: **579 tests over 38 files**, 78 end-to-end specs, 6 mock specs. `typecheck` and `lint` clean.

### §3.9 — the automated accessibility pass, and the six defects it found

Two suites, because neither could do the other's half. `e2e/accessibility.spec.ts` runs axe (WCAG
2.1 A + AA, no rule excluded) over all fourteen screens, three again in the dark theme, and the four
overlays axe cannot see until they are open — then the parts axe cannot check at all: a card moved
between columns from the keyboard alone, the skip link, and a focus ring at twelve consecutive tab
stops. `apps/web/app/tokens.test.ts` computes WCAG contrast ratios from the token file for **both**
themes, which a browser cannot do for the theme nobody is looking at.

Six real defects, all fixed:

1. **`--line-strong` at 2.3:1 light and 2.2:1 dark.** That token draws every button, input and
   select border, and WCAG 1.4.11 holds it to 3:1 because it is what identifies the control.
2. **`--ink-tertiary` at 4.1:1 on the page ground.** 11px metadata, so no large-text exemption — and
   the ground is where metadata is mostly read. The token cleared 4.5:1 on white only.
3. **`--ink-tertiary` at 4.1:1 on `--accent-faint`, dark theme only** — the active sidebar item.
   This is the pair that argues for computing ratios rather than eyeballing screenshots.
4. **`aria-sort` on a `<button>`** in the list header — invalid ARIA; the state now lives in the
   accessible name, where a screen reader announces it on focus anyway.
5. **A focusable `role="separator"` with no `aria-valuenow`** — the column resizer could be reached
   and moved with the arrow keys, and announced nothing about what it had done.
6. **`aria-selected` on rows outside a listbox, and a backlog row that was a `role="button"`
   wrapping a link.** The last one is the one worth remembering: the row *looked* keyboard-operable
   and was not — a div with `role="button"` gets no synthesised click, so Enter did nothing. The drag
   handle is now the focusable control, the key is the link it always was, and selection is
   announced as text.

### §3.4 — complete: all four remaining targets, 78 tests

- **`BoardView.test.tsx`** (17) — cards resolved to columns by status id, counts, the WIP limit *and*
  the feature flag that gates it (a project with agile on but limits off must not be told off for a
  full column), quick filters, swimlanes and their persistence, and the keyboard path end to end:
  arrows, Enter, `i`, `1` driving the shared workflow engine, `9` refusing with an explanation, and a
  viewer's keypress answered with the missing permission rather than silence.
- **`IssueListView.test.tsx`** (15) — the chips ⇄ query round trip through the UI in both directions,
  "advanced query" for a shape the chips cannot show, the URL carrying the whole view, a broken query
  reported with its position and never sent to the server, sorting through the query, the resizer as
  an announced splitter, and bulk actions including a partial refusal.
- **`WorkflowEditor.test.tsx`** (14) — the from×to matrix: the wildcard row stored as `*`, no cell on
  the diagonal, a cleared cell dropping its transition, a new status wired into the matrix before it
  has an id, `order_index` renumbered by a move, and every control disabled with its reason for a
  role without `workflow.edit`.

- **`CommandPalette.test.tsx`** (12) — four kinds of result in one list, an issue key typed in full
  ranking above the actions, subsequence matching (`gta` → "Go to all issues"), the arrows moving
  `aria-activedescendant` with them, Enter running the active row, and the create action handing over
  to the modal rather than navigating to it.
- **`TopBar.test.tsx`** (12) — search asking for nothing until something is typed, recent issues when
  the box is empty, issues + projects + people in one answer, Enter opening the first match *and*
  handing the search over as the result set so the detail screen's previous/next has somewhere to go,
  the `/` shortcut arriving as an event rather than as a reach into the component, the bell's unread
  count in its accessible name, and the offline badge — whose wording is asserted against what the
  queue actually does, because that pair drifting apart is what §1.6 was.
- **`StorageBanner.test.tsx`** (8) — read-only with its reason and queue depth, the external-reload
  warning and its expiry, the lock winning when both are true, and **nothing at all** when nothing is
  wrong: a reassuring bar is noise.

Three things learned that the next component test should start from. Toasts belong to the app shell,
so assert on `useTransientStore` rather than on the DOM. jsdom reports every element as zero-height,
so a real virtualizer renders an empty window — the list's test stubs `@tanstack/react-virtual`, and
what that removes is the measurement jsdom could not have exercised. And a `<textarea>` carries its
value as a DOM text node, so `getByText` finds a draft sitting in an editor — scope the locator to
the thread, or the "nothing was posted" assertion finds the thing that was not posted.

### §3.10's last clause — unsaved text across a lost session

A missing feature, not a missing test. The prompt and the return already worked: a 401 the client
cannot refresh sends the shell to `/login?next=…` and comes back afterwards. But everything typed into
an inline editor lived in `useState`, so the trip through the login screen took it — along with
anything a crash, an accidental reload or a closed laptop took.

`apps/web/lib/client/drafts.ts` keeps unsaved text in localStorage under one rule that makes it safe
to leave on: **a draft is forgotten the moment the server agrees with it.** A landed save clears its
own draft, typing back to the saved value clears it, and only genuinely unsaved text survives. Wired
into the three places text is actually typed on the issue screen — the summary editor, the description
editor and the comment box — each keyed by issue and field, so two tabs on two issues never share one
half-written comment. Drafts expire after a week.

A restored draft **says so** and offers to discard. That notice is not decoration: silently showing
text the server does not have would be worse than losing it, because the next blur would save
something the person did not just write.

19 unit tests (`drafts.test.ts`), including the round trip a lost session actually makes, and 5
browser specs (`e2e/session-loss.spec.ts`) that fill a comment, delete **both** cookies so the refresh
has nothing to rotate, follow the redirect, sign in again, and find the text still there.

### §3.3 — the audit log's field-level before and after, 15 tests

`packages/core/src/__tests__/audit-trail.test.ts`. `diffFields` first: a field absent from a patch is
not a clearing, a reordered label list is not a change. Then the trail an issue accumulates — a
creation row, one row per changed field carrying both values, **nothing** for an update that changes
nothing, a transition recorded as status *names* because the activity feed reads it straight onto the
screen, a trail that survives the issue's deletion so the audit screen can still explain it, and rows
scoped to their tenant. Plus the trails of a project rename, a comment (filed against the issue,
which is what lets the feed interleave comments and field changes from one query) and a sprint start.

---

## Milestone 10 finished, and §10's scale clauses — 2026-08-19

Suite at that point: **408 tests over 29 files**, plus 51 end-to-end specs and 6 mock
specs. `typecheck` and `lint` clean.

### §4.2 — the phase-two Spring Boot skeleton

`services/api-java`, 171 files, **none written by hand**. `npm run emit:java`
(`packages/core/src/scripts/emit-java.ts`) generates the tree from four sources, so there is no
fourth description of the surface to drift:

| Generated | From | Count |
|---|---|---|
| Controllers, one per tag | the route table `packages/shared/src/contract.ts` | 12 classes, 61 methods |
| DTOs | the same zod schemas the routes validate against | 100+ records and enums |
| JPA entities and repositories | `repos/sql/tables.ts` for the columns, the DDL for their types | 15 + 15 |
| Flyway `V1__initial_schema.sql` | `repos/sql/schema.sql`, verbatim | 1 |
| `Permission` enum | `permissions.ts` | 34 keys |
| `ApiEnvelope`, `ResponseMeta`, `ErrorCode`, the exception handler | the envelope and error codes | 6 |
| `SecurityConfig`, `TenantContext` | §3 and §6 | 2 |

Two decisions inside it worth keeping:

- **Entity field types come from the DDL, not from the adapter's column kinds.** `tables.ts`
  calls an id `text` because the adapter hands Postgres a string and lets it cast — true over
  the wire, wrong in an entity. With `ddl-auto: validate`, a `String` over a `uuid` column
  fails at boot, so the generator parses the DDL: `uuid` → `UUID`, `jsonb` → `String` with
  `@JdbcTypeCode(SqlTypes.JSON)`, `timestamptz` → `OffsetDateTime`, `date` → `LocalDate`.
- **The generator prunes rather than deletes the tree.** A recursive delete of a synced
  directory is intermittently refused on Windows, and a half-deleted tree is worse than a
  stale file; it writes, then removes only what it no longer produces, then removes the
  directories that emptied.

`java-skeleton.test.ts` — 11 tests: byte-for-byte against the checked-in tree, an operation
per route with the right Spring annotation and status, an entity and repository per table with
every column, every permission key and no extra one, the migration verbatim, every file's
directory matching its package declaration, and every method still throwing.

Three defects found and fixed while generating it, each of which would have been a wasted hour
for whoever first ran `mvn`: a schema listed among its own definitions emits a reference to
itself and no body (every entity DTO came out empty); `z.string().nullable()` emits `anyOf`
rather than a type array, so every timestamp and optional id came out as an opaque node; and
the infrastructure package was renamed to `io.ttms.http` without moving its directory, which
no amount of reading catches and the package-matches-directory test does.

### §4.4 — the front end against a Prism mock

`npm run test:mock` · `playwright.mock.config.ts` · `e2e/prism-mock.spec.ts` (6 specs).

Prism serves `contracts/openapi.yaml`, the front end is built with `API_BASE_URL` pointed at
it, and the specs assert that every API call went to the mock and none to the app's own
`/api/v1`. **No application code changed**, which is the entire claim §14.10 asks for. The
harness notes are in [pending.md](pending.md) §4.4 — Prism serves at the root, enforces the
document's bearer scheme, and the run uses a dev server so it cannot clobber the production
build the main e2e suite serves.

### §10 — the scale clauses, at the real numbers

`packages/core/src/__tests__/scale.test.ts`, 13 tests, ~44s:

- **500 cards in one column** — all 500 returned in one already-sorted total order, stable
  across reads, and a drag still writes exactly one row (asserted by comparing every rank
  before and after, which is what "a rank is a string so a drag is not a renumber" means).
- **20,000 rows in one list** — the whole set paged exactly once through the cursor with no
  row on two pages and a total that does not drift between them; the cursor stops at the end
  rather than looping; a filter narrows 20,000 to 5.
- **60 statuses in one project** — order preserved, 600 issues spread ten to a column with
  every card resolving its status by id, and a wildcard transition per status.
- **An audit log past the 100,000-row rotation threshold** — the base sheet stops growing and
  the new row lands in `AuditLog_2026`, reads span both sheets, paging crosses the boundary
  without repeating or dropping a row, entity and date filters still hold, and one tenant's
  rotated rows stay invisible to another.

### §10 — right-to-left text, which needed code and not only a test

The only handling present was a `[dir='rtl']` alignment rule. User-authored text now carries
`dir="auto"` — the card summary and label chips, the list's summary cell, the summary editor
and rendered markdown — so a right-to-left summary cannot drag the punctuation of the
always-left-to-right key beside it into itself. `Bidi.test.tsx`, 8 tests, two of which assert
the `globals.css` rules exist because jsdom does not load stylesheets and so cannot fail when
someone deletes them.

---

## Repository documentation and tooling — added 2026-08-15

| File | Covers | Level |
|---|---|---|
| `README.md` | The §15 definition-of-done document: what the product is, quick start, environment, scripts, the strict layering and the no-spreadsheet-concepts-above-the-repository rule, the full workbook layout (every sheet and column, plus the non-obvious parts — string ranks, counter-derived keys, headers matched by name, forced text cells and formula quoting, Overflow chunking, yearly audit rotation, boot migrations), the single-writer constraint and the deployment restriction it implies, the backup and restore procedure, the auth and permission model, the API envelope and 409/410 contract, testing state, seeded demo data, and the ordered migration to Java 21 + Spring Boot 3 on Postgres | written from the source, not the brief |
| `.env.example` | Every variable `loadConfig()` reads, with defaults and consequences, plus the fact that nothing is loaded automatically — copy to `apps/web/.env.local` for the web app, export in the shell for the CLI scripts | verified against `packages/core/src/config.ts` |
| `.husky/pre-commit` | §2 Tooling: lint → typecheck → test, cheapest first, no skip flag | **installed and firing** as of 2026-08-17 — the tree is a git repository now, so `npx husky` wrote `.husky/_` and pointed `core.hooksPath` at it. It was written on 2026-08-15 and inert until then |
| `apps/web/next.config.mjs` (`env`) | §14.10's "the front end changes exactly one variable": the brief names it `API_BASE_URL`, and a value the browser reads has to be inlined under a `NEXT_PUBLIC_` name. Both are accepted and `API_BASE_URL` wins, reconciled in the config rather than in the client. Being a build-time inline, it is baked by `npm run build` — changing it means rebuilding, not restarting, and `.env.example` says so | **tested** — `apps/web/test/api-base-url.test.ts` (5), including that the name the config writes is the one `api.ts` reads |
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
- **A live Postgres run** — the adapter is written and under the conformance suite, but the suite's
  sql lane runs against pg-mem in this build. One command against a real server closes it.
  [pending §3.1](pending.md)
- **Email delivery** — a stubbed adapter behind an interface is what §9 asks for in v1. The admin UI
  says so on screen: invite links are shared directly.
- **The rest of milestones 9 and 10** — the Java skeleton, the Prism mock run, the accessibility
  pass, and the §3.10 edge cases that are handled in the services but not covered by a test. See
  [pending.md](pending.md).
