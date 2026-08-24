import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROUTES, type HttpMethod } from '@ttms/shared';

/**
 * The route table against the implementation that answers it (§2, §3.6).
 *
 * `contracts/openapi.yaml` is generated from `ROUTES`, so the document can only be as
 * true as that table is. This is the cheap half of keeping it true: the handlers on disk
 * are the surface a client actually reaches, and this fails if the two drift in either
 * direction — a handler nobody documented, or a documented operation nobody implements.
 *
 * The expensive half is `e2e/contract.spec.ts`, which validates the *answers* against
 * the schemas. This one needs no server, so it runs on every commit.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const API_ROOT = path.resolve(here, '../app/api/v1');

const HANDLER_EXPORTS: Record<string, HttpMethod> = {
  GET: 'get',
  POST: 'post',
  PATCH: 'patch',
  PUT: 'put',
  DELETE: 'delete',
};

interface Handler {
  method: HttpMethod;
  path: string;
  file: string;
}

/** `.../issues/[idOrKey]/route.ts` → `/issues/{idOrKey}`, which is how §11 writes it. */
function toContractPath(file: string): string {
  const relative = path.relative(API_ROOT, path.dirname(file)).split(path.sep).join('/');
  return `/${relative}`.replace(/\[(\w+)\]/g, '{$1}');
}

function collect(directory: string): Handler[] {
  const out: Handler[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      out.push(...collect(full));
      continue;
    }
    if (entry.name !== 'route.ts') continue;

    const source = readFileSync(full, 'utf8');
    for (const [exported, method] of Object.entries(HANDLER_EXPORTS)) {
      // `export const GET = ...` and `export async function GET(` both count.
      const declared = new RegExp(`export\\s+(?:const|async\\s+function|function)\\s+${exported}\\b`);
      if (declared.test(source)) out.push({ method, path: toContractPath(full), file: full });
    }
  }
  return out;
}

const handlers = collect(API_ROOT);
const key = (entry: { method: HttpMethod; path: string }) =>
  `${entry.method.toUpperCase()} ${entry.path}`;

// ---------------------------------------------------------------------------
// The third direction: what the client actually asks for
// ---------------------------------------------------------------------------

const CLIENT_ROOT = path.resolve(here, '..');
const CLIENT_CALLS: Record<string, HttpMethod> = {
  apiGet: 'get',
  apiGetWithMeta: 'get',
  apiPost: 'post',
  apiPatch: 'patch',
  apiPut: 'put',
  apiDelete: 'delete',
};

/**
 * Reads the string literal starting at `source[start]`, turning every `${…}` into
 * `{param}` — nested templates and ternaries included, which is why this is a scanner
 * and not a regular expression.
 */
function readLiteral(source: string, start: number): string | null {
  const quote = source[start];
  if (quote !== '`' && quote !== "'" && quote !== '"') return null;

  let out = '';
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index]!;
    if (character === '\\') {
      index += 1;
      continue;
    }
    if (character === quote) return out;
    if (quote === '`' && character === '$' && source[index + 1] === '{') {
      let depth = 1;
      index += 2;
      while (index < source.length && depth > 0) {
        if (source[index] === '{') depth += 1;
        if (source[index] === '}') depth -= 1;
        index += 1;
      }
      index -= 1;
      out += '{param}';
      continue;
    }
    out += character;
  }
  return null;
}

interface ClientCall {
  method: HttpMethod;
  path: string;
  file: string;
}

function scanClientCalls(directory: string, out: ClientCall[] = []): ClientCall[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      scanClientCalls(full, out);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;

    const source = readFileSync(full, 'utf8');
    const call = /\b(apiGet|apiGetWithMeta|apiPost|apiPatch|apiPut|apiDelete)\s*(?:<[\s\S]*?>)?\s*\(\s*/g;
    let match: RegExpExecArray | null;
    while ((match = call.exec(source))) {
      const literal = readLiteral(source, match.index + match[0].length);
      // A path assembled elsewhere and passed in as a variable cannot be checked here.
      if (literal === null || !literal.startsWith('/')) continue;
      out.push({
        method: CLIENT_CALLS[match[1]!]!,
        // A trailing `${sprint ? '?sprintId=…' : ''}` is a query string, not a segment,
        // so neighbouring placeholders collapse into the one they interpolate.
        path: literal.split('?')[0]!.replace(/(\{param\})+/g, '{param}').replace(/\/$/, ''),
        file: full,
      });
    }
  }
  return out;
}

const clientCalls = scanClientCalls(CLIENT_ROOT);

/** `/issues/{idOrKey}` and a client's `/issues/{param}` are the same route. */
const shape = (entry: { method: HttpMethod; path: string }) =>
  `${entry.method.toUpperCase()} ${entry.path.replace(/\{\w+\}/g, '{param}')}`;

describe('the documented surface and the handlers that serve it', () => {
  it('finds handlers at all, so a broken walk cannot pass as agreement', () => {
    expect(handlers.length).toBeGreaterThan(50);
  });

  it('documents every handler that exists', () => {
    const documented = new Set(ROUTES.map(key));
    const undocumented = handlers.filter((handler) => !documented.has(key(handler))).map(key);
    expect(undocumented, 'add these to ROUTES in packages/shared/src/contract.ts').toEqual([]);
  });

  it('implements every operation it documents', () => {
    const implemented = new Set(handlers.map(key));
    const missing = ROUTES.filter((route) => !implemented.has(key(route))).map(key);
    expect(missing, 'these are in ROUTES but no route.ts answers them').toEqual([]);
  });

  it('answers every call the client makes', () => {
    // The direction the other two miss, and the one that fails silently in the browser:
    // the Organisation screen called PATCH /admin/tenant for two milestones and got a
    // 404, because a screen can ask for a route that was never written.
    const documented = new Set(ROUTES.map(shape));
    const unanswered = clientCalls
      .filter((entry) => !documented.has(shape(entry)))
      .map((entry) => `${shape(entry)} — ${path.relative(CLIENT_ROOT, entry.file)}`);
    expect([...new Set(unanswered)].sort()).toEqual([]);
  });

  it('finds client calls at all, so a broken scan cannot pass as agreement', () => {
    expect(clientCalls.length).toBeGreaterThan(30);
  });

  it('names path parameters the same way in both places', () => {
    // A handler folder called [issueId] against a documented {idOrKey} would pass the
    // two checks above only if both were wrong in the same way; this states it directly.
    for (const route of ROUTES) {
      const declared = [...route.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
      const handler = handlers.find((candidate) => key(candidate) === key(route));
      const folders = [...(handler?.path ?? '').matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
      expect(folders, route.operationId).toEqual(declared);
    }
  });
});
