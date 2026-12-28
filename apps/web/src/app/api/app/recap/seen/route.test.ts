/** POST /api/app/recap/seen (D-148): remembers per user and year that the recap was offered or played. */
import { recapYear } from '@hub/core';
import { getRecapSeen, getUserSettings, markRecapSeen, updateUserSettings } from '@hub/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTestDb, type WebTestContext } from '@/lib/test-utils';
import { POST } from './route';

let ctx: WebTestContext;
beforeAll(async () => {
  ctx = await withTestDb({ label: 'recapseen' });
});
afterAll(() => ctx.cleanup());

const YEAR = recapYear(new Date(), 'UTC');

function post(cookie: string | undefined, json: unknown, sameOrigin = true) {
  return POST(ctx.request('/api/app/recap/seen', { method: 'POST', cookie, json, sameOrigin }));
}

describe('POST /api/app/recap/seen', () => {
  it('remembers each step for this year, for this user, and keeps the other settings', async () => {
    const userId = await ctx.seedUser();
    const other = await ctx.seedUser();
    const cookie = await ctx.signIn(userId);
    const { db } = ctx.t;
    await updateUserSettings(db, userId, { toastMinLootValue: 7 });
    expect(await getRecapSeen(db, userId, YEAR)).toEqual({ offered: false, played: false });

    expect((await post(cookie, { step: 'offered' })).status).toBe(204);
    expect(await getRecapSeen(db, userId, YEAR)).toEqual({ offered: true, played: false });
    expect((await post(cookie, { step: 'played' })).status).toBe(204);
    expect(await getRecapSeen(db, userId, YEAR)).toEqual({ offered: true, played: true });

    expect(await getRecapSeen(db, userId, YEAR + 1)).toEqual({ offered: false, played: false });
    expect(await getRecapSeen(db, other, YEAR)).toEqual({ offered: false, played: false });
    expect((await getUserSettings(db, userId)).toast.minLootValue).toBe(7);
  });

  it('never goes back to an earlier year', async () => {
    const userId = await ctx.seedUser();
    await markRecapSeen(ctx.t.db, userId, 'played', 2030);
    await markRecapSeen(ctx.t.db, userId, 'played', 2029);
    expect((await getRecapSeen(ctx.t.db, userId, 2030)).played).toBe(true);
  });

  it('refuses a signed-out caller, another origin and an unknown step', async () => {
    const cookie = await ctx.signIn(await ctx.seedUser());
    expect((await post(undefined, { step: 'offered' })).status).toBe(401);
    expect((await post(cookie, { step: 'offered' }, false)).status).toBe(403);
    expect((await post(cookie, { step: 'shared' })).status).toBe(400);
  });
});
