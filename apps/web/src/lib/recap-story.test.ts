import type { RecapCard, YearRecap } from '@hub/server';
import { describe, expect, it } from 'vitest';
import { storyFigure, storyScenes, stripesOf } from './recap-story';

const HOUR = 3_600_000;
const ALL: RecapCard[] = ['stripes', 'skill', 'boss', 'drop', 'time', 'year'];
const recap: YearRecap = {
  account: { publicId: 'x', name: 'Iron Mira' },
  year: 2026,
  from: '2026-10-01T17:40:00.000Z',
  to: '2026-12-31T23:00:00.000Z',
  wholeYear: false,
  counting: false,
  days: [
    { day: '2026-10-01', xp: 100, skill: 'Slayer' },
    { day: '2026-10-02', xp: 0, skill: null },
    { day: '2026-10-03', xp: 400, skill: 'Ranged' },
  ],
  xp: 500,
  levels: 17,
  skills: [
    { skill: 'Ranged', gained: 1_743_843, fromLevel: 69, toLevel: 82 },
    { skill: 'Slayer', gained: 300_000, fromLevel: 70, toLevel: 74 },
    { skill: 'Cooking', gained: 2_000_000, fromLevel: 99, toLevel: 99 },
    { skill: 'Magic', gained: 5, fromLevel: 80, toLevel: 80 },
  ],
  bosses: [
    { boss: 'Zulrah', kills: 60 },
    { boss: 'Vorkath', kills: 5 },
  ],
  drops: {
    count: 598,
    value: 10_000_000,
    best: {
      itemId: 1,
      item: 'Hueycoatl hide',
      value: 1_420_000,
      source: 'The Hueycoatl',
      at: '2026-10-10T12:00:00Z',
    },
  },
  collectionLog: { count: 0, topItemId: null },
  deaths: 0,
  time: {
    onlineMs: 160 * HOUR,
    daysPlayed: 37,
    byHour: Array.from({ length: 24 }, (_, i) => (i === 19 ? 2 * HOUR : HOUR)),
    longest: null,
  },
};
const scenes = (r = recap, cards = ALL) => storyScenes(r, cards, 'Europe/Amsterdam');

describe('storyScenes (D-148)', () => {
  it('tells the cards in order, with the skills from third to first', () => {
    expect(scenes().map((s) => s.id)).toEqual([
      'stripes',
      'skill-3',
      'skill-2',
      'skill-1',
      'boss',
      'drop',
      'time',
      'year',
    ]);
    const first = scenes().find((s) => s.id === 'skill-1')!;
    expect(first.figure).toEqual({ from: 69, to: 82, unit: 'number', showFrom: true });
    expect(first.detail).toBe('13 levels and 1.74M XP. That makes 17 levels over all skills.');
    // No level gained: the XP counts up instead.
    const third = scenes().find((s) => s.id === 'skill-3')!;
    expect(third).toMatchObject({ title: 'Cooking XP', figure: { from: 0, to: 2_000_000 } });
  });

  it('never gives the answer away in the opening line', () => {
    for (const s of scenes()) {
      expect(s.tease).not.toMatch(/Ranged|Slayer|Cooking|Zulrah|Hueycoatl|160/);
    }
  });

  it('leaves out what has no card, and places that nobody took', () => {
    const one = { ...recap, skills: recap.skills.slice(0, 1) };
    expect(scenes(one, ['skill', 'year']).map((s) => s.id)).toEqual(['skill-1', 'year']);
    const two = { ...recap, skills: recap.skills.slice(0, 2) };
    expect(scenes(two, ['skill']).map((s) => s.tease)).toEqual([
      'First, the runner-up.',
      'One skill moved more than any other.',
    ]);
  });

  it('writes figures as the cards do, also halfway through counting', () => {
    expect(storyFigure(704.6, 'number')).toBe('705');
    expect(storyFigure(1_420_000.4, 'gp')).toBe('1.42M');
    expect(storyFigure(160 * HOUR, 'hours')).toBe('160h');
  });

  it('draws a stripe per day by the root of its XP', () => {
    expect(stripesOf(recap).map((s) => s.share)).toEqual([0.5, 0, 1]);
    expect(stripesOf(recap)[1]!.color).toBeNull();
  });
});
