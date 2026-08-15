import { z } from 'zod';

/**
 * The issue query language.
 *
 * The chip-based filter bar and the text escape hatch both produce the *same* JSON
 * object, so the two views can never drift:
 *
 *   project = "OPS" AND status IN ("Open","In Progress") AND assignee = currentUser()
 *   ORDER BY updated DESC
 *
 * Parsed by a hand-written tokenizer and recursive-descent parser — no dependency.
 */

export const QUERY_FIELDS = [
  'project',
  'type',
  'status',
  'statusCategory',
  'assignee',
  'reporter',
  'priority',
  'label',
  'component',
  'sprint',
  'epic',
  'parent',
  'resolution',
  'created',
  'updated',
  'due',
  'points',
  'text',
  'watcher',
  'key',
] as const;
export type QueryField = (typeof QUERY_FIELDS)[number];

const FIELD_SET: ReadonlySet<string> = new Set(QUERY_FIELDS);

export const COMPARATORS = ['=', '!=', '>', '<', '>=', '<=', 'in', 'not in', '~', '!~'] as const;
export type Comparator = (typeof COMPARATORS)[number];

export type QueryLiteral = string | number | boolean | null;

export const QueryValueSchema: z.ZodType<QueryValue> = z.lazy(() =>
  z.union([
    z.object({ kind: z.literal('literal'), value: z.union([z.string(), z.number(), z.boolean(), z.null()]) }),
    z.object({ kind: z.literal('list'), values: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])) }),
    z.object({ kind: z.literal('function'), name: z.enum(['currentUser', 'now', 'startOfDay', 'empty']) }),
  ]),
);

export type QueryValue =
  | { kind: 'literal'; value: QueryLiteral }
  | { kind: 'list'; values: QueryLiteral[] }
  | { kind: 'function'; name: 'currentUser' | 'now' | 'startOfDay' | 'empty' };

export type QueryNode =
  | { op: 'and'; nodes: QueryNode[] }
  | { op: 'or'; nodes: QueryNode[] }
  | { op: 'not'; node: QueryNode }
  | { op: 'cmp'; field: QueryField; comparator: Comparator; value: QueryValue };

export const QueryNodeSchema: z.ZodType<QueryNode> = z.lazy(() =>
  z.union([
    z.object({ op: z.literal('and'), nodes: z.array(QueryNodeSchema) }),
    z.object({ op: z.literal('or'), nodes: z.array(QueryNodeSchema) }),
    z.object({ op: z.literal('not'), node: QueryNodeSchema }),
    z.object({
      op: z.literal('cmp'),
      field: z.enum(QUERY_FIELDS),
      comparator: z.enum(COMPARATORS),
      value: QueryValueSchema,
    }),
  ]),
);

export const OrderBySchema = z.object({
  field: z.enum(QUERY_FIELDS),
  direction: z.enum(['asc', 'desc']),
});
export type OrderBy = z.infer<typeof OrderBySchema>;

export const IssueQuerySchema = z.object({
  where: QueryNodeSchema.nullable().default(null),
  orderBy: z.array(OrderBySchema).default([]),
});
export type IssueQuery = z.infer<typeof IssueQuerySchema>;

export const EMPTY_QUERY: IssueQuery = { where: null, orderBy: [] };

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type TokenType =
  | 'ident'
  | 'string'
  | 'number'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

export class QueryParseError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(message);
    this.name = 'QueryParseError';
  }
}

const OPERATOR_CHARS = new Set(['=', '!', '<', '>', '~']);

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen', value: ch, pos: i++ });
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ch, pos: i++ });
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ch, pos: i++ });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let value = '';
      let closed = false;
      while (i < input.length) {
        const c = input[i]!;
        if (c === '\\' && i + 1 < input.length) {
          value += input[i + 1]!;
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i++;
          break;
        }
        value += c;
        i++;
      }
      if (!closed) throw new QueryParseError('Unterminated string', start);
      tokens.push({ type: 'string', value, pos: start });
      continue;
    }

    if (OPERATOR_CHARS.has(ch)) {
      const start = i;
      let op = ch;
      i++;
      if (i < input.length && input[i] === '=') {
        op += '=';
        i++;
      }
      if (op === '!' && input[start + 1] === '~') {
        op = '!~';
        i = start + 2;
      }
      tokens.push({ type: 'op', value: op, pos: start });
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(input[i + 1] ?? ''))) {
      const start = i;
      if (ch === '-') i++;
      while (i < input.length && /[0-9.]/.test(input[i]!)) i++;
      // A bare token like 2026-01-01 is a date, not a subtraction.
      if (input[i] === '-' && /^\d{4}$/.test(input.slice(start, i))) {
        while (i < input.length && /[0-9T:\-.Z]/.test(input[i]!)) i++;
        tokens.push({ type: 'string', value: input.slice(start, i), pos: start });
        continue;
      }
      tokens.push({ type: 'number', value: input.slice(start, i), pos: start });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < input.length && /[A-Za-z0-9_.]/.test(input[i]!)) i++;
      tokens.push({ type: 'ident', value: input.slice(start, i), pos: start });
      continue;
    }

    throw new QueryParseError(`Unexpected character ${JSON.stringify(ch)}`, i);
  }

  tokens.push({ type: 'eof', value: '', pos: input.length });
  return tokens;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

