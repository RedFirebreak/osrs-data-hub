/**
 * GET /api/v1/events/stream (D-145): events pushed as they are committed, with the feed's key,
 * access and shape; no replay of what came before; a revoked key ends the stream on its heartbeat;
 * at most STREAM_MAX_PER_KEY streams per key.
 */
import { ensureLiveListener, getLiveHub, revokeApiKey } from '@hub/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setApiLimitsForTests } from '@/lib/api-v1/with-api-key';
import { readUntil, withTestDb, type WebTestContext } from '@/lib/test-utils';
import {
  GET,
  STREAM_HEARTBEAT_MS,
  STREAM_MAX_PER_KEY,
  STREAM_RETRY_AFTER_SECONDS,
} from './events/stream/route';
import {
  fixture,
  freshLimits,
  ingest,
  makeKey,
  seedWorld,
  settleEvents,
  type TestKey,
  type World,
} from './test-support';

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  connection: () => Promise.resolve(),
}));

let ctx: WebTestContext;
let world: World;
let ownerKey: TestKey;
const open: AbortController[] = [];

beforeAll(async () => {
  ctx = await withTestDb({ label: 'v1stream' });
  world = await seedWorld(ctx);
  await settleEvents(ctx);
  ownerKey = await makeKey(ctx, world.ownerId);
});
beforeEach(() => {
  freshLimits();
});
afterEach(() => {
  for (const c of open.splice(0)) c.abort();
});
afterAll(async () => {
  setApiLimitsForTests();
  await ctx.cleanup();
});

function request(key: string, query = '') {
  const abort = new AbortController();
  open.push(abort);
  return {
    abort,
    req: ctx.request(`/api/v1/events/stream${query}`, {
      headers: { authorization: `Bearer ${key}`, 'x-forwarded-for': '192.0.2.10' },
      sameOrigin: false,
      signal: abort.signal,
    }),
  };
}

async function openStream(key: string, query = '') {
  const { req, abort } = request(key, query);
  const res = await GET(req);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.getReader();
  await readUntil(reader, (t) => t.includes(': connected'));
  return { reader, abort };
}

function eventsIn(text: string): { type: string; id: string; account: { name: string } }[] {
  return [...text.matchAll(/event: event\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]!));
}

/** Loot for Alpha Main, now. */
async function loot(): Promise<string> {
  const body = fixture('snapshot-normal', { hash: world.main.hash, name: world.main.name });
  body.events = fixture('event-loot').events ?? [];
  await ingest(world.device.token, body);
  return String((body.events[0] as { eventId: string }).eventId);
}

describe('GET /api/v1/events/stream', () => {
  it('401 without a key, 404 for an account the key cannot read', async () => {
    const res = await GET(ctx.request('/api/v1/events/stream', { sameOrigin: false }));
    expect(res.status).toBe(401);
    const { req } = request(ownerKey.key, '?accounts=Zz9Zz9Zz9Zz9');
    expect((await GET(req)).status).toBe(404);
  });

  it('pushes a new event at once, as on /events, and nothing from before', async () => {
    await vi.waitFor(() => expect(ensureLiveListener().connected()).toBe(true), { timeout: 5_000 });
    const { reader } = await openStream(ownerKey.key);
    const eventId = await loot();
    const text = await readUntil(reader, (t) => t.includes(eventId), 5_000);
    const sent = eventsIn(text);
    // The seeded loot (settled, from before the stream) is not sent again.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.type).toBe('loot');
    expect(sent[0]!.account.name).toBe(world.main.name);
    expect(text).toContain('"occurred_at"');
  });

  it('sends each event once, also when it is read again before it settled', async () => {
    const { reader } = await openStream(ownerKey.key);
    const first = await loot();
    const second = await loot();
    const text = await readUntil(reader, (t) => t.includes(first) && t.includes(second), 5_000);
    // Wake it again: nothing new.
    getLiveHub().onReconnect();
    await new Promise((r) => setTimeout(r, 300));
    const more = await readUntil(reader, () => true, 1_000).catch(() => '');
    const all = eventsIn(text + more).map((e) => JSON.stringify(e));
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(2);
  });

  it('filters by type', async () => {
    const { reader } = await openStream(ownerKey.key, '?types=level_up');
    const eventId = await loot();
    const levels = fixture('snapshot-normal', { hash: world.main.hash, name: world.main.name });
    levels.events = fixture('event-levelup-multi').events ?? [];
    await ingest(world.device.token, levels);
    const text = await readUntil(reader, (t) => t.includes('"level_up"'), 5_000);
    expect(text).not.toContain(eventId);
  });

  it('reaches 100 open streams within a few seconds (a clan of 75 with Home Assistant)', async () => {
    const streams: Awaited<ReturnType<typeof openStream>>[] = [];
    for (let k = 0; streams.length < 100; k++) {
      // A member each, with their own key: the main shares events with the guild (D-96).
      const userId = await ctx.seedUser({ name: `Member ${k}` });
      const key = await makeKey(ctx, userId, { name: 'Home Assistant' });
      for (let i = 0; i < STREAM_MAX_PER_KEY && streams.length < 100; i++) {
        streams.push(await openStream(key.key));
      }
    }
    const started = Date.now();
    const eventId = await loot();
    await Promise.all(streams.map((s) => readUntil(s.reader, (t) => t.includes(eventId), 10_000)));
    const took = Date.now() - started;
    console.info(`events stream: 100 streams got the event in ${took} ms`);
    // The test database pool has 5 connections; production has 10.
    expect(took).toBeLessThan(5_000);
  }, 60_000);

  it(`answers a stream past ${STREAM_MAX_PER_KEY} per key with 429`, async () => {
    const key = await makeKey(ctx, world.ownerId, { name: 'cap' });
    for (let i = 0; i < STREAM_MAX_PER_KEY; i++) await openStream(key.key);
    const { req } = request(key.key);
    const res = await GET(req);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe(String(STREAM_RETRY_AFTER_SECONDS));
  });

  it('ends with `unauthorized` on the heartbeat after the key was revoked', async () => {
    const key = await makeKey(ctx, world.ownerId, { name: 'revoke me' });
    const beats: (() => void)[] = [];
    const realSetInterval = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      if (ms === STREAM_HEARTBEAT_MS) {
        beats.push(fn);
        return realSetInterval(() => {}, 1 << 30);
      }
      return realSetInterval(fn, ms);
    }) as typeof setInterval);
    let reader: ReadableStreamDefaultReader<Uint8Array>;
    try {
      ({ reader } = await openStream(key.key));
    } finally {
      spy.mockRestore();
    }
    expect(beats).toHaveLength(1);
    beats[0]!();
    await readUntil(reader, (t) => t.includes(': ping'));
    await revokeApiKey(ctx.t.db, { userId: world.ownerId, keyId: key.info.id });
    beats[0]!();
    const text = await readUntil(reader, (t) => t.includes('event: unauthorized'));
    expect(text).toContain('event: unauthorized');
    const end = await reader.read();
    expect(end.done).toBe(true);
  });
});
