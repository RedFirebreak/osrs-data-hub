/**
 * Remembers that the signed-in user was offered this year's recap on Home, or played it (D-148), so
 * the popup comes once per year whatever device they use.
 *
 * POST `{ step: 'offered' | 'played' }` → 204. The year is the hub's own (recapYear), not the
 * client's. Session auth (401) after the Origin check (D-36).
 */
import { recapYear } from '@hub/core';
import { getDb } from '@hub/db';
import { RECAP_STEPS, getUserSettings, markRecapSeen } from '@hub/server';
import { z } from 'zod';
import { assertSameOrigin, handleApi, readJson } from '@/lib/http';
import { requireApiUser } from '@/lib/session';

const Body = z.strictObject({ step: z.enum(RECAP_STEPS) });

export async function POST(request: Request): Promise<Response> {
  return handleApi(async () => {
    assertSameOrigin(request);
    const { user } = await requireApiUser(request);
    const { step } = Body.parse(await readJson(request));
    const { db } = getDb();
    const { timezone } = await getUserSettings(db, user.id);
    await markRecapSeen(db, user.id, step, recapYear(new Date(), timezone));
    return new Response(null, { status: 204 });
  });
}
