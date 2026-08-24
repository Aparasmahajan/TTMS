import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { z } from 'zod';
import { ERROR_CODES } from '../api.js';
import {
  AuditEntry,
  Comment,
  DefaultAssignee,
  Issue,
  IssueLink,
  IssueLinkType,
  IssuePriority,
  IssueType,
  IssueView,
  NotificationKind,
  Project,
  ProjectFeatures,
  Role,
  SavedFilter,
  Sprint,
  SprintState,
  Status,
  StatusCategory,
  Transition,
  User,
  UserStatus,
  isoDate,
  isoDateTime,
  uuid,
} from '../domain.js';
import { IssueQuerySchema, OrderBySchema, QueryNodeSchema, QueryValueSchema } from '../query.js';
import { NotificationView, ROUTES, type RouteDefinition } from '../contract.js';

/**
 * `npm run contracts:emit` — turns the route table into `contracts/openapi.yaml` (§14.10).
 *
 * The document is the artefact phase two is built from: the Java DTOs and controllers are
 * generated from it, and a Prism mock of it is what proves the front end does not care
 * which implementation answers. Generating it from the same schemas the routes validate
 * against is what stops it becoming fiction — and `contract.test.ts` fails if the
 * checked-in file drifts from the table.
 *
 * The YAML is written here rather than with a library: the shapes are small and regular,
 * and `@ttms/shared` ships to the browser, where one fewer dependency is worth more than
 * the generality.
 */

const OPENAPI_VERSION = '3.1.0';
const API_VERSION = '1.0.0';
const NL = '\n';

type Json = Record<string, unknown>;

/**
 * The schemas that get a name of their own in `components/schemas` rather than being
 * inlined at every use.
 *
 * Two reasons, and the second is not optional. A named `Issue` is what a generator turns
 * into an `Issue` DTO, instead of forty anonymous copies of the same object; and the
 * query language is **recursive** — `QueryNode` contains `QueryNode` — which cannot be
 * expressed inline at all. Inlined, the recursion was silently flattened to `any`, so the
 * document said a saved filter's `where` could be anything.
 */
const SHARED_SCHEMAS: Record<string, z.ZodTypeAny> = {
  // Entities.
  AuditEntry,
  Comment,
  Issue,
  IssueLink,
  IssueType,
  IssueView,
  // The notification list is the only place notifications are returned, and it returns
  // the view — the bare entity would be a name nothing uses.
  NotificationView,
  Project,
  Role,
  SavedFilter,
  Sprint,
  Status,
  Transition,
  User,
  // The query language, which is the recursive one.
  IssueQuery: IssueQuerySchema,
  OrderBy: OrderBySchema,
  QueryNode: QueryNodeSchema,
  QueryValue: QueryValueSchema,
  // Atoms and enumerations. Named because a generator turns a named enum into an enum
  // and an anonymous one into a bare string — and because naming them is what stops the
  // emitter pointing a $ref at some *other* schema's property when a shape repeats.
  DefaultAssignee,
  IsoDate: isoDate,
  IsoDateTime: isoDateTime,
  IssueLinkType,
  IssuePriority,
  NotificationKind,
  ProjectFeatures,
  SprintState,
  StatusCategory,
  Uuid: uuid,
  UserStatus,
};

/** Everything named during one `buildDocument()` run, keyed by component name. */
type Registry = Map<string, Json>;

function register(registry: Registry, name: string, body: Json): void {
  const existing = registry.get(name);
  if (existing && JSON.stringify(existing) !== JSON.stringify(body)) {
    throw new Error(`Two different schemas both want to be called ${name}.`);
  }
  registry.set(name, body);
}

/**
 * Emits `schema` into the registry under `name` and hands back a reference to it.
 * Anything it depends on that is in `SHARED_SCHEMAS` is emitted alongside it, by name.
 */
function namedSchema(registry: Registry, schema: z.ZodTypeAny, name: string): Json {
  const generated = zodToJsonSchema(schema, {
    name,
    target: 'jsonSchema2019-09',
    definitions: SHARED_SCHEMAS,
    // Refs are written as `#/components/schemas/<name>`, which is where they really live.
    basePath: ['#', 'components'],
    definitionPath: 'schemas',
    errorMessages: false,
  }) as Json;

  const definitions = (generated.schemas ?? {}) as Record<string, Json>;
  for (const [key, body] of Object.entries(definitions)) {
    const { $schema: _schema, ...rest } = body;
    register(registry, key, rest);
  }

  return { $ref: `#/components/schemas/${name}` };
}

/**
 * Replaces every `$ref` that points *inside* another schema —
 * `#/components/schemas/Issue/properties/summary`, which is what the generator emits when
 * one shape appears twice — with the thing it points at.
 *
 * Those pointers are legal JSON Schema and unreadable to most code generators, which
 * expect a `$ref` to name a component. References to a whole component are left alone:
 * they are the point of naming things, and `QueryNode` refers to itself, so inlining
 * those would not terminate.
 */
