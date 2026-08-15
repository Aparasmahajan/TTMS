# TTMS — Pending work

Source of truth: `Jira-like Project Management App.pdf` (the build brief). Section numbers below
(§) refer to it. Companion document: [completed.md](completed.md).

**Audit date:** 2026-08-14 · **last updated:** 2026-08-15
**Method:** static read of every file under `apps/`, `packages/`, and the root config. As of the
2026-08-15 session `node_modules/` is populated again, so `typecheck`, `lint` and `test` were all
run — see §0. Every claim below is anchored to a file path so it can be re-checked cheaply.

**Landed since the audit:** `README.md` (§5), `.env.example` (§0), `.husky/pre-commit` (§1.4), and
then on 2026-08-15: the Reports screen (§2.1, which also closes §1.1), issue previous/next (§2.2),
the `a` assignee picker (§2.3), tenant switching without re-login (§3.8, closing §1.5), the offline
mutation queue (§3.7, closing §1.6), the workbook → Postgres importer (§4.3, closing §1.2), Overflow
chunking (§5.5, closing §1.7) and the unit-test suites of §3.3. All of it is in
[completed.md](completed.md).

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

The baseline as of 2026-08-15, all three green:

```bash
npm run typecheck   # clean
npm run lint        # clean
npm run test        # 114 tests, 9 files
```

---

## 1. Broken references — fix first, all cheap

| # | Problem | Evidence |
|---|---------|----------|
| 1.1 | ~~Sidebar links every agile project to `/projects/<key>/reports`, and that route does not exist~~ | **Done** — the route exists: `apps/web/app/(app)/projects/[key]/reports/page.tsx` (§2.1) |
| 1.2 | ~~`npm run import:pg` points at a script that was never written~~ | **Done** — `packages/core/src/scripts/import-postgres.ts`, and the root `package.json` now proxies the script (§4.3) |
| 1.3 | `npm run test:e2e` runs `playwright test`, but Playwright is not a dependency, there is no `playwright.config.ts` and no `e2e/` directory | root `package.json:19`; no `@playwright/test` in any manifest |
| 1.4 | ~~`prepare: husky` is declared but there is no `.husky/` directory~~ — hook written (`.husky/pre-commit`: lint → typecheck → test). **Still outstanding:** this directory is not a git repository, so `husky` cannot install the hook. Run `git init`, then `npm install` to activate it (§2 Tooling) | `.husky/pre-commit`; no `.git/` |
| 1.5 | ~~Tenant switcher logs out and redirects to `/login?tenant=<id>`, but the login screen only reads `next`~~ | **Done** — `POST /auth/switch-tenant` issues a token for the target org from the existing session; the dead parameter is gone (§3.8) |
| 1.6 | ~~The offline banner and `apiRequest` both promise a queue that does not exist~~ | **Done** — the queue exists and replays on reconnect (§3.7) |
| 1.7 | ~~**New, found 2026-08-15.** The Overflow sheet is written by nothing, so a value past 32,000 characters is refused rather than chunked~~ | **Done, same day** — chunking is wired through `cache.ts` in both directions and proved against a real `.xlsx` file (§5.5, [completed.md](completed.md)) |

---

## 2. Milestone 8 remainder — screens

### 2.1 Reports UI (§8.10) — ~~the only entirely missing screen~~ **done 2026-08-15**

`apps/web/app/(app)/projects/[key]/reports/page.tsx` with `components/reports/Charts.tsx`. Details in
[completed.md](completed.md). What was *not* done and could still be argued for: a printable view, a
date-range control on the cumulative-flow window (it is fixed at 30 days, as §8.10 specifies), and an
epic burndown.

### 2.2 Issue detail previous/next through the originating result set (§8.5) — **done 2026-08-15**

`apps/web/lib/client/result-set.ts` plus the control in `IssueDetail.tsx`. Covers the list view, the
board and global search. **Not covered:** the backlog screen still opens issues without a result set,
so previous/next does not appear there. Add `{ kind: 'backlog', projectId }` to `ResultSetRef` and a
`browseHref` call in `backlog/page.tsx:531` when that matters.

### 2.3 `a` opens the assignee picker (§9) — **done 2026-08-15**

`components/issue/AssigneePicker.tsx`, bound on the board and the detail screen.

---

## 3. Milestone 9 — hardening

### 3.1 Postgres adapter, for real (§3, §14.9, §15)

`packages/core/src/repos/sql/repositories.ts` is signature-only: `pending()` builds every repository
so that each method throws `SqlAdapterNotWiredError`. That satisfies "interface-complete stub" for
milestone 1, but the definition of done requires the repository test suite to pass **identically**
against Excel and Postgres.

