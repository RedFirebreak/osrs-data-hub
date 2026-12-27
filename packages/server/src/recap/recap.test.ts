/**
 * The year recap (D-147): who gets one, what the year counts (and what it doesn't: before the
 * year, special worlds, another player's name), and which cards it has something for.
 */
import { activityScores, events, playSessions } from '@hub/db';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  refreshXpAggregates,
  seedAccount,
  seedEvent,
  seedUser,
  seedXp,
  skillMap,
  seedLatestState,
  type SeededAccount,
  type SeededUser,
} from '../accounts/test-support';
import { getYearRecap, recapCards } from './year';

const TZ = 'Europe/Amsterdam';
const NOW = new Date('2026-12-28T12:00:00Z');
const FIRST_SEEN = new Date('2026-10-01T17:40:00Z');
const YEAR = { year: 2026, now: NOW, timezone: TZ };

let t: TestDatabase;
let owner: SeededUser;
let friend: SeededUser;
let member: SeededUser;
let admin: SeededUser;
let mira: SeededAccount;
let empty: SeededAccount;

function loot(iso: string, value: number, item: string, extra: Record<string, unknown> = {}) {
  const {
    special = false,
    type = 'NPC',
    source = 'Zulrah',
  } = extra as {
    special?: boolean;
    type?: string;
    source?: string;
  };
  const top = { name: item, id: 12922, quantity: 1, gePrice: value };
  return seedEvent(t.db, mira.id, {
    type: 'loot',
    occurredAt: new Date(iso),
    valueGp: value,
    itemId: 12922,
    specialWorld: special,
    data: {
      type: 'loot',
      data: { items: [top], highestValueItem: top, type, source: { text: source } },
      eventId: iso,
      timestamp: 0,
    },
  });
}

function session(startedAt: string, endedAt: string) {
  return t.db.insert(playSessions).values({
    accountId: mira.id,
    startedAt: new Date(startedAt),
    lastSeenAt: new Date(endedAt),
    endedAt: new Date(endedAt),
    endReason: 'logout',
    worlds: [302],
  });
}

beforeAll(async () => {
  t = await createTestDatabase('recap');
  owner = await seedUser(t.db);
  friend = await seedUser(t.db);
  member = await seedUser(t.db);
  admin = await seedUser(t.db, { isAdmin: true });
  mira = await seedAccount(t.db, {
    owner: owner.id,
    contributors: [friend.id],
    name: 'Iron Mira',
    firstSeen: FIRST_SEEN,
  });
  empty = await seedAccount(t.db, { owner: owner.id, name: 'Unplayed', firstSeen: FIRST_SEEN });

  // Ranged 69 → 70 (737,627 XP) on two days, Hitpoints ahead of it on the second; Cooking is past 99.
  await seedXp(t.db, mira.id, [
    ['Ranged', '2026-10-01T18:00:00Z', 700_000],
    ['Hitpoints', '2026-10-01T18:00:00Z', 2_000_000],
    ['Cooking', '2026-10-01T18:00:00Z', 15_000_000],
    ['Ranged', '2026-10-02T18:00:00Z', 730_000],
    ['Ranged', '2026-10-05T18:00:00Z', 740_000],
    ['Hitpoints', '2026-10-05T18:00:00Z', 2_050_000],
    ['Cooking', '2026-10-06T22:30:00Z', 15_100_000], // 00:30 on the 7th in Amsterdam
  ]);
  await refreshXpAggregates(t.db);
  await seedLatestState(t.db, mira.id, {
    skills: skillMap({
      Ranged: [740_000, 70],
      Hitpoints: [2_050_000, 80],
      Cooking: [15_100_000, 99],
    }),
    skillsUpdatedAt: NOW,
    lastSeen: NOW,
  });

  await session('2026-10-02T19:50:00Z', '2026-10-02T22:10:00Z'); // 21:50 to 00:10 local
  await session('2026-10-05T18:00:00Z', '2026-10-05T19:00:00Z');

  await loot('2026-10-02T20:00:00Z', 9_800_000, 'Tanzanite fang');
  await loot('2026-10-05T18:30:00Z', 200_000, 'Coins');
  await loot('2026-10-05T18:31:00Z', 99_000_000, 'Seasonal thing', { special: true });
  await seedEvent(t.db, mira.id, {
    type: 'collection_log',
    occurredAt: new Date('2026-10-02T20:00:02Z'),
    itemId: 12922,
    valueGp: 9_800_000,
    data: {
      type: 'collectionLog',
      data: { itemName: 'Tanzanite fang' },
      eventId: 'c',
      timestamp: 0,
    },
  });
  await seedEvent(t.db, mira.id, {
    type: 'death',
    occurredAt: new Date('2026-10-02T21:00:00Z'),
    data: { type: 'death', data: { killerName: 'Some Pker' }, eventId: 'd', timestamp: 0 },
  });
  const score = (activity: string, iso: string, n: number, baseline = false) => ({
    accountId: mira.id,
    activity,
    readAt: new Date(iso),
    score: n,
    baseline,
  });
  await t.db
    .insert(activityScores)
    .values([
      score('Zulrah', '2026-10-01T20:00:00Z', 212, true),
      score('Zulrah', '2026-10-03T00:30:00Z', 240),
      score('Vorkath', '2026-10-01T20:00:00Z', 10, true),
      score('Vorkath', '2026-10-06T00:30:00Z', 14),
      score('Clue Scrolls (all)', '2026-10-01T20:00:00Z', 1, true),
      score('Clue Scrolls (all)', '2026-10-06T00:30:00Z', 90),
    ]);
});
afterAll(() => t.drop());