function inlineInnerRefs(registry: Registry, node: unknown): unknown {
  if (Array.isArray(node)) return node.map((entry) => inlineInnerRefs(registry, entry));
  if (!node || typeof node !== 'object') return node;

  const entries = Object.entries(node as Json);
  const ref = entries.length === 1 && entries[0]![0] === '$ref' ? String(entries[0]![1]) : null;
  const pointer = ref?.replace('#/components/schemas/', '').split('/') ?? [];

  if (pointer.length > 1) {
    let target: unknown = registry.get(pointer[0]!);
    for (const step of pointer.slice(1)) {
      if (!target || typeof target !== 'object') break;
      target = (target as Json)[step];
    }
    if (target === undefined) throw new Error(`Cannot resolve ${ref}.`);
    // Resolved bodies may themselves hold inner refs, so keep going.
    return inlineInnerRefs(registry, structuredClone(target));
  }

  return Object.fromEntries(entries.map(([key, value]) => [key, inlineInnerRefs(registry, value)]));
}

/** The expanded body of a named schema — for query parameters, which cannot be a $ref. */
function expand(registry: Registry, schema: z.ZodTypeAny, name: string): Json {
  namedSchema(registry, schema, name);
  const body = registry.get(name)!;
  registry.delete(name);
  return body;
}

function pathParameters(route: RouteDefinition): Json[] {
  return [...route.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    description:
      name === 'idOrKey' ? 'The issue id, or its key — OPS-12 — which is what people paste.' : undefined,
    schema: { type: 'string' },
  }));
}

function queryParameters(registry: Registry, route: RouteDefinition): Json[] {
  if (!route.query) return [];
  const json = expand(registry, route.query, `${route.operationId}Query`);
  const properties = (json.properties ?? {}) as Record<string, Json>;
  const required = new Set((json.required ?? []) as string[]);

  return Object.entries(properties).map(([name, schema]) => ({
    name,
    in: 'query',
    required: required.has(name),
    schema,
  }));
}

const ERROR_DESCRIPTIONS: Record<number, string> = {
  400: 'The request could not be read.',
  401: 'No session, or it has expired.',
  403: 'Authenticated, but not permitted. The message names the permission required.',
  404: 'No such row in this tenant.',
  409: 'The row changed since it was read. The body carries the current row and the colliding fields.',
  410: 'The row was deleted while the caller was holding it.',
  422: 'The request did not pass validation.',
  429: 'Too many writes in a short time.',
  500: 'Something went wrong on our side.',
  503: 'The workbook is open for writing elsewhere and cannot be written to.',
};