Needed: a `pg`-backed `SqlClient`, real statements for all sixteen repositories (only four sketches
exist in the `SQL` const at the bottom of the file), and `REPO_ADAPTER=sql` proven end to end against
`packages/core/src/repos/sql/schema.sql`. The importer from §4.3 now gives you a populated database
to point it at.

### 3.2 Shared repository conformance suite

There is no adapter-agnostic suite to point at both implementations. `packages/core/src/__tests__/helpers.ts`
builds a harness around one store. Factor the repository assertions into a parameterised suite run
over excel / memory / sql, which is what makes 3.1 provable rather than asserted.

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

Still uncovered at the unit level: `evaluate.ts` (the query evaluator — the parser is tested, the
matcher is not), `services/*.ts` beyond what the two integration suites touch, and the audit-log
writer's field-level before/after.

### 3.4 Component tests (§2)

`@testing-library/react`, `jest-dom`, `user-event` and `jsdom` are all in `apps/web/package.json`
devDependencies. Zero test files exist, and `vitest.config.ts` sets `environment: 'node'` while
including `apps/**/*.test.tsx` — so the first component test will fail on `document`. Add a jsdom
environment (project-scoped or per-file pragma) and cover at least the board card, the create modal,
the conflict banner and a denied-control tooltip. The new charts are worth adding to that list: they
are pure functions of a series and assert well.

### 3.5 Playwright suite (§2, §14.9)

One end-to-end happy path per screen, plus the §5.4 concurrency test at the HTTP layer. See 1.3 —
the dependency and config do not exist yet.

### 3.6 Contract test suite (§2)

"A contract test suite runs against whichever implementation is configured, so both must satisfy it."
Nothing like it exists. It is also the mechanism §14.10 needs to prove the Java mock — build it
before the OpenAPI freeze pays off.

### 3.7 Offline mutation queue (§10 Session and client) — **done 2026-08-15**

`apps/web/lib/client/offline-queue.ts`, the enqueue path in `api.ts` and the drain in
`useOfflineWatcher`. **Known limits, deliberate:** a queued write still rolls its optimistic update
back on screen (the change is held, not shown), and a replay that the server rejects is reported in a
toast and dropped rather than offered for merge. A queued-changes review panel would be the next step.

### 3.8 Tenant switch without re-authentication (§8.1) — **done 2026-08-15**

`auth.service.ts` `switchTenant`, `api/v1/auth/switch-tenant/route.ts`, `TopBar.tsx`.

### 3.9 Accessibility pass (§9, §15)

The groundwork is there — dnd-kit keyboard sensors with announcements on both board and backlog,
focus rings, `aria-live` toast region, `prefers-reduced-motion` in the token file, a skip link. What
has not happened is the pass itself: axe over each screen, WCAG AA contrast check on both themes,
tab-order review of the modals and popovers, and confirmation that every drag is completable from the
keyboard. The Reports screen joins the list: its charts are `aria-hidden` with a visually-hidden data
table beside each one, and that pairing needs checking with a real screen reader rather than by
inspection.

### 3.10 Edge cases to prove, not just to read (§10)

These appear handled in the services, but nothing tests them. Each needs a test that fails if the
behaviour regresses:

- 410 and a closing explanation when an issue is deleted while another user edits it.
- A stale tab writing after a project-key rename.
- Two tabs open on the same issue.
- Access token expiring mid-drag (transparent refresh, single retry — `api.ts:124`).
- Refresh failure preserving unsaved form state and restoring after re-login.
- Workbook locked by desktop Excel: read-only banner, queued writes, backoff (`store.ts` tracks
  `readOnlyReason`; `StorageBanner.tsx` surfaces it).
- Corrupt or truncated workbook: refuse to boot, restore newest good backup.
- Scale: a 500-card column, a 20,000-row list (cursor pagination + virtualization), a 60-status
  project (horizontal scroll, sticky first column), an audit log past 100,000 rows (yearly rotation
  is implemented in `workbook/schema.ts:281`).
- Very long single-word summaries and right-to-left text in cards and table cells.
- **New:** the offline queue itself — enqueue while offline, replay in order on reconnect, a 409 on
  replay reported and dropped, and a queue that survives a tab close (§3.7).

### 3.11 Microsoft Graph storage driver — deferred by design, still unbuilt

`packages/core/src/workbook/graph-driver.ts` throws "not implemented in this build. Set
STORAGE_DRIVER=local_xlsx". The driver seam and the env var exist as §2 requires, and the brief calls
the server-local route the faster, simpler one — so this is a legitimate deferral, not an oversight.
It becomes mandatory the moment the workbook is meant to live in SharePoint, and then it also owes
§10's Graph behaviour: 429 backoff with jitter and a request budget. `config.ts` already carries the
five `GRAPH_*` settings.

