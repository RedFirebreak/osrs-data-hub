/**
 * What the recap page and its images share (D-147): the names of the cards and their words. Pure,
 * client-safe (types only from @hub/server).
 */
import { formatGp, formatNumber } from '@hub/core';
import type { RecapCard, YearRecap } from '@hub/server';

export const RECAP_CARD_LABELS: Readonly<Record<RecapCard, string>> = {
  stripes: 'Year in stripes',
  skill: 'Skill of the year',
  boss: 'Boss of the year',
  drop: 'Best drop',
  time: 'When you play',
  year: 'The whole year',
};

/** Not picked for sharing until the player ticks it: it says at what hours they are at home. */
export const UNPICKED_CARDS: ReadonlySet<RecapCard> = new Set<RecapCard>(['time']);

/** The cards without a skill to take their colour from. */
export const BOSS_COLOR = '#2fb1c4';
export const DROP_COLOR = '#8c1f3b';
export const TIME_COLOR = '#dcb840';

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

/** "1 October", in the viewer's time zone. */
export function dayMonth(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    day: 'numeric',
    month: 'long',
  }).format(new Date(iso));
}

/** "Saturday 21 November". */
export function weekdayDayMonth(iso: string, timezone: string): string {
  const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'long' });
  return `${weekday.format(new Date(iso))} ${dayMonth(iso, timezone)}`;
}

/** 171, or 0.4 below ten hours. */
export function hoursText(ms: number): string {
  const hours = ms / 3_600_000;
  return hours >= 10 ? formatNumber(hours) : String(Math.round(hours * 10) / 10);
}

/** "8h 27m". */
export function hoursMinutes(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const h = Math.floor(minutes / 60);
  return h > 0 ? `${h}h ${minutes % 60}m` : `${minutes}m`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

/** The local hour with the most time online, 0…23. */
export function busiestHour(byHour: readonly number[]): number {
  return byHour.indexOf(Math.max(...byHour));
}

/** The card in words: the image's alternative text. */
export function recapCardText(card: RecapCard, recap: YearRecap, timezone: string): string {
  const since = recap.wholeYear ? `in ${recap.year}` : `since ${dayMonth(recap.from, timezone)}`;
  const { name } = recap.account;
  switch (card) {
    case 'stripes':
      return `${name}, ${recap.year}: a stripe per day ${since}, in the colour of the skill trained most.`;
    case 'skill': {
      const s = recap.skills[0]!;
      const levels = s.toLevel - s.fromLevel;
      return levels > 0
        ? `${s.skill} from ${s.fromLevel} to ${s.toLevel}, ${formatGp(s.gained)} XP ${since}.`
        : `${formatGp(s.gained)} ${s.skill} XP ${since}.`;
    }
    case 'boss': {
      const b = recap.bosses[0]!;
      return `${plural(b.kills, 'kill')} at ${b.boss} ${since}.`;
    }
    case 'drop': {
      const d = recap.drops.best!;
      return `Best drop: ${d.item}, worth ${formatGp(d.value)}.`;
    }
    case 'time':
      return `${hoursText(recap.time.onlineMs)} hours played over ${plural(recap.time.daysPlayed, 'day')} ${since}.`;
    case 'year':
      return `${name}'s ${recap.year} in numbers, ${since}: ${formatGp(recap.xp)} XP and ${plural(recap.levels, 'level')} gained.`;
  }
}