function responses(registry: Registry, route: RouteDefinition): Json {
  const success = route.successStatus ?? 200;
  const body = namedSchema(registry, route.response, `${route.operationId}Response`);

  const out: Json = {
    [String(success)]: {
      description:
        route.enveloped === false
          ? 'Success. A download: the body is the document itself, not the { data, meta } envelope.'
          : 'Success. Every response is enveloped as { data, meta }.',
      content: {
        'application/json': {
          schema:
            route.enveloped === false
              ? body
              : {
                  type: 'object',
                  required: ['data'],
                  properties: { data: body, meta: { $ref: '#/components/schemas/ResponseMeta' } },
                },
        },
      },
    },
  };

  const errors = new Set<number>(route.errors ?? []);
  if (route.auth) errors.add(401);
  errors.add(500);

  for (const status of [...errors].sort((a, b) => a - b)) {
    out[String(status)] = {
      description: ERROR_DESCRIPTIONS[status] ?? 'Error',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// YAML
// ---------------------------------------------------------------------------

function yaml(value: unknown, indent = 0): string {
  const pad = '  '.repeat(indent);

  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') return scalar(value, indent);

  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((entry) => {
      const rendered = yaml(entry, indent + 1);
      if (!rendered.startsWith(NL)) return `${pad}- ${rendered}`;
      // A mapping under a dash: hoist its first line onto the dash, so the file reads as
      // `- name: auth` rather than a bare dash with the mapping below it.
      const [first, ...rest] = rendered.slice(1).split(NL);
      return [`${pad}- ${first!.trimStart()}`, ...rest].join(NL);
    });
    return NL + items.join(NL);
  }

  const entries = Object.entries(value as Json).filter(([, entry]) => entry !== undefined);
  if (entries.length === 0) return '{}';

  const lines = entries.map(([key, entry]) => {
    const rendered = yaml(entry, indent + 1);
    return rendered.startsWith(NL)
      ? `${pad}${quoteKey(key)}:${rendered}`
      : `${pad}${quoteKey(key)}: ${rendered}`;
  });
  return NL + lines.join(NL);
}

function quoteKey(key: string): string {
  return /^[A-Za-z_][\w.-]*$/.test(key) ? key : JSON.stringify(key);
}

function scalar(value: string, indent = 0): string {
  if (value.includes(NL)) {
    // A literal block, every line indented one level deeper than the key holding it.
    const pad = '  '.repeat(indent + 1);
    const body = value
      .split(NL)
      .map((line) => (line.length > 0 ? `${pad}${line}` : ''))
      .join(NL);
    return `|-${NL}${body}`;
  }
  // Quote anything YAML would otherwise read as something other than a string. The
  // leading set is wider than it looks necessary: `=` alone is YAML's value tag and `<`
  // starts a merge key, and the query language's comparators are exactly those.
  const ambiguous = /^[\s>|*&!%@`{}[\],#'"=<?-]|[:#]\s|:$|^(true|false|null|~|-?\d+(\.\d+)?)$/i;
  if (value === '' || ambiguous.test(value)) return JSON.stringify(value);
  return value;
}

// ---------------------------------------------------------------------------

/**
 * The two schemas that are not derived from a route: the error body every failure shares
 * and the envelope's `meta`. Written by hand because they are the envelope itself.
 */
const ENVELOPE_SCHEMAS: Record<string, Json> = {
  ApiError: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', enum: [...ERROR_CODES] },
          message: { type: 'string' },
          details: {},
        },
      },
    },
  },
  ResponseMeta: {
    type: 'object',
    properties: {
      cursor: { type: ['string', 'null'] },
      nextCursor: { type: ['string', 'null'] },
      total: { type: 'integer', minimum: 0 },
      hasMore: { type: 'boolean' },
    },
  },
};

export function buildDocument(): Json {
  const paths: Json = {};
  const registry: Registry = new Map(Object.entries(ENVELOPE_SCHEMAS));

  for (const route of ROUTES) {
    const existing = (paths[route.path] ?? {}) as Json;
    const parameters = [...pathParameters(route), ...queryParameters(registry, route)];

    existing[route.method] = {
      operationId: route.operationId,
      summary: route.summary,
      tags: [route.tag],
      security: route.auth ? [{ bearerAuth: [] }, { sessionCookie: [] }] : [],
      parameters: parameters.length > 0 ? parameters : undefined,
      requestBody: route.request
        ? {
            required: true,
            content: {
              'application/json': {
                schema: namedSchema(registry, route.request, `${route.operationId}Request`),
              },
            },
          }
        : undefined,
      responses: responses(registry, route),
    };
    paths[route.path] = existing;
  }

  return {
    openapi: OPENAPI_VERSION,
    info: {
      title: 'TTMS API',
      version: API_VERSION,
      description: [
        'The HTTP contract for TTMS (§11).',
        '',
        'Generated from packages/shared/src/contract.ts by `npm run contracts:emit`. Do not edit',
        'by hand: the route table is the thing to change, and a test fails if this file drifts.',
        '',
        'Two rules hold across every operation. Every response is enveloped as { data, meta } or',
        '{ error: { code, message, details } }. The tenant is resolved from the session token and',
        'from nowhere else — no query parameter, header or body field can widen what a caller sees.',
        '',
        'Updates carry the updated_at the client read. A mismatch answers 409 with the current row,',
        'so nothing is silently overwritten; a row deleted underneath the caller answers 410.',
      ].join(NL),
    },
    servers: [
      { url: '/api/v1', description: 'The Next.js implementation (phase one).' },
      { url: 'http://localhost:8080/api/v1', description: 'The Spring Boot implementation (phase two).' },
    ],
    tags: [...new Set(ROUTES.map((route) => route.tag))].map((name) => ({ name })),
    paths: inlineInnerRefs(registry, paths) as Json,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'ttms_at' },
      },
      // Sorted by name, so the file only changes when the contract does.
      schemas: Object.fromEntries(
        [...registry.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([name, body]) => [name, inlineInnerRefs(registry, body)]),
      ) as Json,
    },
  };
}

export function renderYaml(): string {
  const header = [
    '# Generated by `npm run contracts:emit` from packages/shared/src/contract.ts.',
    '# Do not edit by hand — change the route table and re-emit.',
    '',
  ].join(NL);
  return `${header}${yaml(buildDocument()).trimStart()}${NL}`;
}

const isMain = process.argv[1] && /emit-openapi\.[tj]s$/.test(process.argv[1]);
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const target = path.resolve(here, '../../../../contracts/openapi.yaml');
  writeFileSync(target, renderYaml(), 'utf8');
  console.log(`Wrote ${target}`);
  console.log(`${ROUTES.length} operations across ${new Set(ROUTES.map((route) => route.path)).size} paths.`);
}