---

## 4. Milestone 10 — phase-two groundwork

No `contracts/` directory and no `services/api-java/` directory. §4.3 has landed.

### 4.1 Freeze and publish the OpenAPI 3.1 document (§2, §14.10)

`packages/shared/src/api.ts` (368 lines of zod) is the de facto contract and its header already names
OpenAPI as the intended source of truth. Emit `contracts/openapi.yaml` from it — or hand-write it and
make the zod schemas mirror it — and cover the full surface in §11. Note the surface grew by one on
2026-08-15: `POST /auth/switch-tenant`.

### 4.2 Java 21 + Spring Boot 3 skeleton (§14.10)

Controllers, DTOs, JPA entities, Flyway migrations mirroring `packages/core/src/repos/sql/schema.sql`,
Spring Security wired to the same permission keys as `packages/shared/src/permissions.ts`. Compiling
skeleton only — no business logic.

### 4.3 Workbook → Postgres importer (§14.10) — **done 2026-08-15**

`packages/core/src/scripts/import-postgres.ts`. Emits an ordered, transactional SQL file by default
and can apply it directly with `--execute` when `pg` is installed. **Untested against a live
database:** the generated file has been read and the row counts check out against the workbook, but
no Postgres instance was available in this session, so `psql -f` has not actually been run. Do that
before trusting it — most likely fixes are around timestamp formats and the `due_date` column.

### 4.4 Prove the front end runs unchanged against a Prism mock (§14.10)

Point the base URL at a Prism mock of the frozen spec and run the app. **Name mismatch to settle
first:** the brief says the front end changes exactly one env var, `API_BASE_URL`; the client reads
`NEXT_PUBLIC_API_BASE_URL` ([api.ts:20](apps/web/lib/client/api.ts#L20)). Pick one and document it.

---

## 5. Definition of done (§15)

| DoD clause | State |
|---|---|
| Repository suite passes identically on Excel and Postgres | ✗ — 3.1, 3.2 |
| Contract suite passes against Next.js and the mocked Java spec | ✗ — 3.6, 4.1 |
| No cross-tenant leak in any endpoint | ✓ tested (`tenant-isolation.test.ts`) |
| 50 parallel writes produce 50 correct rows | ✓ tested (`concurrency.test.ts`) |
| Every mutating control disabled with an explanation | ✓ built (`GuardedButton`, `permissionDeniedReason`) — not test-covered, 3.4 |
| Every screen has empty / loading / error / denied states | ✓ — the Reports screen was the last gap and now has all four |
| Fully operable from the keyboard | ✓ for the documented shortcuts (`a` bound 2026-08-15); the pass itself is still 3.9 |
| **README** documenting workbook layout, the single-writer constraint, the deployment restriction it implies, backup/restore, and the step-by-step migration to Java + Postgres | ✓ [README.md](README.md) |

The README covers all five required subjects, including the deployment restriction stated as a
blockquote: one long-lived Node process, no serverless, autoscaling disabled. Its "Migrating to Java 21
+ Spring Boot 3 on Postgres" section is the ordered version of §4 above, so keep the two in step when
either changes.

---

## 6. Suggested order

1. ~~§1 broken references~~ — five of seven done; 1.3 (Playwright) and 1.4 (`git init`) remain.
2. ~~§5 README~~ — **done**, see [README.md](README.md).
3. ~~§2.1 Reports UI~~ — **done**.
4. ~~§2.2, §2.3~~ — **done**.
5. §3.4 → §3.5 → §3.6 — the remaining test layers. §3.3 is done and needed no new tooling; §3.4 needs
   only a jsdom environment in `vitest.config.ts`.
6. ~~§3.7, §3.8~~ — **done**.
7. ~~§1.7~~ — **done**: chunking is built.
8. §3.1, §3.2 — the Postgres adapter, gated behind the conformance suite. §4.3 gives it data.
9. §4 — phase-two groundwork, once the contract is worth freezing.
10. §3.9, §3.10 — the hardening pass, last, over a stable surface.

One thing chunking adds to §4.3: the importer reads through the cache, so it already sees
reassembled values and needs no change — but `text` columns in Postgres have no 32,000-character
ceiling, so the Overflow sheet has no counterpart there and simply disappears at the migration.

Do not renumber items when they land — strike them through here, move the detail to
[completed.md](completed.md), and leave the numbering alone, so links from commits and notes keep
resolving.
