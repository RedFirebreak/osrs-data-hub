/**
 * The recap's cards (D-147) as the elements next/og draws an image from. Not for the DOM: the
 * renderer (satori) knows flexbox and inline styles only, every element with more than one child
 * needs `display: flex`, and text has no wrapping rules beyond its box. Pictures come in as data
 * URLs, already enlarged (render.ts), and a missing one leaves its space empty.
 */
/* eslint-disable @next/next/no-img-element, jsx-a11y/alt-text -- drawn into an image, never a page */
import { formatGp, formatNumber } from '@hub/core';
import type { RecapCard, YearRecap } from '@hub/server';
import type { CSSProperties, ReactElement, ReactNode } from 'react';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  busiestHour,
  dayMonth,
  hoursMinutes,
  hoursText,
  plural,
  weekdayDayMonth,
} from '@/lib/recap';
import { skillColor } from '@/lib/skill-colors';

/** An enlarged picture and its size in the image's own proportions. */
export interface CardPicture {
  src: string;
  width: number;
  height: number;
}

export interface CardProps {
  recap: YearRecap;
  timezone: string;
  /** The guild's name, at the foot of the card. */
  guild: string;
  /** By key: a skill's name, `boss:<name>`, `item:<id>`. */
  pictures: ReadonlyMap<string, CardPicture>;
}

const INK = '#0a0a0a';
const PAPER = '#ffffff';
const QUIET = '#b5b5b5';
const PAD = 84;
const INNER = CARD_WIDTH - 2 * PAD;
/** The cards without a skill to take their colour from. */
const BOSS_COLOR = '#2fb1c4';
const DROP_COLOR = '#8c1f3b';
const TIME_COLOR = '#dcb840';

const lead: CSSProperties = { fontSize: 50, fontWeight: 600, lineHeight: 1.16, letterSpacing: -1 };
const small: CSSProperties = { fontSize: 34, lineHeight: 1.35 };

/** Very large figures, no wider than `width` however many characters they have. */
function huge(text: string, max: number, width = INNER): CSSProperties {
  const ems = [...text].reduce((sum, char) => sum + (/[mw]/i.test(char) ? 0.94 : 0.66), 0);
  const size = Math.min(max, Math.floor(width / ems));
  return { fontSize: size, fontWeight: 900, letterSpacing: -size * 0.055, lineHeight: 0.86 };
}

export function recapCardElement(card: RecapCard, props: CardProps): ReactElement {
  switch (card) {
    case 'stripes':
      return <StripesCard {...props} />;
    case 'skill':
      return <SkillCard {...props} />;
    case 'boss':
      return <BossCard {...props} />;
    case 'drop':
      return <DropCard {...props} />;
    case 'time':
      return <TimeCard {...props} />;
    case 'year':
      return <YearCard {...props} />;
  }
}

/** The pictures a card needs, as CardProps.pictures' keys. */
export function cardPictures(card: RecapCard, recap: YearRecap): string[] {
  const skill = recap.skills[0]?.skill;
  const boss = recap.bosses[0] && `boss:${recap.bosses[0].boss}`;
  const drop = recap.drops.best?.itemId != null && `item:${recap.drops.best.itemId}`;
  const keys: Record<RecapCard, (string | false | undefined)[]> = {
    stripes: [],
    skill: [skill],
    boss: [boss],
    drop: [drop],
    time: [],
    year: [
      skill,
      boss,
      drop,
      'Attack',
      'Agility',
      'Prayer',
      recap.collectionLog.topItemId !== null && `item:${recap.collectionLog.topItemId}`,
      `item:${COINS}`,
    ],
  };
  return keys[card].filter((key): key is string => typeof key === 'string');
}

/** The 10,000-coins pile. */
const COINS = 1004;

// --- The cards -----------------------------------------------------------------------------------

