import { describe, expect, it } from 'vitest';
import {
  EMPTY_QUERY,
  IssueQuerySchema,
  QueryParseError,
  chipsToQuery,
  parseQuery,
  queryToChips,
  serializeQuery,
  tokenize,
  tryParseQuery,
  type IssueQuery,
} from '../query.js';

/**
 * The query language (§8.6).
 *
 * The chip bar and the text box are two editors over one JSON object. That only holds if
 * text → JSON → text → JSON is stable, so the round trip is what most of this file
 * asserts: if it ever drifts, the two filter surfaces drift with it.
 */

/** text → JSON → text → JSON, and the two JSON objects must be identical. */
function roundTrip(input: string): IssueQuery {
  const first = parseQuery(input);
  const second = parseQuery(serializeQuery(first));
  expect(second, `round trip changed: ${input} -> ${serializeQuery(first)}`).toEqual(first);
  return first;
}

describe('tokenizer', () => {
  it('keeps a quoted string whole, escapes and all', () => {
    const tokens = tokenize('text ~ "a \\"quoted\\" phrase"');
    expect(tokens.map((token) => token.type)).toEqual(['ident', 'op', 'string', 'eof']);
    expect(tokens[2]!.value).toBe('a "quoted" phrase');
  });

  it('reads numbers, operators and parentheses as separate tokens', () => {
    expect(tokenize('points >= 3').map((token) => token.value)).toEqual(['points', '>=', '3', '']);
    expect(tokenize('(a)').map((token) => token.type)).toEqual(['lparen', 'ident', 'rparen', 'eof']);
  });

  it('reports the position of a character it cannot read', () => {
    try {
      tokenize('status = #open');
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(QueryParseError);
      expect((error as QueryParseError).position).toBe(9);
    }
  });
});

describe('parsing', () => {
  it('reads an empty query as no filter at all', () => {
    expect(parseQuery('')).toEqual(EMPTY_QUERY);
    expect(parseQuery('   ')).toEqual(EMPTY_QUERY);
  });

  it('binds AND more tightly than OR', () => {
    const query = parseQuery('status = "Open" AND priority = "high" OR type = "Bug"');
    expect(query.where).toMatchObject({
      op: 'or',
      nodes: [{ op: 'and' }, { op: 'cmp', field: 'type' }],
    });
  });

  it('lets parentheses override that', () => {
    const query = parseQuery('status = "Open" AND (priority = "high" OR type = "Bug")');
    expect(query.where).toMatchObject({ op: 'and', nodes: [{ op: 'cmp' }, { op: 'or' }] });
  });

  it('accepts the word forms as well as the symbols', () => {
    expect(parseQuery('assignee IS EMPTY').where).toEqual(
      parseQuery('assignee = EMPTY').where,
    );
    expect(parseQuery('assignee IS NOT EMPTY').where).toMatchObject({ comparator: '!=' });
    expect(parseQuery('text CONTAINS "login"').where).toMatchObject({ comparator: '~' });
    expect(parseQuery('status NOT IN ("Done")').where).toMatchObject({ comparator: 'not in' });
  });

  it('understands the field aliases people actually type', () => {
    expect(parseQuery('summary ~ "x"').where).toMatchObject({ field: 'text' });
    expect(parseQuery('labels = "infra"').where).toMatchObject({ field: 'label' });
    expect(parseQuery('storyPoints > 3').where).toMatchObject({ field: 'points' });
    expect(parseQuery('STATUS = "Open"').where).toMatchObject({ field: 'status' });
  });

  it('reads functions as functions, not as bare words', () => {
    expect(parseQuery('assignee = currentUser()').where).toMatchObject({
      value: { kind: 'function', name: 'currentUser' },
    });
  });

  it('reads EMPTY, true and numbers as their own types', () => {
    expect(parseQuery('assignee = EMPTY').where).toMatchObject({ value: { kind: 'literal', value: null } });
    expect(parseQuery('points = 5').where).toMatchObject({ value: { kind: 'literal', value: 5 } });
  });

  it('parses ORDER BY with direction and several fields', () => {
    expect(parseQuery('status = "Open" ORDER BY priority DESC, updated ASC').orderBy).toEqual([
      { field: 'priority', direction: 'desc' },
      { field: 'updated', direction: 'asc' },
    ]);
    // Ordering alone, with no filter, is a legal query.
    expect(parseQuery('ORDER BY created DESC')).toEqual({
      where: null,
      orderBy: [{ field: 'created', direction: 'desc' }],
    });
  });

  it('refuses an unknown field, an unclosed group and a trailing token', () => {
    expect(() => parseQuery('nonsense = 1')).toThrow(/Unknown field/);
    expect(() => parseQuery('(status = "Open"')).toThrow(QueryParseError);
    expect(() => parseQuery('status = "Open" "Done"')).toThrow(/Unexpected/);
    expect(() => parseQuery('status')).toThrow(QueryParseError);
  });

  it('hands the error back rather than throwing, for live editing', () => {
    const result = tryParseQuery('status = ');
    expect('error' in result).toBe(true);
    expect('query' in tryParseQuery('status = "Open"')).toBe(true);
  });
});

