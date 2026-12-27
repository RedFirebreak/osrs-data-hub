/**
 * One character's year (D-147), read from what the hub keeps anyway: XP, play sessions, loot,
 * collection log slots, deaths and the hiscores' kill counts. Nothing is stored for it.
 *
 * It is made to be shown outside the hub, so it is stricter than the pages:
 * - only the character's owner and (non-blocked) contributors get one; for everyone else, admins
 *   included, it is null, whatever the sharing says. They decide what leaves the hub.
 * - it holds no place the player was at, and names no other player (a killer may be one, so deaths
 *   are only counted).
 *
 * The hub knows nothing from before it first saw the character, so `from` is that moment when it
 * lies inside the year, and the cards say so.
 */
import {
  LocalClockCache,
  MINUTE_MS,
  OVERALL,
  activityKind,
  highestValueItem,
  levelForXp,
  realLevel,
  type Viewer,
} from '@hub/core';
import type { DbOrTx } from '@hub/db';
import { sql } from 'drizzle-orm';
import { loadVisibleAccount } from '../accounts/load';
import { readSessions } from '../accounts/history';
import { getGains, loadCurrentXp, loadXpAt } from '../accounts/xp';
import { resolveMetricsRange } from '../account-metrics/range';
import { readKillGains, readXpGains } from '../account-metrics/read';
import { readSlots } from '../collection-log/read';

/** The cards of a recap, in the order they are told. */
export const RECAP_CARDS = ['stripes', 'skill', 'boss', 'drop', 'time', 'year'] as const;
export type RecapCard = (typeof RECAP_CARDS)[number];

export interface RecapDay {
  /** YYYY-MM-DD in the viewer's time zone. */
  day: string;
  xp: number;
  /** The skill that got the most XP; null on a day without any. */
  skill: string | null;
}

export interface RecapSkill {
  skill: string;
  gained: number;
  /** The game's own levels (at most 99), at the start and the end. */
  fromLevel: number;
  toLevel: number;
}

export interface RecapDrop {
  itemId: number | null;
  item: string;
  value: number;
  source: string | null;
  at: string;
}

export interface YearRecap {
  account: { publicId: string; name: string };
  year: number;
  /** The first moment counted: the start of the year, or when the hub first saw the character. */
  from: string;
  to: string;
  /** The hub knew the character for the whole year. */
  wholeYear: boolean;
  /** The year isn't over yet at the time of reading. */
  counting: boolean;
  /** Every local day from `from` to `to`, oldest first. */
  days: RecapDay[];
  xp: number;
  /** The game's own levels gained over all skills. */
  levels: number;
  /** Skills with XP gained: the most levels first, then the most XP. */
  skills: RecapSkill[];
  /** Bosses with kills gained on the hiscores, most first. */
  bosses: { boss: string; kills: number }[];
  drops: { count: number; value: number; best: RecapDrop | null };
  /** New collection log slots, and the most valuable of them. */
  collectionLog: { count: number; topItemId: number | null };
  deaths: number;
  time: {
    onlineMs: number;
    daysPlayed: number;
    /** Time online per local hour of the day, 24 entries. */
    byHour: number[];
    longest: { startedAt: string; onlineMs: number } | null;
  };
}

/** The cards there is something to say on. Empty: the year has nothing to show yet. */
export function recapCards(recap: YearRecap): RecapCard[] {
  const has: Record<RecapCard, boolean> = {
    stripes: recap.xp > 0,
    skill: recap.skills.length > 0,
    boss: recap.bosses.length > 0,
    drop: recap.drops.best !== null,
    time: recap.time.onlineMs > 0,
    year: recap.xp > 0 || recap.time.onlineMs > 0,
  };
  return RECAP_CARDS.filter((card) => has[card]);
}