const FIELD_ALIASES: Record<string, QueryField> = {
  proj: 'project',
  issuetype: 'type',
  labels: 'label',
  components: 'component',
  storypoints: 'points',
  summary: 'text',
  createdat: 'created',
  updatedat: 'updated',
  duedate: 'due',
};

const FUNCTIONS = new Set(['currentUser', 'now', 'startOfDay', 'empty']);

class Parser {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.index] ?? { type: 'eof', value: '', pos: 0 };
  }

  private next(): Token {
    const token = this.peek();
    this.index++;
    return token;
  }

  private isKeyword(word: string): boolean {
    const token = this.peek();
    return token.type === 'ident' && token.value.toUpperCase() === word;
  }

  parse(): IssueQuery {
    let where: QueryNode | null = null;
    if (!this.atEnd() && !this.isKeyword('ORDER')) {
      where = this.parseOr();
    }
    const orderBy = this.parseOrderBy();
    const trailing = this.peek();
    if (trailing.type !== 'eof') {
      throw new QueryParseError(`Unexpected ${JSON.stringify(trailing.value)}`, trailing.pos);
    }
    return { where, orderBy };
  }

  private atEnd(): boolean {
    return this.peek().type === 'eof';
  }

  private parseOr(): QueryNode {
    const nodes: QueryNode[] = [this.parseAnd()];
    while (this.isKeyword('OR')) {
      this.next();
      nodes.push(this.parseAnd());
    }
    return nodes.length === 1 ? nodes[0]! : { op: 'or', nodes };
  }

  private parseAnd(): QueryNode {
    const nodes: QueryNode[] = [this.parseUnary()];
    while (this.isKeyword('AND')) {
      this.next();
      nodes.push(this.parseUnary());
    }
    return nodes.length === 1 ? nodes[0]! : { op: 'and', nodes };
  }

  private parseUnary(): QueryNode {
    if (this.isKeyword('NOT')) {
      this.next();
      return { op: 'not', node: this.parseUnary() };
    }
    if (this.peek().type === 'lparen') {
      this.next();
      const node = this.parseOr();
      const close = this.next();
      if (close.type !== 'rparen') throw new QueryParseError('Expected )', close.pos);
      return node;
    }
    return this.parseComparison();
  }

  private parseComparison(): QueryNode {
    const fieldToken = this.next();
    if (fieldToken.type !== 'ident') {
      throw new QueryParseError(`Expected a field name, got ${JSON.stringify(fieldToken.value)}`, fieldToken.pos);
    }
    const field = normaliseField(fieldToken.value);
    if (!field) {
      throw new QueryParseError(
        `Unknown field ${JSON.stringify(fieldToken.value)}. Known fields: ${QUERY_FIELDS.join(', ')}`,
        fieldToken.pos,
      );
    }

    const comparator = this.parseComparator();
    const value = this.parseValue(comparator);
    return { op: 'cmp', field, comparator, value };
  }

  private parseComparator(): Comparator {
    const token = this.next();
    if (token.type === 'op') {
      const op = token.value as Comparator;
      if ((COMPARATORS as readonly string[]).includes(op)) return op;
      throw new QueryParseError(`Unknown operator ${JSON.stringify(token.value)}`, token.pos);
    }
    if (token.type === 'ident') {
      const word = token.value.toUpperCase();
      if (word === 'IN') return 'in';
      if (word === 'IS') {
        if (this.isKeyword('NOT')) {
          this.next();
          return '!=';
        }
        return '=';
      }
      if (word === 'NOT') {
        const after = this.next();
        if (after.type === 'ident' && after.value.toUpperCase() === 'IN') return 'not in';
        throw new QueryParseError('Expected IN after NOT', after.pos);
      }
      if (word === 'CONTAINS') return '~';
    }
    throw new QueryParseError(`Expected an operator, got ${JSON.stringify(token.value)}`, token.pos);
  }

  private parseValue(comparator: Comparator): QueryValue {
    if (comparator === 'in' || comparator === 'not in') {
      const open = this.next();
      if (open.type !== 'lparen') throw new QueryParseError('Expected ( after IN', open.pos);
      const values: QueryLiteral[] = [];
      if (this.peek().type !== 'rparen') {
        for (;;) {
          values.push(this.parseLiteral());
          if (this.peek().type === 'comma') {
            this.next();
            continue;
          }
          break;
        }
      }
      const close = this.next();
      if (close.type !== 'rparen') throw new QueryParseError('Expected ) to close IN list', close.pos);
      return { kind: 'list', values };
    }

    const token = this.peek();
    if (token.type === 'ident' && FUNCTIONS.has(token.value) && this.tokens[this.index + 1]?.type === 'lparen') {
      this.next();
      this.next();
      const close = this.next();
      if (close.type !== 'rparen') throw new QueryParseError('Expected ) after function call', close.pos);
      return { kind: 'function', name: token.value as 'currentUser' };
    }

    return { kind: 'literal', value: this.parseLiteral() };
  }

  private parseLiteral(): QueryLiteral {
    const token = this.next();
    if (token.type === 'string') return token.value;
    if (token.type === 'number') return Number(token.value);
    if (token.type === 'ident') {
      const lower = token.value.toLowerCase();
      if (lower === 'true') return true;
      if (lower === 'false') return false;
      if (lower === 'null' || lower === 'empty' || lower === 'none') return null;
      return token.value;
    }
    throw new QueryParseError(`Expected a value, got ${JSON.stringify(token.value)}`, token.pos);
  }

  private parseOrderBy(): OrderBy[] {
    if (!this.isKeyword('ORDER')) return [];
    this.next();
    if (!this.isKeyword('BY')) {
      const token = this.peek();
      throw new QueryParseError('Expected BY after ORDER', token.pos);
    }
    this.next();

    const out: OrderBy[] = [];
    for (;;) {
      const token = this.next();
      if (token.type !== 'ident') throw new QueryParseError('Expected a field to order by', token.pos);
      const field = normaliseField(token.value);
      if (!field) throw new QueryParseError(`Unknown field ${JSON.stringify(token.value)}`, token.pos);

      let direction: 'asc' | 'desc' = 'asc';
      if (this.isKeyword('ASC')) {
        this.next();
      } else if (this.isKeyword('DESC')) {
        this.next();
        direction = 'desc';
      }
      out.push({ field, direction });

      if (this.peek().type === 'comma') {
        this.next();
        continue;
      }
      break;
    }
    return out;
  }
}

