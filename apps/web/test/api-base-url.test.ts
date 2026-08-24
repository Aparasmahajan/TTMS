import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * §14.10 asks that repointing the front end at the phase-two Java service be a change to
 * exactly one environment variable, and the brief names it `API_BASE_URL`. A value the
 * browser reads has to be inlined under a `NEXT_PUBLIC_` name, so `next.config.mjs`
 * reconciles the two. That reconciliation is a single expression in a config file nothing
 * else imports, which is exactly the kind of thing that gets deleted in a tidy-up — so it
 * is pinned here (pending §4.4).
 */

const CONFIG = '../next.config.mjs';

async function baseUrlFor(env: Record<string, string | undefined>): Promise<unknown> {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const loaded = (await import(CONFIG)) as { default: { env?: Record<string, string> } };
  return loaded.default.env?.NEXT_PUBLIC_API_BASE_URL;
}

const saved = {
  API_BASE_URL: process.env.API_BASE_URL,
  NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
};

beforeEach(() => {
  delete process.env.API_BASE_URL;
  delete process.env.NEXT_PUBLIC_API_BASE_URL;
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('the one variable the front end changes', () => {
  it('defaults to the route handlers in this repo', async () => {
    await expect(baseUrlFor({})).resolves.toBe('/api/v1');
  });

  it('takes API_BASE_URL, which is the name the brief and the contract use', async () => {
    await expect(baseUrlFor({ API_BASE_URL: 'https://api.example.test/v1' })).resolves.toBe(
      'https://api.example.test/v1',
    );
  });

  it('still accepts the NEXT_PUBLIC_ alias, so an existing deployment does not break', async () => {
    await expect(baseUrlFor({ NEXT_PUBLIC_API_BASE_URL: 'http://127.0.0.1:4010' })).resolves.toBe(
      'http://127.0.0.1:4010',
    );
  });

  it('prefers API_BASE_URL when both are set, rather than picking silently', async () => {
    await expect(
      baseUrlFor({ API_BASE_URL: 'http://java.test/v1', NEXT_PUBLIC_API_BASE_URL: 'http://stale.test/v1' }),
    ).resolves.toBe('http://java.test/v1');
  });

  it('is the value the client actually reads', async () => {
    // `api.ts` reads `process.env.NEXT_PUBLIC_API_BASE_URL`, which is the key the config
    // above writes. If either end is renamed, these two stop agreeing.
    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../lib/client/api.ts', import.meta.url), 'utf8'),
    );
    expect(source).toContain('process.env.NEXT_PUBLIC_API_BASE_URL');
  });
});