function StripesCard({ recap, timezone }: CardProps) {
  const since = recap.wholeYear ? '' : ` since ${dayMonth(recap.from, timezone)}`;
  return (
    <Dark>
      <div style={{ ...column, padding: PAD, paddingBottom: 0 }}>
        <span style={{ fontSize: 50, fontWeight: 600, letterSpacing: -1 }}>
          {recap.account.name}
        </span>
        <span style={{ ...huge('2026', 372, 1000), marginTop: 34, marginLeft: -14 }}>
          {String(recap.year)}
        </span>
        <span style={{ ...small, color: QUIET, marginTop: 54, width: 860 }}>
          {`Every stripe is a day${since}, in the colour of the skill you trained most. Taller means more XP.`}
        </span>
      </div>
      <Stripes recap={recap} height={560} />
    </Dark>
  );
}

function SkillCard({ recap, guild, pictures }: CardProps) {
  const s = recap.skills[0]!;
  const levels = s.toLevel - s.fromLevel;
  const from = String(s.fromLevel);
  const to = String(s.toLevel);
  const xp = formatGp(s.gained);
  return (
    <Flood recap={recap} guild={guild} background={skillColor(s.skill, true)}>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ ...lead, width: 560 }}>{`Nothing moved like your ${s.skill}.`}</span>
        <Picture picture={pictures.get(s.skill)} width={250} height={250} />
      </div>
      <div style={column}>
        {levels > 0 ? (
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <span style={{ ...huge(from, 200), opacity: 0.45, marginBottom: 14 }}>{from}</span>
            <span style={{ ...huge(to, 500), marginLeft: 36 }}>{to}</span>
          </div>
        ) : (
          <span style={{ ...huge(xp, 330), marginLeft: -12 }}>{xp}</span>
        )}
        <span style={{ ...lead, marginTop: 60 }}>
          {levels > 0 ? `${plural(levels, 'level')} and ${xp} XP` : `${s.skill} XP`}
        </span>
        <span style={{ ...small, marginTop: 14 }}>
          {`${formatNumber(recap.xp)} XP over all skills` +
            (recap.levels > 0 ? `, ${plural(recap.levels, 'level')} in total` : '')}
        </span>
      </div>
    </Flood>
  );
}

function BossCard({ recap, guild, pictures }: CardProps) {
  const [top, ...rest] = recap.bosses;
  const kills = formatNumber(top!.kills);
  const others = rest.slice(0, 3).map((b) => `${b.boss} ${formatNumber(b.kills)}`);
  return (
    <Flood recap={recap} guild={guild} background={BOSS_COLOR}>
      <span style={lead}>You kept going back to the same place.</span>
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <Picture picture={pictures.get(`boss:${top!.boss}`)} width={500} height={440} />
      </div>
      <div style={column}>
        <span style={{ ...huge(kills, 330), marginLeft: -12 }}>{kills}</span>
        <span style={{ ...lead, marginTop: 44 }}>
          {`${top!.boss} ${top!.kills === 1 ? 'kill' : 'kills'}`}
        </span>
        <span style={{ ...small, marginTop: 14 }}>
          {others.length > 0 ? `Then ${others.join(', ')}` : 'And no other boss.'}
        </span>
      </div>
    </Flood>
  );
}

function DropCard({ recap, timezone, guild, pictures }: CardProps) {
  const { best, count, value } = recap.drops;
  const drop = best!;
  const worth = formatGp(drop.value);
  const others = count - 1;
  const where = [drop.source, dayMonth(drop.at, timezone)].filter(Boolean).join(', ');
  return (
    <Flood recap={recap} guild={guild} background={DROP_COLOR} ink={PAPER}>
      <span style={lead}>
        {drop.value * 2 > value ? 'One drop paid for the year.' : 'The drop of your year.'}
      </span>
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <Picture picture={pictures.get(`item:${drop.itemId}`)} width={560} height={480} />
      </div>
      <div style={column}>
        <span style={{ ...huge(worth, 330), marginLeft: -12 }}>{worth}</span>
        <span style={{ ...lead, marginTop: 44 }}>{drop.item}</span>
        <span style={{ ...small, marginTop: 14 }}>
          {others > 0
            ? `${where}. The other ${plural(others, 'drop')} made ${formatGp(value - drop.value)}.`
            : `${where}.`}
        </span>
      </div>
    </Flood>
  );
}

