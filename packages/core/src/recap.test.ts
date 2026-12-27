import { describe, expect, it } from 'vitest';
import { isRecapSeason, recapYear } from './recap';

const AMS = 'Europe/Amsterdam';

describe('the recap calendar (D-147)', () => {
  it('is the ending year in December and the year before from January on', () => {
    expect(recapYear(new Date('2026-12-01T12:00:00Z'), AMS)).toBe(2026);
    expect(recapYear(new Date('2027-01-05T12:00:00Z'), AMS)).toBe(2026);
    expect(recapYear(new Date('2027-07-05T12:00:00Z'), AMS)).toBe(2026);
  });

  it('turns the year in the viewer’s time zone, and is still the same recap', () => {
    const justAfter = new Date('2026-12-31T23:30:00Z'); // 00:30 on 1 January in Amsterdam
    expect(recapYear(justAfter, AMS)).toBe(2026);
    expect(recapYear(justAfter, 'UTC')).toBe(2026);
    const firstDecember = new Date('2026-11-30T23:30:00Z');
    expect(recapYear(firstDecember, AMS)).toBe(2026);
    expect(recapYear(firstDecember, 'UTC')).toBe(2025);
  });

  it('is in season in December and January only', () => {
    expect(isRecapSeason(new Date('2026-11-30T12:00:00Z'), AMS)).toBe(false);
    expect(isRecapSeason(new Date('2026-12-28T12:00:00Z'), AMS)).toBe(true);
    expect(isRecapSeason(new Date('2027-01-31T12:00:00Z'), AMS)).toBe(true);
    expect(isRecapSeason(new Date('2027-02-01T12:00:00Z'), AMS)).toBe(false);
  });
});
