/**
 * The recap's images (D-147): GET /api/app/accounts/[publicId]/recap/[card]. A real PNG for the
 * owner, also when the icon CDN is down; 401 signed out; 404 for everybody else, an unknown card or
 * year, and a card without data; and a name the font can't draw never reaches Google Fonts.
 */
import { randomUUID } from 'node:crypto';
import { accountLinks, osrsAccounts, playSessions } from '@hub/db';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { withTestDb, type WebTestContext } from '@/lib/test-utils';
import { GET } from './[card]/route';

let ctx: WebTestContext;
let owner: string;
let ownerId: string;

beforeAll(async () => {
  ctx = await withTestDb({ label: 'recapimg' });
  ownerId = await ctx.seedUser();
  owner = await ctx.signIn(ownerId);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => ctx.cleanup());

async function seedPlayed(name: string): Promise<string> {
  const publicId = randomUUID().replace(/-/g, '').slice(0, 12);
  const firstSeen = new Date('2025-06-01T12:00:00Z');
  const [row] = await ctx.t.db
    .insert(osrsAccounts)
    .values({
      publicId,
      accountHash: randomUUID(),
      currentName: name,
      nameNormalized: name.toLowerCase(),
      ownerUserId: ownerId,
      firstSeen,
    })
    .returning({ id: osrsAccounts.id });
  await ctx.t.db
    .insert(accountLinks)
    .values({ accountId: row!.id, userId: ownerId, role: 'owner' });
  await ctx.t.db.insert(playSessions).values({
    accountId: row!.id,
    startedAt: new Date('2025-06-02T18:00:00Z'),
    lastSeenAt: new Date('2025-06-02T20:00:00Z'),
    endedAt: new Date('2025-06-02T20:00:00Z'),
    endReason: 'logout',
    worlds: [302],
  });
  return publicId;
}

function get(publicId: string, card: string, opts: { cookie?: string; year?: string } = {}) {
  return GET(
    ctx.request(`/api/app/accounts/${publicId}/recap/${card}?year=${opts.year ?? '2025'}`, {
      cookie: opts.cookie,
    }),
    { params: Promise.resolve({ publicId, card }) },
  );
}

describe('GET /api/app/accounts/[publicId]/recap/[card]', () => {
  it('draws a card, without its pictures when the icon CDN is down, asking nobody else', async () => {
    const publicId = await seedPlayed('Mira \u{1f525}\u00a0火');
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith('data:')) return realFetch(url); // next/og loads its own wasm this way
      asked.push(url);
      return Promise.reject(new Error('down'));
    });
    const res = await get(publicId, 'year', { cookie: owner });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toContain('private');
    const png = Buffer.from(await res.arrayBuffer());
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1350]);
    expect(asked.length).toBeGreaterThan(0);
    for (const url of asked) expect(url).toMatch(/^https:\/\/icons\.scapekeeper\.com\//);
  });

  it('is private: 401 signed out, 404 for another member and for an admin', async () => {
    const publicId = await seedPlayed('Secret Mira');
    expect((await get(publicId, 'time')).status).toBe(401);
    const member = await ctx.signIn(await ctx.seedUser());
    expect((await get(publicId, 'time', { cookie: member })).status).toBe(404);
    const admin = await ctx.signIn(await ctx.seedUser({ isAdmin: true }));
    expect((await get(publicId, 'time', { cookie: admin })).status).toBe(404);
  });

  it('answers 404 for an unknown card or year, and a card with nothing on it', async () => {
    const publicId = await seedPlayed('Short Mira');
    for (const [card, year] of [
      ['bank', '2025'],
      ['year', 'x'],
      ['year', '2099'],
      ['boss', '2025'],
      ['year', '2024'],
    ] as const) {
      expect((await get(publicId, card, { cookie: owner, year })).status, `${card} ${year}`).toBe(
        404,
      );
    }
    expect((await get('%00', 'year', { cookie: owner })).status).toBe(404);
  });
});
