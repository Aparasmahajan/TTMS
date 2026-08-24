import { describe, expect, it } from 'vitest';
import { applyQuery, matchesQuery, type EvaluationContext } from '../evaluate.js';
import { EMPTY_QUERY, parseQuery, type IssueQuery } from '../query.js';
import type { IssueView } from '../domain.js';

/**
 * The query evaluator (§8.6).
 *
 * `query.test.ts` covers the parser — text in, JSON out. This file covers the other half:
 * JSON in, a decision about an issue out. The two are the same contract seen from either
 * end, so the queries here are written as *text* and parsed, which means a change to the
 * parser that quietly alters what a query means fails here rather than passing both files.
 *
 * The evaluator is shared: the server filters `GET /issues` with it and the client predicts
 * a result set without a round trip. Anything that disagrees between them is a screen that
 * shows one set of rows and reports a different count.
 */

const NOW = new Date('2026-06-15T12:30:00.000Z');

const ADA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';
const OPS = '33333333-3333-4333-8333-333333333333';
const WEB = '44444444-4444-4444-8444-444444444444';
const SPRINT_4 = '55555555-5555-4555-8555-555555555555';
const BUG = '66666666-6666-4666-8666-666666666666';
const IN_PROGRESS = '77777777-7777-4777-8777-777777777777';
const EPIC_1 = '88888888-8888-4888-8888-888888888888';

/** A complete IssueView, so each test states only the fields it is about. */
function issue(overrides: Partial<IssueView> = {}): IssueView {
  return {
    id: '99999999-9999-4999-8999-999999999999',
    tenant_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    project_id: OPS,
    key: 'OPS-1',
    type_id: BUG,
    summary: 'The importer drops the last row',
    description: 'Reproduced against the seeded workbook.',
    status_id: IN_PROGRESS,
    resolution: null,
    priority: 'medium',
    assignee_id: null,
    reporter_id: ADA,
    sprint_id: null,
    parent_id: null,
    epic_id: null,
    story_points: null,
    original_estimate_min: null,
    labels: [],
    components: [],
    due_date: null,
    rank: 'm',
    created_at: '2026-06-01T09:00:00.000Z',
    updated_at: '2026-06-10T09:00:00.000Z',
    resolved_at: null,
    watchers: [],
    alias_keys: [],
    type_name: 'Bug',
    type_icon_key: 'bug',
    type_is_epic: false,
    type_is_subtask: false,
    status_name: 'In Progress',
    status_category: 'in_progress',
    project_key: 'OPS',
    assignee_name: null,
    reporter_name: 'Ada Blomqvist',
    epic_key: null,
    parent_key: null,
    subtask_count: 0,
    subtask_done_count: 0,
    comment_count: 0,
    ...overrides,
  };
}

const ctx: EvaluationContext = {
  currentUserId: ADA,
  now: NOW,
  sprintNames: new Map([[SPRINT_4, 'Sprint 4']]),
};

/** Does this issue match this query text? */
function matches(text: string, subject: IssueView, context: EvaluationContext = ctx): boolean {
  return matchesQuery(subject, parseQuery(text).where, context);
}

describe('no query at all', () => {
  it('matches everything, because an empty filter is not a filter', () => {
    expect(matchesQuery(issue(), null, ctx)).toBe(true);
    expect(matchesQuery(issue(), EMPTY_QUERY.where, ctx)).toBe(true);
  });
});

describe('a field is matched by id or by the name a person would type', () => {
  it('takes either end of the pair, for every denormalised field', () => {
    const subject = issue({
      project_id: OPS,
      project_key: 'OPS',
      type_id: BUG,
      type_name: 'Bug',
      status_id: IN_PROGRESS,
      status_name: 'In Progress',
      assignee_id: BEN,
      assignee_name: 'Ben Ortiz',
      epic_id: EPIC_1,
      epic_key: 'OPS-100',
      sprint_id: SPRINT_4,
    });

    for (const text of [
      `project = "${OPS}"`,
      'project = "OPS"',
      `type = "${BUG}"`,
      'type = "Bug"',
      `status = "${IN_PROGRESS}"`,
      'status = "In Progress"',
      `assignee = "${BEN}"`,
      'assignee = "Ben Ortiz"',
      `epic = "${EPIC_1}"`,
      'epic = "OPS-100"',
      `sprint = "${SPRINT_4}"`,
      'sprint = "Sprint 4"',
    ]) {
      expect(matches(text, subject), text).toBe(true);
    }
  });

  it('resolves a sprint name only through the context, because the view carries the id', () => {
    const subject = issue({ sprint_id: SPRINT_4 });
    expect(matches('sprint = "Sprint 4"', subject)).toBe(true);
    // Same issue, a context that has never heard of the sprint.
    expect(matches('sprint = "Sprint 4"', subject, { currentUserId: ADA, now: NOW })).toBe(false);
    // The id still works, so a filter saved by one client is not broken for another.
    expect(matches(`sprint = "${SPRINT_4}"`, subject, { currentUserId: ADA, now: NOW })).toBe(true);
  });

  it('ignores case on a name, because nobody types "In Progress" the same way twice', () => {
    expect(matches('status = "in progress"', issue())).toBe(true);
    expect(matches('status = "IN PROGRESS"', issue())).toBe(true);
  });

  it('finds an issue by a key it used to have, so an old link still resolves', () => {
    const moved = issue({ key: 'WEB-3', alias_keys: ['OPS-7'], project_id: WEB, project_key: 'WEB' });
    expect(matches('key = "WEB-3"', moved)).toBe(true);
    expect(matches('key = "OPS-7"', moved)).toBe(true);
    expect(matches('key = "OPS-8"', moved)).toBe(false);
  });

  it('answers a field it has never heard of with no, rather than throwing', () => {
    // The parser rejects an unknown field, so this can only arrive as a hand-written or
    // stored JSON node — a saved filter from a build that knew a field this one does not.
    expect(
      matchesQuery(
        issue(),
        { op: 'cmp', field: 'invented' as 'status', comparator: '=', value: { kind: 'literal', value: 'x' } },
        ctx,
      ),
    ).toBe(false);
  });
});