export async function getYearRecap(
  db: DbOrTx,
  viewer: Viewer,
  publicId: string,
  opts: { year: number; now: Date; timezone: string },
): Promise<YearRecap | null> {
  const entry = await loadVisibleAccount(db, viewer, publicId);
  if (!entry) return null;
  const { relation } = entry.access;
  if (relation !== 'owner' && relation !== 'contributor') return null;
  const { account } = entry;
  const { year, now, timezone } = opts;

  const window = resolveMetricsRange(
    { range: 'custom', from: `${year}-01-01`, to: `${year}-12-31` },
    now,
    timezone,
  );
  // resolveMetricsRange falls back to a preset for a year that hasn't started.
  if (window.preset !== 'custom') return null;
  const wholeYear = account.firstSeen <= window.from;
  const counting = window.to.getTime() === now.getTime();
  const range = {
    from: wholeYear ? window.from : new Date(Math.min(account.firstSeen.getTime(), +window.to)),
    to: window.to,
  };
  const clock = new LocalClockCache(timezone);

  const [end, gains, hourly, kills, sessions, drops, slots, deaths] = [
    counting ? await loadCurrentXp(db, [account.id]) : await loadXpAt(db, [account.id], range.to),
    // From the start of the year, not `from`: the first sample is the baseline either way.
    await getGains(db, account.id, { from: window.from, ...(counting ? {} : { to: range.to }) }),
    await readXpGains(db, account.id, { from: window.from, to: range.to }, '1h'),
    await readKillGains(db, [account.id], range),
    await readSessions(db, account.id, range),
    await readDropTotals(db, account.id, range),
    (await readSlots(db, [account.id])).get(account.id) ?? [],
    await countDeaths(db, account.id, range),
  ];

  const skills = [...(end.get(account.id) ?? new Map<string, number>())]
    .filter(([skill]) => skill !== OVERALL && (gains.get(skill) ?? 0) > 0)
    .map(([skill, xp]): RecapSkill => {
      const gained = gains.get(skill)!;
      return {
        skill,
        gained,
        fromLevel: realLevel(levelForXp(xp - gained)),
        toLevel: realLevel(levelForXp(xp)),
      };
    })
    .sort((a, b) => levelsOf(b) - levelsOf(a) || b.gained - a.gained);

  const killsByBoss = new Map<string, number>();
  for (const k of kills) {
    if (activityKind(k.activity) !== 'boss') continue;
    killsByBoss.set(k.activity, (killsByBoss.get(k.activity) ?? 0) + k.kills);
  }

  const newSlots = slots.filter((s) => {
    const at = Date.parse(s.at);
    return at >= range.from.getTime() && at <= range.to.getTime();
  });
  const topSlot = newSlots.reduce<(typeof newSlots)[number] | null>(
    (top, s) =>
      s.itemId !== null && (top === null || (s.value ?? 0) > (top.value ?? 0)) ? s : top,
    null,
  );

  return {
    account: { publicId: account.publicId, name: account.name },
    year,
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    wholeYear,
    counting,
    days: daysOf(hourly, range, clock),
    xp: skills.reduce((total, s) => total + s.gained, 0),
    levels: skills.reduce((total, s) => total + levelsOf(s), 0),
    skills,
    bosses: [...killsByBoss]
      .map(([boss, n]) => ({ boss, kills: n }))
      .sort((a, b) => b.kills - a.kills || (a.boss < b.boss ? -1 : 1)),
    drops,
    collectionLog: { count: newSlots.length, topItemId: topSlot?.itemId ?? null },
    deaths,
    time: timeOf(sessions, range, clock),
  };
}

function levelsOf(s: RecapSkill): number {
  return s.toLevel - s.fromLevel;
}

interface Range {
  from: Date;
  to: Date;
}

/**
 * XP per local day with the day's main skill. Hitpoints is never the main skill while another one
 * gained XP: it comes with every combat skill, so it would colour every fighter's year the same.
 */
function daysOf(
  gains: readonly { at: number; skill: string; xp: number }[],
  range: Range,
  clock: LocalClockCache,
): RecapDay[] {
  const byDay = new Map<string, Map<string, number>>();
  for (const g of gains) {
    const { day } = clock.at(g.at);
    const skills = byDay.get(day) ?? new Map<string, number>();
    byDay.set(day, skills);
    skills.set(g.skill, (skills.get(g.skill) ?? 0) + g.xp);
  }
  const last = clock.at(range.to.getTime() - 1).day;
  const out: RecapDay[] = [];
  for (let day = clock.at(range.from.getTime()).day; day <= last; day = nextDay(day)) {
    const ranked = [...(byDay.get(day) ?? [])].sort((a, b) => b[1] - a[1]);
    out.push({
      day,
      xp: ranked.reduce((total, [, xp]) => total + xp, 0),
      skill: (ranked.find(([skill]) => skill !== 'Hitpoints') ?? ranked[0])?.[0] ?? null,
    });
  }
  return out;
}

