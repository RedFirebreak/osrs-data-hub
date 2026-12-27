/**
 * The year recap's calendar (D-147): which year it is about, and when the hub points at it. Pure.
 *
 * In December the recap is the year that is ending, still counting; from January on it is the year
 * before, which no longer changes.
 */
import { localClock } from './metrics/clock';

/** The year a recap opened at `now` is about, in the viewer's time zone. */
export function recapYear(now: Date, timezone: string): number {
  const [year, month] = localYearMonth(now, timezone);
  return month === 12 ? year : year - 1;
}

/** Whether a player's own character page links to the recap: December and January. */
export function isRecapSeason(now: Date, timezone: string): boolean {
  const [, month] = localYearMonth(now, timezone);
  return month === 12 || month === 1;
}

function localYearMonth(now: Date, timezone: string): [year: number, month: number] {
  const [year, month] = localClock(now.getTime(), timezone).day.split('-').map(Number);
  return [year!, month!];
}