describe('equality and its negation', () => {
  it('treats != as "no value of this field equals it", which is what multi-valued fields need', () => {
    const labelled = issue({ labels: ['api', 'regression'] });
    expect(matches('label != "api"', labelled)).toBe(false);
    expect(matches('label != "flaky"', labelled)).toBe(true);
  });

  it('matches an issue on any one of its labels', () => {
    const labelled = issue({ labels: ['api', 'regression'] });
    expect(matches('label = "api"', labelled)).toBe(true);
    expect(matches('label = "regression"', labelled)).toBe(true);
    expect(matches('label = "ui"', labelled)).toBe(false);
  });

  it('compares numbers as numbers, so 3 and "3" are the same points', () => {
    expect(matches('points = 3', issue({ story_points: 3 }))).toBe(true);
    expect(matches('points = "3"', issue({ story_points: 3 }))).toBe(true);
    expect(matches('points = 3', issue({ story_points: 30 }))).toBe(false);
  });
});

describe('emptiness', () => {
  it('reads IS EMPTY on a single-valued field', () => {
    expect(matches('assignee IS EMPTY', issue({ assignee_id: null, assignee_name: null }))).toBe(true);
    expect(matches('assignee IS EMPTY', issue({ assignee_id: BEN, assignee_name: 'Ben Ortiz' }))).toBe(false);
  });

  it('reads IS NOT EMPTY as its negation', () => {
    expect(matches('assignee IS NOT EMPTY', issue({ assignee_id: BEN, assignee_name: 'Ben Ortiz' }))).toBe(true);
    expect(matches('assignee IS NOT EMPTY', issue())).toBe(false);
  });

  it('calls a list field empty when the list is, which is the whole point of the [null] fallback', () => {
    expect(matches('label IS EMPTY', issue({ labels: [] }))).toBe(true);
    expect(matches('label IS EMPTY', issue({ labels: ['api'] }))).toBe(false);
    expect(matches('component IS EMPTY', issue({ components: [] }))).toBe(true);
    expect(matches('watcher IS EMPTY', issue({ watchers: [] }))).toBe(true);
    expect(matches('watcher IS EMPTY', issue({ watchers: [ADA] }))).toBe(false);
  });

  it('does not confuse an empty value with the string "null"', () => {
    expect(matches('resolution = "null"', issue({ resolution: null }))).toBe(false);
    expect(matches('resolution IS EMPTY', issue({ resolution: null }))).toBe(true);
  });
});

describe('IN and NOT IN', () => {
  it('matches any member of the list', () => {
    expect(matches('priority IN (high, highest)', issue({ priority: 'high' }))).toBe(true);
    expect(matches('priority IN (high, highest)', issue({ priority: 'low' }))).toBe(false);
  });

  it('takes ids and names in the same list, because a chip bar mixes them', () => {
    const subject = issue({ status_id: IN_PROGRESS, status_name: 'In Progress' });
    expect(matches(`status IN ("Done", "${IN_PROGRESS}")`, subject)).toBe(true);
  });

  it('excludes every member, not just the first', () => {
    expect(matches('priority NOT IN (high, highest)', issue({ priority: 'low' }))).toBe(true);
    expect(matches('priority NOT IN (high, highest)', issue({ priority: 'highest' }))).toBe(false);
  });

  it('matches nothing for an empty IN list, and everything for an empty NOT IN', () => {
    expect(matches('priority IN ()', issue())).toBe(false);
    expect(matches('priority NOT IN ()', issue())).toBe(true);
  });
});

