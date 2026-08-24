import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { ROUTES } from '../contract.js';
import { buildDocument, renderYaml } from '../scripts/emit-openapi.js';

/**
 * The frozen contract (§14.10).
 *
 * `contracts/openapi.yaml` is what phase two is generated from, so the thing worth
 * guarding is not its prose but that it still says what the code does. These tests hold
 * the route table and the document together; `e2e/contract.spec.ts` holds the document
 * and a running server together.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const documentPath = path.resolve(here, '../../../../contracts/openapi.yaml');

const onDisk = () => readFileSync(documentPath, 'utf8').replace(/\r\n/g, '\n');

describe('the checked-in document', () => {
  it('is exactly what the route table emits', () => {
    // If this fails, run `npm run contracts:emit` — do not edit the YAML by hand.
    expect(onDisk()).toBe(renderYaml());
  });

  it('is YAML a generator can read, and says the same thing after a round trip', () => {
    // The emitter writes YAML by hand rather than pulling a serializer into a package
    // that ships to the browser, so the thing worth proving is that what it writes
    // survives being parsed back — quoting, block scalars, the em dashes and all.
    expect(load(onDisk())).toEqual(buildDocument());
  });

  it('references components by name only, which is all a generator can follow', () => {
    const document = buildDocument();
    const schemas = ((document.components as Record<string, unknown>).schemas ?? {}) as Record<
      string,
      unknown
    >;

    const referenced = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string') {
          const name = value.replace('#/components/schemas/', '');
          expect(schemas, `dangling $ref ${value}`).toHaveProperty([name]);
          referenced.add(name);
        }
        walk(value);
      }
    };
    walk(document);

    // And nothing is named that nobody uses: an unreferenced schema is a leftover.
    const orphans = Object.keys(schemas).filter((name) => !referenced.has(name));
    expect(orphans).toEqual([]);
  });

  it('keeps the query language recursive instead of flattening it to anything at all', () => {
    // The regression this guards: inlined, `QueryNode` — which contains `QueryNode` —
    // was silently emitted as `{}`, so the document claimed a saved filter's `where`
    // could be any shape whatsoever. It has to be a named schema that refers to itself.
    const schemas = (buildDocument().components as { schemas: Record<string, unknown> }).schemas;
    expect(schemas).toHaveProperty('QueryNode');
    expect(JSON.stringify(schemas.QueryNode)).toContain('#/components/schemas/QueryNode');
    expect(JSON.stringify(schemas.IssueQuery)).toContain('#/components/schemas/QueryNode');
    // And the route that carries a query reaches it by name rather than inlining a copy.
    expect(JSON.stringify(schemas.createFilterRequest)).toContain('#/components/schemas/IssueQuery');
  });
});

describe('the route table', () => {
  const document = buildDocument();
  const paths = document.paths as Record<string, Record<string, { operationId: string }>>;

  it('covers every operation exactly once', () => {
    const operations = Object.values(paths).flatMap((methods) => Object.values(methods));
    expect(operations).toHaveLength(ROUTES.length);

    const ids = operations.map((operation) => operation.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('documents the tenant rule and the concurrency contract where a reader will find them', () => {
    const description = (document.info as { description: string }).description;
    expect(description).toContain('{ data, meta }');
    expect(description).toContain('409');
    expect(description).toContain('410');
    // The one rule the whole multi-tenant design rests on.
    expect(description).toMatch(/tenant is resolved from the session token/i);
  });

  it('offers both implementations as servers, which is the point of freezing it', () => {
    const servers = document.servers as { url: string }[];
    expect(servers.map((server) => server.url)).toEqual([
      '/api/v1',
      'http://localhost:8080/api/v1',
    ]);
  });

  it('requires a session everywhere except the calls that come before one', () => {
    const anonymous = ROUTES.filter((route) => !route.auth).map((route) => route.path);
    expect(anonymous.sort()).toEqual([
      '/auth/accept-invite',
      '/auth/login',
      '/auth/logout',
      '/auth/refresh',
    ]);
  });

  it('gives every authenticated operation a 401 and every operation a 500', () => {
    for (const [route, operation] of ROUTES.map(
      (route) => [route, paths[route.path]![route.method]!] as const,
    )) {
      const statuses = Object.keys((operation as unknown as { responses: object }).responses);
      expect(statuses, `${route.operationId} 500`).toContain('500');
      if (route.auth) expect(statuses, `${route.operationId} 401`).toContain('401');
    }
  });

  it('promises 409 and 410 on exactly the operations that carry an updated_at', () => {
    const concurrent = ROUTES.filter((route) => (route.errors ?? []).includes(409));
    expect(concurrent.map((route) => route.operationId).sort()).toEqual([
      // Not a lost update: a role somebody still holds is a conflict of a different kind,
      // and it answers 409 with the reassignment the caller has to make first.
      'deleteRole',
      'rankIssue',
      'transitionIssue',
      'updateIssue',
    ]);

    // Rank is a move, not an edit: it collides, but it cannot be aimed at a row the
    // caller was holding open, so it does not promise 410.
    const gone = ROUTES.filter((route) => (route.errors ?? []).includes(410));
    expect(gone.map((route) => route.operationId).sort()).toEqual(['transitionIssue', 'updateIssue']);
  });

  it('describes every operation, because the document is also the handover', () => {
    for (const route of ROUTES) {
      expect(route.summary.length, route.operationId).toBeGreaterThan(20);
      expect(route.summary.endsWith('.'), `${route.operationId} summary punctuation`).toBe(true);
    }
  });
});
