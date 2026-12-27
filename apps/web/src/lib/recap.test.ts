import type { YearRecap } from '@hub/server';
import { describe, expect, it } from 'vitest';
import { recapFileName } from '@/components/recap/recap-share';
import { printableText } from '@/components/recap/render';
import { busiestHour, hoursMinutes, hoursText, recapCardText } from './recap';

const HOUR = 3_600_000;
const recap: YearRecap = {
  account: { publicId: 'x', name: 'Iron Mira' },
  year: 2026,
  from: '2026-10-01T17:40:00.000Z',
  to: '2026-12-31T23:00:00.000Z',
  wholeYear: false,
  counting: false,
  days: [],
  xp: 10_106_634,
  levels: 66,
  skills: [{ skill: 'Ranged', gained: 1_743_843, fromLevel: 69, toLevel: 82 }],
  bosses: [{ boss: 'Zulrah', kills: 1 }],
  drops: {
    count: 1,
    value: 5,
    best: { itemId: 1, item: 'Imbued heart', value: 148_000_000, source: null, at: '' },
  },
  collectionLog: { count: 0, topItemId: null },
  deaths: 0,
  time: { onlineMs: 171 * HOUR, daysPlayed: 61, byHour: [1, 0, 5], longest: null },
};

describe('the recap in words', () => {
  it('says what each card shows, and since when', () => {
    const text = (card: Parameters<typeof recapCardText>[0], r = recap) =>
      recapCardText(card, r, 'Europe/Amsterdam');
    expect(text('skill')).toBe('Ranged from 69 to 82, 1.74M XP since 1 October.');
    expect(text('boss')).toBe('1 kill at Zulrah since 1 October.');
    expect(text('drop')).toBe('Best drop: Imbued heart, worth 148M.');
    expect(text('time', { ...recap, wholeYear: true })).toBe(
      '171 hours played over 61 days in 2026.',
    );
    const maxed = [{ skill: 'Cooking', gained: 2_000_000, fromLevel: 99, toLevel: 99 }];
    expect(text('skill', { ...recap, skills: maxed })).toBe('2M Cooking XP since 1 October.');
  });

  it('formats hours', () => {
    expect(hoursText(171.4 * HOUR)).toBe('171');
    expect(hoursText(0.42 * HOUR)).toBe('0.4');
    expect(hoursMinutes(8.45 * HOUR)).toBe('8h 27m');
    expect(hoursMinutes(0.2 * HOUR)).toBe('12m');
    expect(busiestHour([1, 0, 5, 5])).toBe(2);
  });

  it('keeps only characters the font has, and makes a safe file name', () => {
    expect(printableText('New Dutchies \u{1f1f3}\u{1f1f1} ')).toBe('New Dutchies');
    expect(printableText("Kree'arra é")).toBe("Kree'arra é");
    expect(recapFileName('Iron Mira', 2026, 'boss')).toBe('iron-mira-2026-boss.png');
    expect(recapFileName('火', 2026, 'boss')).toBe('recap-2026-boss.png');
  });
});