describe('CONTAINS', () => {
  it('is a case-insensitive substring, over the whole text of the issue', () => {
    const subject = issue({ key: 'OPS-42', summary: 'Importer drops a row', description: 'Only on Windows.' });
    expect(matches('text ~ "importer"', subject)).toBe(true);
    expect(matches('text ~ "OPS-42"', subject)).toBe(true);
    expect(matches('text ~ "windows"', subject)).toBe(true);
    expect(matches('text ~ "linux"', subject)).toBe(false);
  });

  it('negates with !~', () => {
    const subject = issue({ summary: 'Importer drops a row' });
    expect(matchesQuery(subject, parseQuery('text ~ "linux"').where, ctx)).toBe(false);
    expect(
      matchesQuery(
        subject,
        { op: 'cmp', field: 'text', comparator: '!~', value: { kind: 'literal', value: 'linux' } },
        ctx,
      ),
    ).toBe(true);
  });

  it('never matches a null field, so CONTAINS on an unassigned issue is false either way', () => {
    const unassigned = issue({ assignee_id: null, assignee_name: null });
    expect(matches('assignee ~ "ben"', unassigned)).toBe(false);
  });
});

describe('ordered comparison', () => {
  it('compares dates as ISO strings, which sort correctly because they are zero-padded UTC', () => {
    const subject = issue({ created_at: '2026-06-10T09:00:00.000Z' });
    expect(matches('created > "2026-06-01"', subject)).toBe(true);
    expect(matches('created < "2026-06-01"', subject)).toBe(false);
    expect(matches('created >= "2026-06-10"', subject)).toBe(true);
  });

  it('reads a range as two bounds joined by AND, which is what the chip bar emits', () => {
    const inside = issue({ updated_at: '2026-06-10T09:00:00.000Z' });
    const outside = issue({ updated_at: '2026-07-10T09:00:00.000Z' });
    const range = 'updated >= "2026-06-01" AND updated <= "2026-06-30"';
    expect(matches(range, inside)).toBe(true);
    expect(matches(range, outside)).toBe(false);
  });

  it('compares points numerically rather than as text, so 10 is not less than 9', () => {
    expect(matches('points > 9', issue({ story_points: 10 }))).toBe(true);
    expect(matches('points < 9', issue({ story_points: 10 }))).toBe(false);
  });

  it('leaves an empty field out of < and <=, so "due before Friday" does not sweep up everything undated', () => {
    const undated = issue({ due_date: null });
    expect(matches('due < "2026-12-31"', undated)).toBe(false);
    expect(matches('due <= "2026-12-31"', undated)).toBe(false);
    // And the field is still reachable by the question actually being asked.
    expect(matches('due IS EMPTY', undated)).toBe(true);
  });
});

describe('the functions', () => {
  it('resolves currentUser against the context, not against a name in the query', () => {
    expect(matches('assignee = currentUser()', issue({ assignee_id: ADA }))).toBe(true);
    expect(matches('assignee = currentUser()', issue({ assignee_id: BEN }))).toBe(false);
    // Same query, a different person reading the screen.
    expect(matches('assignee = currentUser()', issue({ assignee_id: BEN }), { ...ctx, currentUserId: BEN })).toBe(true);
  });

  it('freezes now() and startOfDay() from the context, so a test is not a race against the clock', () => {
    const before = issue({ created_at: '2026-06-15T08:00:00.000Z' });
    const after = issue({ created_at: '2026-06-15T20:00:00.000Z' });
    expect(matches('created < now()', before)).toBe(true);
    expect(matches('created < now()', after)).toBe(false);
    // startOfDay is midnight UTC of the same day, so the 08:00 issue is after it.
    expect(matches('created >= startOfDay()', before)).toBe(true);
    expect(matches('created >= startOfDay()', after)).toBe(true);
    expect(matches('created >= startOfDay()', issue({ created_at: '2026-06-14T23:59:59.000Z' }))).toBe(false);
  });

  it('reads a watcher list, so "issues I am watching" is one comparison', () => {
    expect(matches('watcher = currentUser()', issue({ watchers: [BEN, ADA] }))).toBe(true);
    expect(matches('watcher = currentUser()', issue({ watchers: [BEN] }))).toBe(false);
  });
});