function normaliseField(raw: string): QueryField | null {
  const lower = raw.toLowerCase();
  if (FIELD_SET.has(lower)) return lower as QueryField;
  const canonical = QUERY_FIELDS.find((f) => f.toLowerCase() === lower);
  if (canonical) return canonical;
  const alias = FIELD_ALIASES[lower.replace(/[_.]/g, '')];
  return alias ?? null;
}

export function parseQuery(input: string): IssueQuery {
  const trimmed = input.trim();
  if (trimmed.length === 0) return { where: null, orderBy: [] };
  return new Parser(tokenize(trimmed)).parse();
}

/** Best-effort parse for live editing: returns the error rather than throwing. */
export function tryParseQuery(input: string): { query: IssueQuery } | { error: QueryParseError } {
  try {
    return { query: parseQuery(input) };
  } catch (error) {
    if (error instanceof QueryParseError) return { error };
    return { error: new QueryParseError(String(error), 0) };
  }
}

// ---------------------------------------------------------------------------
// Serializer — chips render back to text, so the two views stay in sync
// ---------------------------------------------------------------------------

function quote(value: QueryLiteral): string {
  if (value === null) return 'EMPTY';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function serializeValue(value: QueryValue): string {
  if (value.kind === 'literal') return quote(value.value);
  if (value.kind === 'function') return `${value.name}()`;
  return `(${value.values.map(quote).join(', ')})`;
}

export function serializeNode(node: QueryNode): string {
  switch (node.op) {
    case 'cmp': {
      const comparator = node.comparator === 'in' ? 'IN' : node.comparator === 'not in' ? 'NOT IN' : node.comparator;
      return `${node.field} ${comparator} ${serializeValue(node.value)}`;
    }
    case 'not':
      return `NOT (${serializeNode(node.node)})`;
    case 'and':
      return node.nodes.map((n) => (n.op === 'or' ? `(${serializeNode(n)})` : serializeNode(n))).join(' AND ');
    case 'or':
      return node.nodes.map((n) => (n.op === 'and' ? `(${serializeNode(n)})` : serializeNode(n))).join(' OR ');
  }
}

export function serializeQuery(query: IssueQuery): string {
  const parts: string[] = [];
  if (query.where) parts.push(serializeNode(query.where));
  if (query.orderBy.length > 0) {
    parts.push(
      `ORDER BY ${query.orderBy.map((o) => `${o.field} ${o.direction.toUpperCase()}`).join(', ')}`,
    );
  }
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Chip <-> query conversion
// ---------------------------------------------------------------------------

/** A chip is exactly one comparison node — that is what keeps the two views in sync. */
export type FilterChip = Extract<QueryNode, { op: 'cmp' }>;

/** Flattens a top-level AND of comparisons into chips. Returns null when too complex. */
export function queryToChips(query: IssueQuery): FilterChip[] | null {
  if (!query.where) return [];
  const node = query.where;
  if (node.op === 'cmp') return [node];
  if (node.op !== 'and') return null;
  const chips: FilterChip[] = [];
  for (const child of node.nodes) {
    if (child.op !== 'cmp') return null;
    chips.push(child);
  }
  return chips;
}

export function chipsToQuery(chips: readonly FilterChip[], orderBy: OrderBy[] = []): IssueQuery {
  if (chips.length === 0) return { where: null, orderBy };
  if (chips.length === 1) return { where: { ...chips[0]! }, orderBy };
  return { where: { op: 'and', nodes: chips.map((chip) => ({ ...chip })) }, orderBy };
}