function TimeCard({ recap, timezone, guild }: CardProps) {
  const { byHour, onlineMs, daysPlayed, longest } = recap.time;
  const top = busiestHour(byHour);
  const max = byHour[top]!;
  const hours = `${hoursText(onlineMs)}h`;
  const height = 410;
  const step = INNER / 24;
  return (
    <Flood recap={recap} guild={guild} background={TIME_COLOR}>
      <span style={lead}>{`Your hour is ${String(top).padStart(2, '0')}:00.`}</span>
      <div style={column}>
        <svg width={INNER} height={height} viewBox={`0 0 ${INNER} ${height}`}>
          {byHour.map((ms, hour) => {
            const h = Math.max(6, (ms / max) * height);
            return (
              <rect
                key={hour}
                x={hour * step}
                y={height - h}
                width={step - 8}
                height={h}
                fill={INK}
                opacity={hour === top ? 1 : 0.42}
              />
            );
          })}
        </svg>
        <div
          style={{ display: 'flex', justifyContent: 'space-between', fontSize: 28, marginTop: 14 }}
        >
          <span>00:00</span>
          <span>12:00</span>
          <span>23:00</span>
        </div>
      </div>
      <div style={column}>
        <span style={{ ...huge(hours, 330), marginLeft: -12 }}>{hours}</span>
        <span style={{ ...lead, marginTop: 44 }}>{`over ${plural(daysPlayed, 'day')}`}</span>
        <span style={{ ...small, marginTop: 14 }}>
          {longest
            ? `Longest sitting: ${hoursMinutes(longest.onlineMs)}, on ${weekdayDayMonth(longest.startedAt, timezone)}`
            : ''}
        </span>
      </div>
    </Flood>
  );
}

function YearCard({ recap, timezone, guild, pictures }: CardProps) {
  const { name } = recap.account;
  const skill = recap.skills[0];
  const boss = recap.bosses[0];
  const { best } = recap.drops;
  const facts: ([picture: string, value: string, label: string] | false | undefined)[] = [
    skill &&
      (skill.toLevel > skill.fromLevel
        ? [skill.skill, `${skill.fromLevel} to ${skill.toLevel}`, `${skill.skill}, most levels`]
        : [skill.skill, formatGp(skill.gained), `${skill.skill} XP`]),
    recap.xp > 0 && [
      'Attack',
      `${formatGp(recap.xp)} XP`,
      recap.levels > 0 ? `${plural(recap.levels, 'level')} gained` : 'over all skills',
    ],
    boss && [
      `boss:${boss.boss}`,
      formatNumber(boss.kills),
      `${boss.boss} ${boss.kills === 1 ? 'kill' : 'kills'}`,
    ],
    best !== null && [`item:${best.itemId}`, formatGp(best.value), best.item],
    recap.drops.count > 0 && [
      `item:${COINS}`,
      formatNumber(recap.drops.count),
      `${recap.drops.count === 1 ? 'drop' : 'drops'}, ${formatGp(recap.drops.value)} in all`,
    ],
    recap.collectionLog.count > 0 && [
      `item:${recap.collectionLog.topItemId}`,
      formatNumber(recap.collectionLog.count),
      'new collection log slots',
    ],
    recap.deaths > 0 && [
      'Prayer',
      formatNumber(recap.deaths),
      recap.deaths === 1 ? 'death' : 'deaths',
    ],
    recap.time.onlineMs > 0 && [
      'Agility',
      `${hoursText(recap.time.onlineMs)}h`,
      `played over ${plural(recap.time.daysPlayed, 'day')}`,
    ],
  ];
  return (
    <Dark>
      <div style={{ ...column, padding: PAD, paddingBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <span style={huge(name, 120, 710)}>{name}</span>
          <span style={{ fontSize: 50, fontWeight: 600, color: QUIET }}>{String(recap.year)}</span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', marginTop: 64 }}>
          {facts.map((fact) => fact && <Fact key={fact[2]} fact={fact} pictures={pictures} />)}
        </div>
      </div>
      <div style={column}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            padding: `0 ${PAD}px 26px`,
            fontSize: 28,
            color: QUIET,
          }}
        >
          <span style={{ flexShrink: 0, marginRight: 40 }}>
            {recap.wholeYear ? 'The whole year' : `Since ${dayMonth(recap.from, timezone)}`}
          </span>
          <span style={oneLine}>{guild}</span>
        </div>
        <Stripes recap={recap} height={330} />
      </div>
    </Dark>
  );
}