describe('boolean structure', () => {
  const subject = issue({ priority: 'high', assignee_id: ADA, labels: ['api'] });

  it('requires every branch of an AND', () => {
    expect(matches('priority = high AND assignee = currentUser()', subject)).toBe(true);
    expect(matches('priority = low AND assignee = currentUser()', subject)).toBe(false);
  });

  it('requires one branch of an OR', () => {
    expect(matches('priority = low OR assignee = currentUser()', subject)).toBe(true);
    expect(matches('priority = low OR assignee = "nobody"', subject)).toBe(false);
  });

  it('binds AND tighter than OR when evaluating, exactly as when parsing', () => {
    // a OR (b AND c): false OR (true AND true)
    expect(matches('priority = low OR priority = high AND label = "api"', subject)).toBe(true);
    // (a OR b) AND c, written with the parentheses that change the answer
    expect(matches('(priority = low OR priority = high) AND label = "ui"', subject)).toBe(false);
  });

  it('inverts a whole node with NOT', () => {
    expect(
      matchesQuery(subject, { op: 'not', node: parseQuery('priority = high').where! }, ctx),
    ).toBe(false);
    expect(
      matchesQuery(subject, { op: 'not', node: parseQuery('priority = low').where! }, ctx),
    ).toBe(true);
  });

  it('reads an empty AND as true and an empty OR as false, the identities for each', () => {
    expect(matchesQuery(subject, { op: 'and', nodes: [] }, ctx)).toBe(true);
    expect(matchesQuery(subject, { op: 'or', nodes: [] }, ctx)).toBe(false);
  });

  it('nests to any depth', () => {
    const text = '(project = "OPS" AND (priority IN (high, highest) OR label = "api")) AND status IS NOT EMPTY';
    expect(matches(text, subject)).toBe(true);
  });
});

describe('applyQuery — filtering and ordering together', () => {
  const a = issue({ key: 'OPS-1', rank: 'b', priority: 'low', story_points: 8, updated_at: '2026-06-01T00:00:00.000Z' });
  const b = issue({ key: 'OPS-2', rank: 'a', priority: 'highest', story_points: 2, updated_at: '2026-06-03T00:00:00.000Z' });
  const c = issue({ key: 'OPS-3', rank: 'c', priority: 'medium', story_points: null, updated_at: '2026-06-02T00:00:00.000Z' });
  const all = [a, b, c];

  function keys(query: IssueQuery): string[] {
    return applyQuery(all, query, ctx).map((row) => row.key);
  }

  it('falls back to rank order when nothing says otherwise, which is the board order', () => {
    expect(keys(EMPTY_QUERY)).toEqual(['OPS-2', 'OPS-1', 'OPS-3']);
  });

  it('sorts by an explicit field, ascending and descending', () => {
    expect(keys(parseQuery('ORDER BY updated ASC'))).toEqual(['OPS-1', 'OPS-3', 'OPS-2']);
    expect(keys(parseQuery('ORDER BY updated DESC'))).toEqual(['OPS-2', 'OPS-3', 'OPS-1']);
  });

  it('sorts priority by severity rather than alphabetically, which is the reason for PRIORITY_ORDER', () => {
    // Alphabetically this would be highest, low, medium — and it is not.
    expect(keys(parseQuery('ORDER BY priority ASC'))).toEqual(['OPS-2', 'OPS-3', 'OPS-1']);
  });

  it('puts an empty value first ascending, so unestimated issues are visible rather than buried', () => {
    expect(keys(parseQuery('ORDER BY points ASC'))).toEqual(['OPS-3', 'OPS-2', 'OPS-1']);
    expect(keys(parseQuery('ORDER BY points DESC'))).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
  });

  it('breaks a tie on the key, so the same query twice gives the same order', () => {
    const tied = [
      issue({ key: 'OPS-9', priority: 'medium', rank: 'z' }),
      issue({ key: 'OPS-4', priority: 'medium', rank: 'z' }),
    ];
    expect(applyQuery(tied, parseQuery('ORDER BY priority ASC'), ctx).map((row) => row.key)).toEqual([
      'OPS-4',
      'OPS-9',
    ]);
    expect(applyQuery(tied, EMPTY_QUERY, ctx).map((row) => row.key)).toEqual(['OPS-4', 'OPS-9']);
  });

  it('filters and orders in one pass', () => {
    expect(keys(parseQuery('priority IN (low, highest) ORDER BY key ASC'))).toEqual(['OPS-1', 'OPS-2']);
  });

  it('applies each ORDER BY term in turn', () => {
    const rows = [
      issue({ key: 'OPS-5', priority: 'high', updated_at: '2026-06-01T00:00:00.000Z' }),
      issue({ key: 'OPS-6', priority: 'high', updated_at: '2026-06-05T00:00:00.000Z' }),
      issue({ key: 'OPS-7', priority: 'low', updated_at: '2026-06-09T00:00:00.000Z' }),
    ];
    expect(
      applyQuery(rows, parseQuery('ORDER BY priority ASC, updated DESC'), ctx).map((row) => row.key),
    ).toEqual(['OPS-6', 'OPS-5', 'OPS-7']);
  });

  it('does not reorder the array it was handed', () => {
    const rows = [b, a, c];
    const before = [...rows];
    applyQuery(rows, parseQuery('ORDER BY key ASC'), ctx);
    expect(rows).toEqual(before);
  });
});
