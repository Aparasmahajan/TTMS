import { isValidRank } from '@ttms/shared';
import type { WorkbookStore } from '../workbook/store.js';
import type { Row } from '../workbook/cache.js';
import { MAX_STORABLE_LENGTH } from '../workbook/codec.js';

/**
 * `npm run doctor` scans the workbook and reports what the file itself cannot enforce:
 * orphan foreign keys, self-parenting, cycles, duplicate (tenant, email) and
 * (tenant, project key), and anything that would break on the next load.
 */

export interface Violation {
  severity: 'error' | 'warning';
  entity: string;
  id: string;
  message: string;
}

export interface DoctorReport {
  checkedAt: string;
  rowCounts: Record<string, number>;
  violations: Violation[];
  ok: boolean;
}

export function runDoctor(store: WorkbookStore): DoctorReport {
  const violations: Violation[] = [];
  const table = (name: string) => store.table(name);

  const tenantIds = new Set(table('Tenants').rows.map((r) => String(r.id)));
  const userIds = new Set(table('Users').rows.map((r) => String(r.id)));
  const roleIds = new Set(table('Roles').rows.map((r) => String(r.id)));
  const projectIds = new Set(table('Projects').rows.map((r) => String(r.id)));
  const statusIds = new Set(table('Statuses').rows.map((r) => String(r.id)));
  const typeIds = new Set(table('IssueTypes').rows.map((r) => String(r.id)));
  const sprintIds = new Set(table('Sprints').rows.map((r) => String(r.id)));
  const issueIds = new Set(table('Issues').rows.map((r) => String(r.id)));

  const add = (severity: Violation['severity'], entity: string, id: unknown, message: string) =>
    violations.push({ severity, entity, id: String(id), message });

  // Every tenant-scoped row must point at a tenant that exists.
  for (const name of store.cache.tableNames()) {
    if (name === 'Tenants' || name === '_Meta') continue;
    for (const row of table(name).rows) {
      if (!tenantIds.has(String(row.tenant_id))) {
        add('error', name, row.id, `tenant_id ${row.tenant_id} does not exist`);
      }
    }
  }

  // Duplicate (tenant_id, email).
  const emailSeen = new Map<string, string>();
  for (const row of table('Users').rows) {
    const key = `${row.tenant_id}|${String(row.email).toLowerCase()}`;
    const existing = emailSeen.get(key);
    if (existing) add('error', 'Users', row.id, `duplicate email with user ${existing}`);
    else emailSeen.set(key, String(row.id));
  }

  // Duplicate (tenant_id, project key). Two tenants sharing a key is legal.
  const projectKeySeen = new Map<string, string>();
  for (const row of table('Projects').rows) {
    const key = `${row.tenant_id}|${String(row.key).toUpperCase()}`;
    const existing = projectKeySeen.get(key);
    if (existing) add('error', 'Projects', row.id, `duplicate project key with ${existing}`);
    else projectKeySeen.set(key, String(row.id));
    if (row.lead_user_id && !userIds.has(String(row.lead_user_id))) {
      add('error', 'Projects', row.id, `lead_user_id ${row.lead_user_id} does not exist`);
    }
  }

  for (const row of table('Memberships').rows) {
    if (!userIds.has(String(row.user_id))) add('error', 'Memberships', row.id, 'user_id does not exist');
    if (!roleIds.has(String(row.role_id))) {
      add('warning', 'Memberships', row.id, 'role_id does not exist — this membership grants nothing');
    }
    if (row.project_id && !projectIds.has(String(row.project_id))) {
      add('error', 'Memberships', row.id, 'project_id does not exist');
    }
  }

  for (const row of table('Statuses').rows) {
    if (!projectIds.has(String(row.project_id))) add('error', 'Statuses', row.id, 'project_id does not exist');
  }
  for (const row of table('IssueTypes').rows) {
    if (!projectIds.has(String(row.project_id))) add('error', 'IssueTypes', row.id, 'project_id does not exist');
  }
  for (const row of table('Transitions').rows) {
    if (!projectIds.has(String(row.project_id))) add('error', 'Transitions', row.id, 'project_id does not exist');
    if (row.from_status_id !== '*' && !statusIds.has(String(row.from_status_id))) {
      add('error', 'Transitions', row.id, 'from_status_id does not exist');
    }
    if (!statusIds.has(String(row.to_status_id))) add('error', 'Transitions', row.id, 'to_status_id does not exist');
  }

  // Duplicate issue keys inside a tenant, plus foreign keys and cycles.
  const issueKeySeen = new Map<string, string>();
  const issueById = new Map(table('Issues').rows.map((r) => [String(r.id), r]));

  for (const row of table('Issues').rows) {
    const id = String(row.id);
    const keyKey = `${row.tenant_id}|${String(row.key).toUpperCase()}`;
    const existing = issueKeySeen.get(keyKey);
    if (existing) add('error', 'Issues', id, `duplicate issue key with ${existing}`);
    else issueKeySeen.set(keyKey, id);

    if (!projectIds.has(String(row.project_id))) add('error', 'Issues', id, 'project_id does not exist');
    if (!statusIds.has(String(row.status_id))) add('error', 'Issues', id, 'status_id does not exist');
    if (!typeIds.has(String(row.type_id))) add('error', 'Issues', id, 'type_id does not exist');
    if (!userIds.has(String(row.reporter_id))) add('error', 'Issues', id, 'reporter_id does not exist');
    if (row.assignee_id && !userIds.has(String(row.assignee_id))) {
      add('error', 'Issues', id, 'assignee_id does not exist');
    }
    if (row.sprint_id && !sprintIds.has(String(row.sprint_id))) {
      add('error', 'Issues', id, 'sprint_id does not exist');
    }
    if (row.parent_id === id) add('error', 'Issues', id, 'issue is its own parent');
    if (row.epic_id === id) add('error', 'Issues', id, 'issue is its own epic');
    if (row.parent_id && !issueIds.has(String(row.parent_id))) {
      add('error', 'Issues', id, 'parent_id does not exist');
    }
    if (row.epic_id && !issueIds.has(String(row.epic_id))) add('error', 'Issues', id, 'epic_id does not exist');

    if (typeof row.rank === 'string' && row.rank.length > 0 && !isValidRank(row.rank)) {
      add('warning', 'Issues', id, `rank "${row.rank}" is malformed; it will sort unpredictably`);
    }
    // Past one cell is fine — that is what the Overflow sheet is for. Past the chunk
    // limit is not, and the only way a row gets there is a hand-edited file.
    if (typeof row.description === 'string' && row.description.length > MAX_STORABLE_LENGTH) {
      add('error', 'Issues', id, 'description is longer than the workbook can store and will not survive a write');
    }
  }

  // Overflow: chunk rows must belong to a row that still exists, and a value's chunks
  // must be a complete run from 0. The sheet is rebuilt on every flush, so anything
  // wrong here came from outside — a hand edit, or a half-written file.
  const chunkRuns = new Map<string, number[]>();
  for (const row of table('Overflow').rows) {
    const entity = String(row.entity ?? '');
    const entityId = String(row.entity_id ?? '');
    const field = String(row.field ?? '');

    let owner: Row | undefined;
    try {
      owner = store.table(entity).byId.get(entityId);
    } catch {
      add('error', 'Overflow', row.id, `entity "${entity}" is not a sheet in this workbook`);
      continue;
    }
    if (!owner) {
      add('warning', 'Overflow', row.id, `orphan chunk: ${entity} ${entityId} no longer exists`);
      continue;
    }

    const key = `${entity}|${entityId}|${field}`;
    const run = chunkRuns.get(key) ?? [];
    run.push(Number(row.chunk_index ?? 0));
    chunkRuns.set(key, run);
  }

  for (const [key, indices] of chunkRuns) {
    const sorted = [...indices].sort((a, b) => a - b);
    const expected = sorted.length;
    const contiguous = sorted.every((value, position) => value === position);
    if (!contiguous) {
      add('error', 'Overflow', key, `chunks are not a complete run of ${expected} from 0 — the value is truncated`);
    }
  }

  // Cycles in parent and epic chains.
  for (const field of ['parent_id', 'epic_id'] as const) {
    for (const row of table('Issues').rows) {
      const path: string[] = [];
      const seen = new Set<string>();
      let cursor: string | null = String(row.id);
      while (cursor) {
        if (seen.has(cursor)) {
          add('error', 'Issues', row.id, `${field} cycle: ${[...path, cursor].join(' → ')}`);
          break;
        }
        seen.add(cursor);
        path.push(cursor);
        const next: unknown = issueById.get(cursor)?.[field];
        cursor = next ? String(next) : null;
        if (path.length > 200) break;
      }
    }
  }

  for (const row of table('IssueLinks').rows) {
    if (!issueIds.has(String(row.source_issue_id))) {
      add('error', 'IssueLinks', row.id, 'source_issue_id does not exist');
    }
    if (!issueIds.has(String(row.target_issue_id))) {
      add('error', 'IssueLinks', row.id, 'target_issue_id does not exist');
    }
    if (row.source_issue_id === row.target_issue_id) {
      add('error', 'IssueLinks', row.id, 'link points an issue at itself');
    }
  }

  for (const row of table('Comments').rows) {
    if (!issueIds.has(String(row.issue_id))) add('error', 'Comments', row.id, 'issue_id does not exist');
    if (!userIds.has(String(row.author_id))) add('error', 'Comments', row.id, 'author_id does not exist');
  }

  for (const row of table('Sprints').rows) {
    if (!projectIds.has(String(row.project_id))) add('error', 'Sprints', row.id, 'project_id does not exist');
  }

  // More than one active sprint is only legal where parallel sprints are enabled.
  const activeByProject = new Map<string, number>();
  for (const row of table('Sprints').rows) {
    if (row.state !== 'active') continue;
    const key = String(row.project_id);
    activeByProject.set(key, (activeByProject.get(key) ?? 0) + 1);
  }
  for (const [projectId, count] of activeByProject) {
    if (count <= 1) continue;
    const project = store.table('Projects').byId.get(projectId);
    const features = (project?.features ?? {}) as { parallelSprints?: boolean };
    if (!features.parallelSprints) {
      add('warning', 'Sprints', projectId, `${count} active sprints but parallel sprints are switched off`);
    }
  }

  // The issue counter must never sit below the highest key already issued.
  for (const project of table('Projects').rows) {
    const prefix = `${String(project.key).toUpperCase()}-`;
    let highest = 0;
    for (const issue of table('Issues').rows) {
      if (issue.project_id !== project.id) continue;
      const suffix = String(issue.key).toUpperCase().startsWith(prefix)
        ? Number(String(issue.key).slice(prefix.length))
        : NaN;
      if (Number.isFinite(suffix) && suffix > highest) highest = suffix;
    }
    if (Number(project.issue_counter ?? 0) < highest) {
      add(
        'error',
        'Projects',
        project.id,
        `issue_counter is ${project.issue_counter} but ${prefix}${highest} already exists — the next create would duplicate a key`,
      );
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    rowCounts: store.cache.stats(),
    violations,
    ok: violations.every((v) => v.severity !== 'error'),
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push(`TTMS workbook check — ${report.checkedAt}`);
  lines.push('');
  lines.push('Rows:');
  for (const [sheet, count] of Object.entries(report.rowCounts)) {
    if (count === 0) continue;
    lines.push(`  ${sheet.padEnd(16)} ${String(count).padStart(7)}`);
  }
  lines.push('');
  if (report.violations.length === 0) {
    lines.push('No violations found.');
    return lines.join('\n');
  }
  const errors = report.violations.filter((v) => v.severity === 'error');
  const warnings = report.violations.filter((v) => v.severity === 'warning');
  lines.push(`${errors.length} error(s), ${warnings.length} warning(s):`);
  for (const violation of report.violations) {
    lines.push(`  [${violation.severity}] ${violation.entity} ${violation.id}: ${violation.message}`);
  }
  return lines.join('\n');
}