describe('getYearRecap (D-147)', () => {
  it('is for the owner and contributors only, whatever is shared with the guild', async () => {
    expect(await getYearRecap(t.db, owner.viewer, mira.publicId, YEAR)).not.toBeNull();
    expect(await getYearRecap(t.db, friend.viewer, mira.publicId, YEAR)).not.toBeNull();
    expect(await getYearRecap(t.db, member.viewer, mira.publicId, YEAR)).toBeNull();
    expect(await getYearRecap(t.db, admin.viewer, mira.publicId, YEAR)).toBeNull();
    expect(await getYearRecap(t.db, owner.viewer, 'nobody', YEAR)).toBeNull();
  });

  it('counts from the first sight of the character', async () => {
    const recap = (await getYearRecap(t.db, owner.viewer, mira.publicId, YEAR))!;
    expect(recap).toMatchObject({
      from: FIRST_SEEN.toISOString(),
      to: NOW.toISOString(),
      wholeYear: false,
      counting: true,
      xp: 190_000,
      levels: 1,
      bosses: [
        { boss: 'Zulrah', kills: 28 },
        { boss: 'Vorkath', kills: 4 },
      ],
      collectionLog: { count: 1, topItemId: 12922 },
      deaths: 1,
    });
    // Most levels first; Cooking gained the most XP but was past 99.
    expect(recap.skills.map((s) => s.skill)).toEqual(['Ranged', 'Cooking', 'Hitpoints']);
    expect(recap.skills[0]).toEqual({
      skill: 'Ranged',
      gained: 40_000,
      fromLevel: 69,
      toLevel: 70,
    });
    expect(recapCards(recap)).toEqual(['stripes', 'skill', 'boss', 'drop', 'time', 'year']);
  });

  it('has a stripe for every local day, never Hitpoints beside another skill', async () => {
    const { days } = (await getYearRecap(t.db, owner.viewer, mira.publicId, YEAR))!;
    expect(days).toHaveLength(89); // 1 October to 28 December
    const trained = days.filter((d) => d.skill !== null);
    expect(trained).toEqual([
      { day: '2026-10-02', xp: 30_000, skill: 'Ranged' },
      { day: '2026-10-05', xp: 60_000, skill: 'Ranged' },
      { day: '2026-10-07', xp: 100_000, skill: 'Cooking' },
    ]);
  });

  it('leaves special worlds out of the loot, and names no other player', async () => {
    const recap = (await getYearRecap(t.db, owner.viewer, mira.publicId, YEAR))!;
    expect(recap.drops).toEqual({
      count: 2,
      value: 10_000_000,
      best: {
        itemId: 12922,
        item: 'Tanzanite fang',
        value: 9_800_000,
        source: 'Zulrah',
        at: '2026-10-02T20:00:00.000Z',
      },
    });
    const { id } = await loot('2026-10-06T18:30:00Z', 50_000_000, 'Looted whip', {
      type: 'PLAYER',
      source: 'Some Pker',
    });
    try {
      const after = (await getYearRecap(t.db, owner.viewer, mira.publicId, YEAR))!;
      expect(after.drops.best).toMatchObject({ item: 'Looted whip', source: null });
      expect(JSON.stringify(after)).not.toContain('Some Pker');
    } finally {
      await t.db.delete(events).where(eq(events.id, id));
    }
  });

  it('splits the time over local hours and days', async () => {
    const { time } = (await getYearRecap(t.db, owner.viewer, mira.publicId, YEAR))!;
    const min = (n: number) => n * 60_000;
    expect(time.onlineMs).toBe(min(200));
    expect(time.daysPlayed).toBe(3); // the 2nd, past midnight into the 3rd, and the 5th
    expect(time.byHour[21]).toBe(min(10));
    expect(time.byHour[22]).toBe(min(60));
    expect(time.byHour[0]).toBe(min(10));
    expect(time.byHour[20]).toBe(min(60));
    expect(time.longest).toEqual({ startedAt: '2026-10-02T19:50:00.000Z', onlineMs: min(140) });
  });

  it('is finished in January, and the same whatever happened since', async () => {
    const later = { ...YEAR, now: new Date('2027-01-20T12:00:00Z') };
    const recap = (await getYearRecap(t.db, owner.viewer, mira.publicId, later))!;
    expect(recap.counting).toBe(false);
    expect(recap.to).toBe('2026-12-31T23:00:00.000Z');
    expect(recap.xp).toBe(190_000);
    expect(recap.days).toHaveLength(92);
    expect(recap.days.at(-1)!.day).toBe('2026-12-31');
  });

  it('has no cards for a character without a year, and none for a year to come', async () => {
    const recap = (await getYearRecap(t.db, owner.viewer, empty.publicId, YEAR))!;
    expect(recapCards(recap)).toEqual([]);
    expect(
      await getYearRecap(t.db, owner.viewer, mira.publicId, { ...YEAR, year: 2028 }),
    ).toBeNull();
    // The year before the hub knew the character: nothing, not another year's numbers.
    const before = await getYearRecap(t.db, owner.viewer, mira.publicId, { ...YEAR, year: 2025 });
    expect(recapCards(before!)).toEqual([]);
  });
});