describe('round trip: text -> JSON -> text -> JSON', () => {
  const cases = [
    'status = "Open"',
    'assignee = currentUser()',
    'assignee = EMPTY',
    'points >= 3',
    'text ~ "a \\"quoted\\" phrase"',
    'label IN ("infra", "urgent")',
    'status NOT IN ("Done", "Cancelled")',
    'NOT (status = "Done")',
    'project = "OPS" AND status = "Open"',
    'project = "OPS" AND (priority = "high" OR type = "Bug")',
    'project = "OPS" OR project = "WEB"',
    'status = "Open" ORDER BY priority DESC, updated ASC',
    'ORDER BY created DESC',
  ];

  for (const input of cases) {
    it(input, () => {
      const query = roundTrip(input);
      // Whatever came out must also satisfy the schema the API validates against.
      expect(() => IssueQuerySchema.parse(query)).not.toThrow();
    });
  }

  it('survives a comma inside a value, which is why lists are not delimiter-joined', () => {
    const query = roundTrip('label IN ("needs, triage", "urgent")');
    expect(query.where).toMatchObject({ value: { kind: 'list', values: ['needs, triage', 'urgent'] } });
  });

  it('survives a value that looks like a formula, which the workbook quotes on write', () => {
    const query = roundTrip('text ~ "=SUM(A1:A9)"');
    expect(query.where).toMatchObject({ value: { kind: 'literal', value: '=SUM(A1:A9)' } });
  });
});

describe('chips are the same object as the text', () => {
  it('flattens a top-level AND of comparisons and rebuilds it unchanged', () => {
    const query = parseQuery('project = "OPS" AND status = "Open" AND priority = "high"');
    const chips = queryToChips(query);
    expect(chips).toHaveLength(3);
    expect(chipsToQuery(chips!, query.orderBy)).toEqual(query);
  });

  it('treats a single comparison as one chip', () => {
    const query = parseQuery('project = "OPS"');
    const chips = queryToChips(query)!;
    expect(chips).toHaveLength(1);
    expect(chipsToQuery(chips, [])).toEqual(query);
  });

  it('gives back no chips for an empty query, and null when the query is too complex', () => {
    expect(queryToChips(EMPTY_QUERY)).toEqual([]);
    expect(queryToChips(parseQuery('project = "OPS" OR project = "WEB"'))).toBeNull();
    expect(queryToChips(parseQuery('NOT (status = "Done")'))).toBeNull();
  });

  it('keeps the ordering when chips are edited', () => {
    const query = parseQuery('project = "OPS" AND status = "Open" ORDER BY updated DESC');
    const chips = queryToChips(query)!;
    const narrowed = chipsToQuery([chips[0]!], query.orderBy);
    expect(serializeQuery(narrowed)).toBe('project = "OPS" ORDER BY updated DESC');
  });
});