// --- Parts ---------------------------------------------------------------------------------------

const column: CSSProperties = { display: 'flex', flexDirection: 'column' };
/** For the guild's name, which is as long as its admin made it. */
const oneLine: CSSProperties = {
  display: 'block',
  minWidth: 0,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
};
const frame: CSSProperties = {
  ...column,
  width: CARD_WIDTH,
  height: CARD_HEIGHT,
  justifyContent: 'space-between',
  fontFamily: 'Geist',
  fontWeight: 400,
};

function Dark({ children }: { children: ReactNode }) {
  return <div style={{ ...frame, background: INK, color: PAPER }}>{children}</div>;
}

/** A card in one colour, with the character and the guild at its foot. */
function Flood({
  recap,
  guild,
  background,
  ink = INK,
  children,
}: {
  recap: YearRecap;
  guild: string;
  background: string;
  ink?: string;
  children: ReactNode;
}) {
  return (
    <div style={{ ...frame, background, color: ink, padding: PAD }}>
      {children}
      <div
        style={{ display: 'flex', justifyContent: 'space-between', fontSize: 30, fontWeight: 600 }}
      >
        <span style={{ flexShrink: 0, marginRight: 40 }}>{recap.account.name}</span>
        <span style={oneLine}>{`${guild}, ${recap.year}`}</span>
      </div>
    </div>
  );
}

function Picture({
  picture,
  width,
  height,
}: {
  picture: CardPicture | undefined;
  width: number;
  height: number;
}) {
  if (!picture) return <div style={{ display: 'flex', width, height }} />;
  const scale = Math.min(width / picture.width, height / picture.height);
  return (
    <div style={{ display: 'flex', width, height, alignItems: 'center', justifyContent: 'center' }}>
      <img src={picture.src} width={picture.width * scale} height={picture.height * scale} />
    </div>
  );
}

function Fact({
  fact: [picture, value, label],
  pictures,
}: {
  fact: [picture: string, value: string, label: string];
  pictures: CardProps['pictures'];
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', width: INNER / 2, height: 154 }}>
      <div
        style={{
          display: 'flex',
          width: 92,
          height: 92,
          marginRight: 20,
          borderRadius: 18,
          background: '#4a4a4a',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Picture picture={pictures.get(picture)} width={66} height={66} />
      </div>
      <div style={{ ...column, width: INNER / 2 - 124 }}>
        <span style={{ fontSize: 54, fontWeight: 900, letterSpacing: -2, lineHeight: 1 }}>
          {value}
        </span>
        <span style={{ fontSize: 27, color: QUIET, marginTop: 8, lineHeight: 1.15 }}>{label}</span>
      </div>
    </div>
  );
}

/** The year as a stripe per day; the height goes with the root of the XP, so quiet days still show. */
function Stripes({ recap, height }: { recap: YearRecap; height: number }) {
  const { days } = recap;
  const max = Math.max(1, ...days.map((d) => d.xp));
  // A character's first days would be a few huge slabs: at least 30 places.
  const step = CARD_WIDTH / Math.max(30, days.length);
  const gap = step > 6 ? 3 : step * 0.25;
  return (
    <svg width={CARD_WIDTH} height={height} viewBox={`0 0 ${CARD_WIDTH} ${height}`}>
      {days.map(({ day, xp, skill }, i) => {
        const h = skill === null ? 8 : Math.max(24, Math.sqrt(xp / max) * height);
        return (
          <rect
            key={day}
            x={i * step}
            y={height - h}
            width={step - gap}
            height={h}
            fill={skill === null ? '#1d1d1d' : skillColor(skill, true)}
          />
        );
      })}
    </svg>
  );
}
