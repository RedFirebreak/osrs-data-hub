/**
 * The recap as a presentation (D-148): one scene at a time, each with a line that holds something
 * back and then what it was about. The same facts as the cards, from the same YearRecap. Pure and
 * client-safe; components/recap/recap-story.tsx plays it.
 */
import { formatGp, formatNumber } from '@hub/core';
import type { RecapCard, RecapSkill, YearRecap } from '@hub/server';
import {
  BOSS_COLOR,
  DROP_COLOR,
  TIME_COLOR,
  busiestHour,
  dayMonth,
  hoursMinutes,
  hoursText,
  plural,
} from './recap';
import { skillColor } from './skill-colors';

export type StoryUnit = 'number' | 'gp' | 'hours';

export type StoryPicture =
  | { kind: 'skill'; skill: string }
  | { kind: 'boss'; boss: string }
  | { kind: 'item'; itemId: number | null };

export type StoryArt =
  | { kind: 'stripes'; stripes: { share: number; color: string | null }[] }
  | { kind: 'hours'; hours: number[]; top: number }
  /** The image of the last card. */
  | { kind: 'card' };

export interface StoryScene {
  id: string;
  background: string;
  /** Text colour that reads on the background. */
  ink: 'dark' | 'light';
  /** Shown first, alone. */
  tease: string;
  picture?: StoryPicture;
  /** Counts up from `from` to `to`; `from` is shown beside it when `showFrom`. */
  figure?: { from: number; to: number; unit: StoryUnit; showFrom?: boolean };
  title: string;
  detail: string;
  art?: StoryArt;
}

/** A figure as the scenes write it: 705, 148M, 171h. */
export function storyFigure(value: number, unit: StoryUnit): string {
  if (unit === 'gp') return formatGp(Math.round(value));
  if (unit === 'hours') return `${hoursText(value)}h`;
  return formatNumber(Math.round(value));
}

const BLACK = '#0a0a0a';

export function storyScenes(
  recap: YearRecap,
  cards: readonly RecapCard[],
  timezone: string,
): StoryScene[] {
  const scenes: Record<RecapCard, () => StoryScene[]> = {
    stripes: () => [stripesScene(recap, timezone)],
    skill: () => skillScenes(recap),
    boss: () => [bossScene(recap)],
    drop: () => [dropScene(recap, timezone)],
    time: () => [timeScene(recap)],
    year: () => [
      {
        id: 'year',
        background: BLACK,
        ink: 'light',
        tease: `And that was your ${recap.year}.`,
        title: '',
        detail: '',
        art: { kind: 'card' },
      },
    ],
  };
  return cards.flatMap((card) => scenes[card]());
}

function stripesScene(recap: YearRecap, timezone: string): StoryScene {
  const since = recap.wholeYear ? '' : ` since ${dayMonth(recap.from, timezone)}`;
  return {
    id: 'stripes',
    background: BLACK,
    ink: 'light',
    tease: `${recap.account.name}, this was your ${recap.year}.`,
    figure: { from: 0, to: recap.xp, unit: 'gp' },
    title: `XP over ${plural(recap.days.filter((d) => d.xp > 0).length, 'day')}`,
    detail: `Every stripe is a day${since}, in the colour of the skill you trained most.`,
    art: { kind: 'stripes', stripes: stripesOf(recap) },
  };
}

/** The days as stripes; like the card's, the height goes with the root of the XP. */
export function stripesOf(recap: YearRecap): { share: number; color: string | null }[] {
  const max = Math.max(1, ...recap.days.map((d) => d.xp));
  return recap.days.map((d) => ({
    share: Math.sqrt(d.xp / max),
    color: d.skill === null ? null : skillColor(d.skill, true),
  }));
}

/** The third, the second and then the first skill, each its own reveal. */
function skillScenes(recap: YearRecap): StoryScene[] {
  const top = recap.skills.slice(0, 3);
  const teases = [
    'One skill moved more than any other.',
    top.length === 3 ? 'Second place goes to this one.' : 'First, the runner-up.',
    'Three skills stood out. Here is the third.',
  ];
  return top
    .map((s, i) => ({
      id: `skill-${i + 1}`,
      background: skillColor(s.skill, true),
      ink: 'dark' as const,
      tease: teases[i]!,
      picture: { kind: 'skill' as const, skill: s.skill },
      figure: skillFigure(s),
      title: s.toLevel > s.fromLevel ? s.skill : `${s.skill} XP`,
      detail:
        (s.toLevel > s.fromLevel
          ? `${plural(s.toLevel - s.fromLevel, 'level')} and ${formatGp(s.gained)} XP.`
          : `Level ${s.toLevel}, and still going.`) +
        (i === 0 && recap.levels > 0
          ? ` That makes ${plural(recap.levels, 'level')} over all skills.`
          : ''),
    }))
    .reverse();
}

function skillFigure(s: RecapSkill): StoryScene['figure'] {
  return s.toLevel > s.fromLevel
    ? { from: s.fromLevel, to: s.toLevel, unit: 'number', showFrom: true }
    : { from: 0, to: s.gained, unit: 'gp' };
}

function bossScene(recap: YearRecap): StoryScene {
  const [top, ...rest] = recap.bosses;
  const others = rest.slice(0, 3).map((b) => `${b.boss} ${formatNumber(b.kills)}`);
  return {
    id: 'boss',
    background: BOSS_COLOR,
    ink: 'dark',
    tease: 'You kept going back to the same place.',
    picture: { kind: 'boss', boss: top!.boss },
    figure: { from: 0, to: top!.kills, unit: 'number' },
    title: `${top!.boss} ${top!.kills === 1 ? 'kill' : 'kills'}`,
    detail: others.length > 0 ? `Then ${others.join(', ')}.` : 'And no other boss.',
  };
}

function dropScene(recap: YearRecap, timezone: string): StoryScene {
  const { best, count, value } = recap.drops;
  const drop = best!;
  const where = [drop.source, dayMonth(drop.at, timezone)].filter(Boolean).join(', ');
  return {
    id: 'drop',
    background: DROP_COLOR,
    ink: 'light',
    tease:
      count > 1 ? `${plural(count, 'drop')}, and one beat them all.` : 'There was this one drop.',
    picture: { kind: 'item', itemId: drop.itemId },
    figure: { from: 0, to: drop.value, unit: 'gp' },
    title: drop.item,
    detail: `${where}.` + (count > 1 ? ` All drops together made ${formatGp(value)}.` : ''),
  };
}

function timeScene(recap: YearRecap): StoryScene {
  const { byHour, onlineMs, daysPlayed, longest } = recap.time;
  const top = busiestHour(byHour);
  const max = Math.max(1, ...byHour);
  return {
    id: 'time',
    background: TIME_COLOR,
    ink: 'dark',
    tease: 'All of that took a little while.',
    figure: { from: 0, to: onlineMs, unit: 'hours' },
    title: `over ${plural(daysPlayed, 'day')}`,
    detail:
      `Mostly around ${String(top).padStart(2, '0')}:00.` +
      (longest ? ` Your longest sitting was ${hoursMinutes(longest.onlineMs)}.` : ''),
    art: { kind: 'hours', hours: byHour.map((ms) => ms / max), top },
  };
}