/** The calendar day after a YYYY-MM-DD one. */
function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function timeOf(
  sessions: Awaited<ReturnType<typeof readSessions>>,
  range: Range,
  clock: LocalClockCache,
): YearRecap['time'] {
  const step = 5 * MINUTE_MS;
  const byHour = Array.from({ length: 24 }, () => 0);
  const days = new Set<string>();
  let onlineMs = 0;
  let longest: YearRecap['time']['longest'] = null;
  for (const s of sessions) {
    const start = Math.max(Date.parse(s.startedAt), range.from.getTime());
    const end = Math.min(Date.parse(s.endedAt ?? s.lastSeenAt), range.to.getTime());
    if (end <= start) continue;
    onlineMs += end - start;
    if (longest === null || end - start > longest.onlineMs) {
      longest = { startedAt: new Date(start).toISOString(), onlineMs: end - start };
    }
    // In pieces that end on whole five minutes, which no local hour or day boundary cuts.
    for (let t = start; t < end;) {
      const next = Math.min(end, (Math.floor(t / step) + 1) * step);
      const local = clock.at(t);
      byHour[local.hour]! += next - t;
      days.add(local.day);
      t = next;
    }
  }
  return { onlineMs, daysPlayed: days.size, byHour, longest };
}

/**
 * The loot of the range, counted as the loot leaderboard does (D-94: loot and PK loot with a value,
 * not from a special world), and its most valuable drop. That is never a PK chest, and the source of
 * loot taken from a player is left out: it is the other player's name.
 */
async function readDropTotals(
  db: DbOrTx,
  accountId: number,
  range: Range,
): Promise<YearRecap['drops']> {
  const inRange = sql`account_id = ${accountId} AND value_gp IS NOT NULL AND NOT special_world
    AND occurred_at >= ${range.from.toISOString()}::timestamptz
    AND occurred_at <= ${range.to.toISOString()}::timestamptz`;
  const totals = await db.execute<{ count: number; value: number | null }>(sql`
    SELECT count(*)::int AS count, sum(value_gp)::float8 AS value FROM events
    WHERE type IN ('loot', 'pk_loot') AND ${inRange}`);
  const best = await db.execute<{
    occurred_at: Date;
    value_gp: number;
    item_id: number | null;
    data: unknown;
    source: string | null;
  }>(sql`
    SELECT occurred_at, value_gp, item_id, data,
           CASE WHEN data #>> '{data,type}' = 'PLAYER' THEN NULL
                ELSE data #>> '{data,source,text}' END AS source
    FROM events WHERE type = 'loot' AND value_gp > 0 AND ${inRange}
    ORDER BY value_gp DESC, seq LIMIT 1`);
  const top = best.rows[0];
  const item = top ? highestValueItem(top.data) : null;
  const name = typeof item?.name === 'string' ? item.name.trim() : '';
  return {
    count: totals.rows[0]?.count ?? 0,
    value: Number(totals.rows[0]?.value ?? 0),
    best:
      top && name !== ''
        ? {
            itemId: top.item_id,
            item: name,
            value: Number(top.value_gp),
            source: top.source?.trim() || null,
            at: new Date(top.occurred_at).toISOString(),
          }
        : null,
  };
}

async function countDeaths(db: DbOrTx, accountId: number, range: Range): Promise<number> {
  const result = await db.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM events
    WHERE account_id = ${accountId} AND type = 'death' AND NOT special_world
      AND occurred_at >= ${range.from.toISOString()}::timestamptz
      AND occurred_at <= ${range.to.toISOString()}::timestamptz`);
  return result.rows[0]?.count ?? 0;
}
