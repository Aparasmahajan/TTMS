import { PRIORITY_ORDER, type IssuePriority, type IssueView } from './domain.js';
import type { Comparator, IssueQuery, OrderBy, QueryLiteral, QueryNode, QueryValue } from './query.js';

/**
 * Evaluating a query against issues. Pure, and shared: the server filters with it and
 * the client can predict the result set without a round trip.
 *
 * It runs over the denormalised IssueView so a query can name a status or an assignee
 * by human label as well as by id.
 */

export interface EvaluationContext {
  currentUserId: string;
  now?: Date;
  /** sprint id -> name, so `sprint = "Sprint 4"` works. */
  sprintNames?: ReadonlyMap<string, string>;
}

function toComparableList(value: QueryValue, ctx: EvaluationContext): QueryLiteral[] {
  if (value.kind === 'list') return value.values;
  if (value.kind === 'literal') return [value.value];
  return [resolveFunction(value.name, ctx)];
}

function resolveFunction(name: string, ctx: EvaluationContext): QueryLiteral {
  switch (name) {
    case 'currentUser':
      return ctx.currentUserId;
    case 'now':
      return (ctx.now ?? new Date()).toISOString();
    case 'startOfDay': {
      const d = ctx.now ?? new Date();
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
    }
    case 'empty':
      return null;
    default:
      return null;
  }
}

/** The set of values an issue presents for a given query field. */
function fieldValues(issue: IssueView, field: string, ctx: EvaluationContext): (QueryLiteral)[] {
  switch (field) {
    case 'project':
      return [issue.project_id, issue.project_key];
    case 'type':
      return [issue.type_id, issue.type_name];
    case 'status':
      return [issue.status_id, issue.status_name];
    case 'statusCategory':
      return [issue.status_category];
    case 'assignee':
      return [issue.assignee_id, issue.assignee_name];
    case 'reporter':
      return [issue.reporter_id, issue.reporter_name];
    case 'priority':
      return [issue.priority];
    case 'label':
      return issue.labels.length > 0 ? issue.labels : [null];
    case 'component':
      return issue.components.length > 0 ? issue.components : [null];
    case 'sprint':
      return [issue.sprint_id, issue.sprint_id ? (ctx.sprintNames?.get(issue.sprint_id) ?? null) : null];
    case 'epic':
      return [issue.epic_id, issue.epic_key];
    case 'parent':
      return [issue.parent_id, issue.parent_key];
    case 'resolution':
      return [issue.resolution];
    case 'created':
      return [issue.created_at];
    case 'updated':
      return [issue.updated_at];
    case 'due':
      return [issue.due_date];
    case 'points':
      return [issue.story_points];
    case 'watcher':
      return issue.watchers.length > 0 ? issue.watchers : [null];
    case 'key':
      return [issue.key, ...issue.alias_keys];
    case 'text':
      return [`${issue.key} ${issue.summary} ${issue.description}`];
    default:
      return [null];
  }
}

function looseEquals(a: QueryLiteral, b: QueryLiteral): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a).toLowerCase() === String(b).toLowerCase();
}

function compareOrdered(a: QueryLiteral, b: QueryLiteral): number {
  if (a === null) return b === null ? 0 : -1;
  if (b === null) return 1;
  if (typeof a === 'number' || typeof b === 'number') {
    const na = Number(a);
    const nb = Number(b);
    return na === nb ? 0 : na < nb ? -1 : 1;
  }
  const sa = String(a);
  const sb = String(b);
  return sa === sb ? 0 : sa < sb ? -1 : 1;
}

function matchesComparison(
  issue: IssueView,
  field: string,
  comparator: Comparator,
  value: QueryValue,
  ctx: EvaluationContext,
): boolean {
  const actual = fieldValues(issue, field, ctx);
  const expected = toComparableList(value, ctx);

  switch (comparator) {
    case '=':
      return expected.some((e) => actual.some((a) => looseEquals(a, e)));
    case '!=':
      return !expected.some((e) => actual.some((a) => looseEquals(a, e)));
    case 'in':
      return expected.some((e) => actual.some((a) => looseEquals(a, e)));
    case 'not in':
      return !expected.some((e) => actual.some((a) => looseEquals(a, e)));
    case '~':
      return expected.some((e) =>
        actual.some((a) => a !== null && String(a).toLowerCase().includes(String(e ?? '').toLowerCase())),
      );
    case '!~':
      return !expected.some((e) =>
        actual.some((a) => a !== null && String(a).toLowerCase().includes(String(e ?? '').toLowerCase())),
      );
    case '>':
      return actual.some((a) => expected.some((e) => compareOrdered(a, e) > 0));
    case '>=':
      return actual.some((a) => expected.some((e) => compareOrdered(a, e) >= 0));
    case '<':
      return actual.some((a) => a !== null && expected.some((e) => compareOrdered(a, e) < 0));
    case '<=':
      return actual.some((a) => a !== null && expected.some((e) => compareOrdered(a, e) <= 0));
    default:
      return false;
  }
}

export function matchesQuery(issue: IssueView, node: QueryNode | null, ctx: EvaluationContext): boolean {
  if (!node) return true;
  switch (node.op) {
    case 'and':
      return node.nodes.every((n) => matchesQuery(issue, n, ctx));
    case 'or':
      return node.nodes.some((n) => matchesQuery(issue, n, ctx));
    case 'not':
      return !matchesQuery(issue, node.node, ctx);
    case 'cmp':
      return matchesComparison(issue, node.field, node.comparator, node.value, ctx);
  }
}

function sortKey(issue: IssueView, field: OrderBy['field']): QueryLiteral {
  switch (field) {
    case 'priority':
      return PRIORITY_ORDER[issue.priority as IssuePriority];
    case 'project':
      return issue.project_key;
    case 'type':
      return issue.type_name;
    case 'status':
      return issue.status_name;
    case 'assignee':
      return issue.assignee_name;
    case 'reporter':
      return issue.reporter_name;
    case 'created':
      return issue.created_at;
    case 'updated':
      return issue.updated_at;
    case 'due':
      return issue.due_date;
    case 'points':
      return issue.story_points;
    case 'key':
      return issue.key;
    case 'text':
      return issue.summary;
    case 'sprint':
      return issue.sprint_id;
    default:
      return issue.rank;
  }
}

export function applyQuery(
  issues: readonly IssueView[],
  query: IssueQuery,
  ctx: EvaluationContext,
): IssueView[] {
  const filtered = issues.filter((issue) => matchesQuery(issue, query.where, ctx));
  if (query.orderBy.length === 0) {
    return filtered.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.key < b.key ? -1 : 1));
  }
  return filtered.sort((a, b) => {
    for (const order of query.orderBy) {
      const cmp = compareOrdered(sortKey(a, order.field), sortKey(b, order.field));
      if (cmp !== 0) return order.direction === 'desc' ? -cmp : cmp;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
}
