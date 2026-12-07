/**
 * The public API v1's schemas (handoff §13, D-71, D-75, D-77), one source of truth for three things:
 * - parsing every endpoint's query and path parameters (strict: a malformed value is a ZodError, which
 *   handleApi answers 400 `invalid_request` with field details; unknown parameters are ignored, so
 *   adding one later stays compatible);
 * - the OpenAPI document (openapi.ts: `io: 'input'` for parameters, `io: 'output'` for responses);
 * - the route tests, which parse every real response body with its schema, so the docs can't drift
 *   from what the routes send.
 *
 * Wire names are snake_case for every key the hub defines (D-77); keys that are data (skill, slot,
 * item and account names, an event's `data`) pass through as they are (wire.ts maps them). Caps are
 * @hub/server's exported limits, so the docs state the numbers the server enforces; the read models
 * re-validate everything anyway.
 */
import {
  ACTIVITY_KINDS,
  CATEGORIES,
  HISCORE_MODES,
  KNOWN_EVENT_TYPES,
  TRAIL_STEPS,
} from '@hub/core';
import { API_KEY_KINDS, SESSION_END_REASONS } from '@hub/db';
import {
  COLLECTION_LOG_DEFAULT_LIMIT,
  COLLECTION_LOG_ITEM_MAX_LENGTH,
  COLLECTION_LOG_ITEM_MIN_LENGTH,
  COLLECTION_LOG_LOOKUP_ITEMS,
  COLLECTION_LOG_MAX_LIMIT,
  COLLECTION_LOG_SOURCE_MAX_LENGTH,
  DAY_MAX_DAYS,
  DAY_MAX_EVENTS,
  DAY_MAX_PLACES,
  DAY_TOP_EVENTS,
  DISCORD_ID_PATTERN,
  EVENTS_DEFAULT_LIMIT,
  EVENTS_MAX_LIMIT,
  EVENT_SEARCH_MAX_LENGTH,
  EVENT_SEARCH_MIN_LENGTH,
  GAINS_PERIODS,
  GUILD_COLLECTION_LOG_DEFAULT_LIMIT,
  GUILD_COLLECTION_LOG_MAX_LIMIT,
  HISTORY_DEFAULT_DAYS,
  KILLS_LEADERBOARD_PERIODS,
  LEADERBOARD_PERIODS,
  LOCATIONS_DEFAULT_HOURS,
  LOOT_LEADERBOARD_DEFAULT_LIMIT,
  LOOT_LEADERBOARD_MAX_LIMIT,
  MAX_BULK_ACCOUNTS,
  MAX_BULK_ACCOUNTS_SERVICE,
  MAX_LIST_PARAM,
  MAX_LOCATION_POINTS,
  MAX_LOCATION_POINTS_PER_RESPONSE,
  MAX_SERIES_POINTS,
  MAX_SLOTS_PER_ACCOUNT,
  MAX_XP_SKILLS,
  PROGRESS_DEFAULT_RANGE,
  PROGRESS_MAX_ACTIVITIES,
  PROGRESS_RANGES,
  SNAPSHOT_SINCE_OVERLAP_MS,
  XP_DEFAULT_DAYS,
  XP_RESOLUTIONS,
  decodeEventsCursor,
  decodeEventsRangeCursor,
} from '@hub/server';
import { z } from 'zod';
import { accountId as accountIdItem, isoInstant as instant } from '@/lib/query';

// ─── Parameters ────────────────────────────────────────────────────────────────────────────────

/** The `{id}` path parameter. A value that can't be an id is answered 404 like an unknown one (D-70). */
export const AccountPath = z.object({
  id: accountIdItem.meta({
    description: "The account's public id (opaque, base62), as `id` in `/accounts`.",
    example: '4fT9kQ2mXa7B',
  }),
});

/**
 * The `{discord_id}` path parameter of /members/{discord_id} (D-100). A value that can't be a
 * Discord user id is a 400 for a service key, never a 404: the read model checks it with the same
 * pattern, after it has answered a user key.
 */
export const MemberPath = z.object({
  discord_id: z.string().regex(DISCORD_ID_PATTERN, 'not a Discord user id').meta({
    description: 'A Discord user id (a snowflake): 15 to 22 digits.',
    example: '100000000000000042',
  }),
});

/**
 * A comma-separated list (`skills=attack,defence`): entries trimmed, duplicates dropped (first kept),
 * then at most `max` entries (the server's cap, counted as it counts them). An empty value is an
 * empty list, which each endpoint treats like the parameter being absent; an empty entry (`a,,b`) is
 * an error.
 */
function csv(item: z.ZodString, max?: number, min = 0) {
  let list = z.array(item.min(1, 'empty value'));
  if (min > 0) list = list.min(min, `must list at least ${min}`);
  if (max !== undefined) list = list.max(max, `at most ${max} values`);
  return z
    .string()
    .transform((s) => (s === '' ? [] : [...new Set(s.split(',').map((v) => v.trim()))]))
    .pipe(list);
}

/** A whole number in [min, max] written as plain digits. */
function wholeNumber(min: number, max: number) {
  return z
    .string()
    .regex(/^\d{1,16}$/, 'must be a whole number')
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));
}

const from = instant.optional();
const to = instant.optional();

function rangeShape(defaultDays: number, span = `${defaultDays} days`) {
  return {
    from: from.meta({
      description: `Start of the range (ISO-8601 date-time). Default: \`to\` − ${span}.`,
    }),
    to: to.meta({ description: 'End of the range (ISO-8601 date-time). Default: now.' }),
  };
}

/** GET /accounts. */
export const AccountsQuery = z.object({
  names: csv(z.string())
    .optional()
    .meta({
      description: `Comma-separated display names, matched case-insensitively the way the game does (at most ${MAX_LIST_PARAM}). With \`names\` and/or \`ids\`, only matching accounts are returned; names that match nothing are simply absent.`,
      example: 'Zezima,Lynx Titan',
    }),
  ids: csv(accountIdItem, MAX_LIST_PARAM)
    .optional()
    .meta({ description: `Comma-separated account ids (at most ${MAX_LIST_PARAM}).` }),
  online: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional()
    .meta({
      description:
        '`true`: only accounts in game now; `false`: only accounts known to be offline. Accounts whose `activity` the key can’t read never pass this filter.',
    }),
});

/** GET /snapshot. */
export const SnapshotQuery = z.object({
  since: instant.optional().meta({
    description: `Only accounts that changed after this time (pass the previous response’s \`meta.last_modified\`). Accounts changed up to ${SNAPSHOT_SINCE_OVERLAP_MS / 1000} s before it are sent again (late commits), and accounts whose \`activity\` the key can’t read are always sent.`,
  }),
});

const skillsParam = csv(z.string(), MAX_XP_SKILLS)
  .optional()
  .meta({
    description: `Comma-separated skill names, case-insensitive (\`attack,defence\`, \`overall\`); at most ${MAX_XP_SKILLS}. Default: Overall. An unknown skill is a 400.`,
  });

const resolutionParam = z
  .enum(XP_RESOLUTIONS)
  .optional()
  .meta({
    description: `Bucket size. \`auto\` (default): 5m up to 7 days, 1h up to 90 days, 1d beyond. The hub picks a coarser one when the range would have more than ${MAX_SERIES_POINTS} points, or starts before the 5-minute tier’s retention.`,
  });

/** GET /accounts/{id}/xp. */
export const XpQuery = z.object({
  skills: skillsParam,
  resolution: resolutionParam,
  ...rangeShape(XP_DEFAULT_DAYS),
});

/**
 * The `accounts` list of a bulk request (`/xp`, `/locations`, D-92): parsed up to the service
 * keys' cap; the read model refuses more than MAX_BULK_ACCOUNTS for a user key (400).
 */
function bulkAccountsParam(category: string) {
  return csv(accountIdItem, MAX_BULK_ACCOUNTS_SERVICE, 1).meta({
    description: `Comma-separated account ids: 1 to ${MAX_BULK_ACCOUNTS} with a user key, 1 to ${MAX_BULK_ACCOUNTS_SERVICE} with a service key. Each must be one whose \`${category}\` the key may read, else 404.`,
  });
}

/** GET /xp. */
export const XpMultiQuery = z.object({
  accounts: bulkAccountsParam('stats'),
  skills: skillsParam,
  resolution: resolutionParam,
  ...rangeShape(XP_DEFAULT_DAYS),
});

/** GET /accounts/{id}/gains. */
export const GainsQuery = z.object({
  period: z.enum(GAINS_PERIODS).optional().meta({
    description:
      '`day` = since local midnight in the key creator’s time zone (their hub settings); `week`/`month`/`year` = the last 7/30/365 days. Default `day`. Not together with `from`/`to`.',
  }),
  from: from.meta({ description: 'An explicit range instead of `period`.' }),
  to: to.meta({ description: 'With `from`; default now.' }),
});

/** An `item` or `npc` search on /events (D-136): trimmed, white space folded, a length range. */
const searchText = z
  .string()
  .transform((s) => s.trim().replace(/\s+/g, ' '))
  .pipe(z.string().min(EVENT_SEARCH_MIN_LENGTH).max(EVENT_SEARCH_MAX_LENGTH));

/** What an event's `type` can be, for the descriptions: the known types, as stored, and the rest. */
const EVENT_TYPE_NAMES = `${KNOWN_EVENT_TYPES.join(', ')}, or an unknown plugin type as sent`;

/**
 * GET /events: the cursor feed, or with `from`/`to` the events of a time range (D-98). Either kind
 * of cursor parses; the read models refuse the other mode's (400).
 */
export const EventsQuery = z.object({
  cursor: z
    .string()
    .refine(
      (c) => c === 'now' || decodeEventsCursor(c) !== null || decodeEventsRangeCursor(c) !== null,
      'not a cursor from this feed',
    )
    .optional()
    .meta({
      description:
        'Without `from`/`to`: omitted, the newest `limit` events and a cursor after them; `now`, no events, only the current cursor (start following from here); otherwise a `meta.next_cursor` from an earlier response, for the events after it, oldest first. With `from`/`to`: omitted for the first (newest) page, then the previous page’s `meta.next_cursor`. Cursors are opaque, and one mode’s cursor is a 400 in the other.',
    }),
  types: csv(z.string())
    .optional()
    .meta({
      description: `Comma-separated event types: ${EVENT_TYPE_NAMES}. Default: every type.`,
      example: 'loot,level_up',
    }),
  accounts: csv(accountIdItem, MAX_LIST_PARAM)
    .optional()
    .meta({
      description: `Comma-separated account ids (at most ${MAX_LIST_PARAM}); each must be one whose \`events\` the key may read, else 404. Default: every such account.`,
    }),
  min_value: wholeNumber(0, Number.MAX_SAFE_INTEGER).optional().meta({
    description: 'Only events with `value_gp` ≥ this (events without a value are left out).',
  }),
  item: searchText.optional().meta({
    description:
      'Only `loot` and `pk_loot` events with an item whose name contains this, case-insensitive: any item of the drop, not only `item_id`. A hub from before this parameter ignores it.',
    example: 'Tumeken',
  }),
  npc: searchText.optional().meta({
    description:
      'Only `loot` and `pk_loot` (the drop’s source), `death` (the killer) and `superior_spawn` events whose NPC name contains this, case-insensitive.',
    example: 'Zulrah',
  }),
  limit: wholeNumber(1, EVENTS_MAX_LIMIT)
    .optional()
    .meta({
      description: `Events per page, 1 to ${EVENTS_MAX_LIMIT}. Default ${EVENTS_DEFAULT_LIMIT}.`,
    }),
  from: from.meta({
    description: `With \`from\` and/or \`to\`, the request reads a time range instead of following the feed: the events with \`occurred_at\` from \`from\` to \`to\` (both included), newest first. Default: \`to\` − ${HISTORY_DEFAULT_DAYS} days.`,
  }),
  to: to.meta({ description: 'End of the range (ISO-8601 date-time). Default: now.' }),
});

/** Open `/events/stream` streams per key in one process (D-145). */
export const EVENTS_STREAM_MAX_PER_KEY = 3;

/** GET /events/stream (D-145): the feed's filters; no cursor, limit or range. */
export const EventsStreamQuery = EventsQuery.pick({ types: true, accounts: true, min_value: true });

/** GET /accounts/{id}/sessions, /equipment-history, /wealth. */
export const HistoryQuery = z.object(rangeShape(HISTORY_DEFAULT_DAYS));

/** The trail's own default range: it holds a point per tile, so 24 hours instead of 30 days (D-102). */
const locationsRange = rangeShape(LOCATIONS_DEFAULT_HOURS / 24, `${LOCATIONS_DEFAULT_HOURS} hours`);

/** GET /accounts/{id}/locations. */
export const LocationsQuery = z.object(locationsRange);

/** GET /locations. */
export const LocationsMultiQuery = z.object({
  accounts: bulkAccountsParam('location_history'),
  ...locationsRange,
});

const localDate = z.iso.date();

/** GET /accounts/{id}/day. */
export const DayQuery = z.object({
  date: localDate.optional().meta({
    description:
      'One date (`YYYY-MM-DD`) in the key creator’s time zone (UTC for a service key). Default: today. Not with `from`/`to`.',
    example: '2026-11-02',
  }),
  from: localDate.optional().meta({
    description: `The first date of a range, with \`to\`: at most ${DAY_MAX_DAYS} dates.`,
  }),
  to: localDate.optional().meta({ description: 'The last date of the range, included.' }),
});

/** A `from`/`to` of /progress: a date in the key creator's time zone, or an instant. */
const dateOrInstant = z.union([
  localDate,
  z.iso.datetime({ offset: true, error: 'must be a date or an ISO-8601 date-time' }),
]);

/** GET /accounts/{id}/progress. */
export const ProgressQuery = z.object({
  range: z
    .enum(PROGRESS_RANGES)
    .optional()
    .meta({
      description: `A preset ending now: \`today\` (since local midnight in the key creator’s time zone, UTC for a service key), \`7d\`, \`30d\`, \`90d\` or \`1y\`. Default \`${PROGRESS_DEFAULT_RANGE}\`. Not with \`from\`/\`to\`.`,
    }),
  from: dateOrInstant.optional().meta({
    description:
      'A custom range instead, with `to`: dates (`YYYY-MM-DD`, both included, in the key creator’s time zone) or ISO-8601 date-times. At most 366 days; a longer one keeps its end.',
    example: '2026-10-26',
  }),
  to: dateOrInstant.optional().meta({ description: 'The end of the custom range.' }),
});

/** GET /hiscores. */
export const HiscoresMultiQuery = z.object({
  accounts: csv(accountIdItem, MAX_BULK_ACCOUNTS_SERVICE)
    .optional()
    .meta({
      description: `Comma-separated account ids: up to ${MAX_BULK_ACCOUNTS} with a user key, ${MAX_BULK_ACCOUNTS_SERVICE} with a service key, each one whose \`hiscores\` the key may read, else 404. Without it (or empty): every visible account whose \`hiscores\` the key reads, sorted by name.`,
    }),
});

/** GET /accounts/{id}/collection-log. */
export const AccountCollectionLogQuery = z.object({
  source: z
    .string()
    .trim()
    .min(1, 'empty value')
    .max(COLLECTION_LOG_SOURCE_MAX_LENGTH)
    .optional()
    .meta({
      description:
        'Only the slots that came with a drop from this source, case-insensitive (`Zulrah`). Slots without a source (pets, shop rewards) never match.',
      example: 'Zulrah',
    }),
  since: instant.optional().meta({
    description: 'Only slots logged at or after this time (ISO-8601 date-time).',
  }),
  limit: wholeNumber(1, COLLECTION_LOG_MAX_LIMIT)
    .optional()
    .meta({
      description: `Slots to list, newest first, 1 to ${COLLECTION_LOG_MAX_LIMIT}. Default ${COLLECTION_LOG_DEFAULT_LIMIT}. \`groups\` still counts every slot that matched.`,
    }),
});

/** GET /collection-log. */
export const CollectionLogQuery = z.object({
  item: z
    .string()
    .transform((s) => s.trim().replace(/\s+/g, ' '))
    .pipe(z.string().min(COLLECTION_LOG_ITEM_MIN_LENGTH).max(COLLECTION_LOG_ITEM_MAX_LENGTH))
    .optional()
    .meta({
      description: `Who has it: a part of an item name, case-insensitive, ${COLLECTION_LOG_ITEM_MIN_LENGTH} to ${COLLECTION_LOG_ITEM_MAX_LENGTH} characters (\`shadow\` finds Tumeken's shadow). Fills \`items\`, at most ${COLLECTION_LOG_LOOKUP_ITEMS} of them, the most holders first.`,
      example: 'Tumeken',
    }),
  accounts: csv(accountIdItem, MAX_BULK_ACCOUNTS_SERVICE)
    .optional()
    .meta({
      description: `Comma-separated account ids: only these, up to ${MAX_BULK_ACCOUNTS} with a user key, ${MAX_BULK_ACCOUNTS_SERVICE} with a service key, each one the guild board could list (the key reads its \`events\` or \`hiscores\` and it isn’t hidden from the guild), else 404. Default: every such account.`,
    }),
  limit: wholeNumber(1, GUILD_COLLECTION_LOG_MAX_LIMIT)
    .optional()
    .meta({
      description: `Board rows, 1 to ${GUILD_COLLECTION_LOG_MAX_LIMIT}. Default ${GUILD_COLLECTION_LOG_DEFAULT_LIMIT}.`,
    }),
});

/** The `period` of both leaderboards (/leaderboards/gains and /leaderboards/loot). */
const leaderboardPeriod = z.enum(LEADERBOARD_PERIODS).optional().meta({
  description:
    '`day` = since local midnight in the key creator’s time zone; `week`/`month` = the last 7/30 days. Default `day`.',
});

/** GET /leaderboards/gains. */
export const LeaderboardQuery = z.object({
  skill: z.string().min(1, 'empty value').optional().meta({
    description:
      'One skill, case-insensitive (`overall` works). Without it: Overall first, then every skill anyone gained XP in.',
  }),
  period: leaderboardPeriod,
});

/** GET /leaderboards/loot. */
export const LootLeaderboardQuery = z.object({
  period: leaderboardPeriod,
  limit: wholeNumber(1, LOOT_LEADERBOARD_MAX_LIMIT)
    .optional()
    .meta({
      description: `Drops to return, 1 to ${LOOT_LEADERBOARD_MAX_LIMIT}. Default ${LOOT_LEADERBOARD_DEFAULT_LIMIT}.`,
    }),
});

/** GET /leaderboards/kills. */
export const KillsLeaderboardQuery = z.object({
  boss: z.string().trim().min(1, 'empty value').max(64).optional().meta({
    description:
      'One boss, as the hiscores name it, case-insensitive (`zulrah`). Without it: every boss anyone gained kills of.',
    example: 'Zulrah',
  }),
  period: z.enum(KILLS_LEADERBOARD_PERIODS).optional().meta({
    description: '`week` = the last 7 days, `month` = the last 30. Default `week`.',
  }),
});

// ─── Responses ─────────────────────────────────────────────────────────────────────────────────

const timestamp = z.iso.datetime().meta({ description: 'ISO-8601 UTC.' });
const int = z.number().int();
const category = z.enum(CATEGORIES);

export const AccountRef = z
  .object({
    id: z.string().meta({ description: 'Public account id.' }),
    name: z.string().meta({ description: 'Current display name.' }),
  })
  .meta({ description: 'An account: its public id and current display name.' });

export const Owner = z
  .object({
    name: z.string().meta({ description: 'The owner’s display name on the hub.' }),
    discord_id: z
      .string()
      .nullable()
      .meta({ description: 'The owner’s Discord user id; null for a user without one.' }),
  })
  .meta({
    description:
      'The account’s owner, as the guild page shows them to every member: for linking hub accounts to people. Never a contributor.',
  });

export const Meter = z.object({ current: int, max: int }).meta({
  description: 'HP or prayer: the current (boosted, so it can exceed max) and the maximum.',
});

export const Item = z
  .object({
    id: int,
    name: z.string().nullable().meta({ description: 'null when the plugin didn’t send a name.' }),
    quantity: int,
    ge_price: int.meta({ description: 'Per-unit Grand Exchange price.' }),
    ha_price: int
      .nullable()
      .meta({ description: 'Per-unit high-alchemy value; null when not sent.' }),
    equipment_slot: z
      .string()
      .nullable()
      .meta({ description: 'HEAD, CAPE, WEAPON, … on equipment items; null in the inventory.' }),
    inventory_slot: int.nullable().meta({
      description:
        'Inventory slot 0–27 (left to right, then top to bottom) on inventory items from plugin 1.5.1; null from older plugins and on equipment.',
    }),
  })
  .meta({ description: 'An item as the plugin sent it (inventory: one entry per occupied slot).' });

export const Skill = z.object({
  skill: z.string().meta({
    description: 'The plugin’s skill name ("Attack", …); "Overall" is derived by the hub.',
  }),
  level: int.meta({ description: 'As sent: virtual above 99. For Overall, the real total level.' }),
  real_level: int.meta({ description: 'min(level, 99); for Overall the real total level.' }),
  xp: int,
});

const skillsShape = {
  total_level: int.meta({ description: 'Σ min(level, 99), as the game shows it.' }),
  overall_xp: int,
  skills: z.array(Skill).meta({ description: 'Overall first, then the in-game grid order.' }),
};
export const Skills = z.object(skillsShape);

const itemsShape = {
  items: z.array(Item),
  value: int.meta({ description: 'Σ ge_price × quantity.' }),
};
export const Items = z.object(itemsShape);

const presenceShape = {
  online: z.boolean().meta({ description: 'In game now.' }),
  world: int.nullable().meta({ description: 'Last known world, also while offline.' }),
  special_world: z
    .boolean()
    .meta({ description: 'The last known world is a special one (league, deadman, …).' }),
  game_state: z
    .string()
    .nullable()
    .meta({ description: 'Last game state as sent (LOGGED_IN, LOGIN_SCREEN, HOPPING, …).' }),
  last_seen: timestamp.meta({
    description: 'When the hub last received anything for the account.',
  }),
};

const ActivePrayers = z.array(z.string()).meta({
  description:
    'The prayers that are on, as RuneLite `Prayer` constant names (PROTECT_FROM_MELEE, PIETY, RP_TRINITAS, …) in prayer book order. [] when none is on or the account is offline; null until the plugin first sent them (plugin after 1.6.2).',
});

const vitalsShape = {
  hp: Meter.nullable(),
  prayer: Meter.nullable(),
  spellbook: z.string().nullable(),
  active_prayers: ActivePrayers.nullable(),
};

const nonNeg = int.min(0);
const SlayerTask = z
  .object({
    name: z.string().nullable().meta({
      description:
        'The task as the game names it ("Abyssal demons", "Kraken"); null when the plugin could not look it up.',
    }),
    location: z
      .string()
      .nullable()
      .meta({ description: 'Konar\'s tasks only: where to kill them ("Catacombs of Kourend").' }),
    remaining: nonNeg.meta({ description: 'Kills left, at least 1.' }),
    amount: nonNeg.meta({
      description: 'The size of the task when it was assigned, never below `remaining`.',
    }),
  })
  .meta({ description: 'A slayer task.' });
const slayerStreak = (who: string) =>
  nonNeg.nullable().meta({ description: `${who}; null when the plugin did not send it.` });

/** The slayer state (D-141); `task` null between tasks. */
const slayerShape = {
  task: SlayerTask.nullable().meta({ description: 'The current task; null between tasks.' }),
  points: nonNeg.meta({ description: 'Slayer reward points.' }),
  streaks: z
    .object({
      normal: slayerStreak('Tasks in a row from every master but Krystilia and Mortimer'),
      wilderness: slayerStreak("Krystilia's (Wilderness) tasks in a row"),
      mortimer: slayerStreak("Mortimer's tasks in a row"),
    })
    .meta({
      description:
        "Task streaks: the game counts Krystilia's and Mortimer's tasks apart from the others. A cancelled task resets none.",
    }),
};
const Slayer = z.object(slayerShape);

const bankShape = {
  value: int.meta({ description: 'The bank’s GE value in gp when the plugin last read it.' }),
  read_at: timestamp.meta({
    description:
      'When the plugin read it: the bank is read while it is open, so this can be days old.',
  }),
};
const Bank = z.object(bankShape);

const percentOf = (what: string) =>
  int
    .min(0)
    .max(100)
    .meta({ description: `${what}, whole percent 0..100.` });
const StatusEffect = z
  .object({
    id: z.string().meta({
      description:
        'Fixed, `a-z 0-9 _`: RuneLite\'s GameTimer name in lower case ("stamina", "antifire", "divine_super_combat", "teleblock"). New ids can come with any plugin version: show an unknown one by its `name`.',
    }),
    name: z.string().meta({ description: 'Display name ("Stamina", "Divine super combat").' }),
    ends_at: z.string().meta({
      description:
        "When it ends (ISO time, the player's clock unless that was plainly wrong). The real end can be up to `precision_ms` earlier.",
    }),
    precision_ms: nonNeg.meta({
      description: 'How coarse `ends_at` is: the game counts most effects down in steps.',
    }),
  })
  .meta({ description: 'An effect that is running: a potion, an imbued heart, a teleblock, …' });

/** The status (D-143). */
const statusShape = {
  run_energy: percentOf('Run energy'),
  running: z.boolean().meta({ description: 'Whether run is turned on.' }),
  special_attack: percentOf('Special attack energy'),
  poison: z
    .object({
      type: z.enum(['none', 'poison', 'venom']),
      damage: nonNeg.nullable().meta({ description: 'The next hit; null with "none".' }),
    })
    .meta({
      description:
        'Poison or venom. Being immune is an effect (`antipoison`, `antivenom`), not a poison type. "none" while offline.',
    }),
  wilderness_level: int.min(1).nullable().meta({
    description:
      'The wilderness level; null outside the wilderness, while offline, and for a reader without `location_live`.',
  }),
  effects: z.array(StatusEffect).meta({
    description:
      "The effects running now, in the plugin's order; one whose end has passed is left out. [] while offline.",
  }),
};
const Status = z.object(statusShape);

const Region = z.string().nullable().meta({
  description:
    'The place, as the live map names it: a RuneLite region name ("Lumbridge", "Grand Exchange"), "Near …" for an unnamed region beside a named one, "Wilderness (level N)", "Ferox Enclave" or "An instance"; null where none applies. The names are in `/regions.json`.',
});

const locationShape = {
  x: int,
  y: int,
  plane: int,
  is_on_boat: z.boolean(),
  region: Region,
  stale: z.boolean().meta({
    description: 'No location received for more than 2 minutes: the player may be elsewhere now.',
  }),
};

/**
 * One section of GET /accounts/{id}: `{ shared: true, updated_at, …data }`, or `{ shared: false,
 * updated_at: null }` when the key may read the category but the plugin never sent the section.
 */
function section<S extends z.core.$ZodLooseShape>(shape: S, description: string) {
  return z
    .discriminatedUnion('shared', [
      z.object({
        shared: z.literal(true),
        updated_at: timestamp.meta({ description: 'When the hub last received this section.' }),
        ...shape,
      }),
      z.object({ shared: z.literal(false), updated_at: z.null() }),
    ])
    .optional()
    .meta({
      description: `${description} \`{ "shared": false, "updated_at": null }\` when the player’s plugin never sent it; the key omitted when the key can’t read the category on this account.`,
    });
}

const accountHead = {
  id: z.string(),
  name: z.string(),
  account_hash: z.string().optional().meta({
    description:
      'The plugin’s salted SHA-224 `accountHash`, the account’s identity for anything the plugin sends to. **Service keys only**; omitted for user keys.',
  }),
  type: int.nullable().meta({
    description: '0 normal, 1 IM, 2 UIM, 3 HCIM, 4 GIM, 5 HCGIM, 6 UGIM; null never sent.',
  }),
  type_label: z.string().meta({ description: '"Normal", "Ironman", … ("Unknown" for null).' }),
  owner: Owner.nullable().meta({
    description:
      'The account’s owner; null when it has none or the owner is no longer an active member.',
  }),
};

const categoriesField = z
  .array(category)
  .meta({ description: 'What this key may read on this account right now.' });

// GET /me
const MeData = z.object({
  key: z.object({
    id: z.uuid(),
    kind: z.enum(API_KEY_KINDS).meta({
      description:
        '`user`: a member’s own key, reading what its creator may see. `service`: an integration key an admin created; it belongs to nobody and reads what the guild audience sees (accounts and categories shared with the guild).',
    }),
    name: z.string(),
    prefix: z.string().meta({ description: 'The key is `ohub_<prefix>_<secret>`.' }),
    categories: z.array(category),
    account_scope: z.enum(['all_visible', 'list']).meta({
      description:
        '`all_visible`: every account the creator can see, evaluated on every request; `list`: an explicit list. Always `all_visible` for a service key.',
    }),
    rate_limit_per_minute: int.min(1).meta({
      description: 'Requests this key may make per sliding minute (`X-RateLimit-Limit`).',
    }),
    expires_at: timestamp.nullable(),
  }),
  user: z
    .object({ name: z.string() })
    .nullable()
    .meta({ description: 'The key’s creator; null for a service key.' }),
  visible_accounts: int.min(0).meta({ description: 'Accounts the key can see right now.' }),
});

// GET /members/{discord_id}
const MemberData = z.object({
  discord_id: z.string().meta({ description: 'The Discord user id that was asked about.' }),
  member: z.boolean().meta({
    description:
      'True when a hub user with this Discord id exists and is active. False for an id the hub doesn’t know and for a user who left the guild or was removed: the two are indistinguishable.',
  }),
  is_admin: z.boolean().meta({
    description:
      'The member’s admin flag on the hub, for a service’s own admin pages; it widens nothing a key can read. Always false when `member` is false.',
  }),
  name: z.string().nullable().meta({
    description: 'The member’s display name on the hub; null when `member` is false.',
  }),
});

// GET /accounts
export const AccountSummary = z.object({
  ...accountHead,
  online: z.boolean().nullable().meta({ description: 'In game now; null without `activity`.' }),
  world: int.nullable().meta({ description: 'Last known world; null without `activity`.' }),
  last_seen: timestamp.nullable().meta({ description: 'null without `activity`.' }),
});
const AccountsData = z.array(AccountSummary);

// GET /accounts/{id}
export const AccountDetail = z.object({
  ...accountHead,
  first_seen: timestamp.meta({ description: 'When the hub first saw the account.' }),
  categories: categoriesField,
  presence: section(presenceShape, '`activity`.'),
  vitals: section(vitalsShape, '`activity`: HP, prayer, spellbook, active prayers.'),
  slayer: section(
    slayerShape,
    '`activity`: the slayer task, points and streaks as the plugin last sent them (plugin after 1.6.2). A task stays assigned while the player is offline, so it is shown offline too.',
  ),
  status: section(
    statusShape,
    '`activity`: run energy, special attack, poison or venom, the wilderness level and the running effects (potions, teleblock, …) as they stand now (plugin after 1.6.3). Offline only the run energy and special attack are kept.',
  ),
  skills: section(
    skillsShape,
    '`stats`. Without `activity`, `updated_at` is cut to the UTC day (the exact time would be the last-seen time).',
  ),
  location: section(locationShape, '`location_live`.'),
  equipment: section(itemsShape, '`equipment`: worn items.'),
  inventory: section(itemsShape, '`inventory`.'),
  bank: section(
    bankShape,
    '`inventory`: the bank’s value as the plugin last read it (plugin 1.6.3 and later, D-146). `updated_at` is the reading’s time, cut to the UTC day without `activity`.',
  ),
});

// GET /snapshot
export const SnapshotLocation = z.object({
  ...locationShape,
  updated_at: timestamp,
});

const inActivity = (description?: string) => ({
  description: `\`activity\`${description ? `: ${description}` : ''}. Omitted without it.`,
});

export const SnapshotAccount = z.object({
  ...accountHead,
  categories: categoriesField,
  online: z.boolean().optional().meta(inActivity('in game now')),
  world: int.nullable().optional().meta(inActivity('last known world')),
  special_world: z.boolean().optional().meta(inActivity()),
  world_types: z
    .array(z.string())
    .nullable()
    .optional()
    .meta(
      inActivity(
        'the last world’s types as the plugin sent them (MEMBERS, PVP, SEASONAL, …); null when never sent',
      ),
    ),
  game_state: presenceShape.game_state
    .optional()
    .meta(
      inActivity(
        'last game state as sent (LOGGED_IN, LOGIN_SCREEN, HOPPING, …); null once an in-game state timed out',
      ),
    ),
  last_seen: timestamp.optional().meta(inActivity('when the hub last heard from the account')),
  hp: Meter.nullable().optional().meta(inActivity()),
  prayer: Meter.nullable().optional().meta(inActivity()),
  spellbook: z.string().nullable().optional().meta(inActivity()),
  active_prayers: ActivePrayers.nullable().optional().meta(inActivity()),
  slayer: Slayer.nullable()
    .optional()
    .meta(inActivity('the slayer task, points and streaks; null until the plugin first sent them')),
  status: Status.nullable()
    .optional()
    .meta(
      inActivity(
        'run energy, special attack, poison, the wilderness level and the running effects; null until the plugin first sent them',
      ),
    ),
  location: SnapshotLocation.nullable().optional().meta({
    description:
      '`location_live`: null when never sent, omitted without the category. `stale` after 2 minutes without a location.',
  }),
  skills: Skills.nullable()
    .optional()
    .meta({ description: '`stats`: null when never sent, omitted without the category.' }),
  equipment: Items.nullable()
    .optional()
    .meta({ description: '`equipment`: null when never sent, omitted without the category.' }),
  inventory: Items.nullable()
    .optional()
    .meta({ description: '`inventory`: null when never sent, omitted without the category.' }),
  bank: Bank.nullable().optional().meta({
    description:
      '`inventory`: the bank’s value as the plugin last read it (D-146); null when never sent, omitted without the category.',
  }),
});
const SnapshotData = z.array(SnapshotAccount);

// XP
const resolution = z.enum(['5m', '1h', '1d']);
export const XpSeries = z.object({
  account: AccountRef,
  resolution: resolution.meta({ description: 'The resolution used.' }),
  from: timestamp,
  to: timestamp,
  series: z.array(
    z.object({
      skill: z.string(),
      points: z.array(z.tuple([timestamp, int])).meta({
        description:
          '[bucket start, XP at the end of that bucket], ascending. XP only changes where a point is; the value in effect at `from` is carried in as a first point at the range start.',
      }),
    }),
  ),
});
const XpMultiData = z.object({
  resolution,
  from: timestamp,
  to: timestamp,
  accounts: z.array(XpSeries).meta({ description: 'In request order.' }),
});

const GainsData = z.object({
  account: AccountRef,
  period: z.enum(GAINS_PERIODS).nullable().meta({ description: 'null for an explicit from/to.' }),
  from: timestamp,
  to: timestamp,
  gains: z
    .array(z.object({ skill: z.string(), xp: int }))
    .meta({ description: 'Every skill the account has, Overall first, then the grid order.' }),
});

// GET /events
export const Event = z.object({
  id: z.uuid().meta({ description: 'Public event id (uuid v7).' }),
  type: z.string().meta({
    description: `${EVENT_TYPE_NAMES}.`,
  }),
  account: AccountRef,
  occurred_at: timestamp.meta({
    description: 'The plugin’s time, clamped to [received − 15 min, received].',
  }),
  received_at: timestamp,
  value_gp: int.nullable().meta({ description: 'Loot value in GP where the type has one.' }),
  item_id: int.nullable(),
  npc_id: int.nullable(),
  skill: z.string().nullable(),
  level: int.nullable(),
  tier: z.string().nullable(),
  points: int.nullable(),
  special_world: z.boolean(),
  data: z.record(z.string(), z.unknown()).meta({
    description:
      'The event as the plugin sent it (`{type, data, eventId, timestamp}`), passed through unchanged: its shape depends on `type`. `data.location` (deaths, superior spawns) is removed unless the key reads `location_live` or `location_history` on the account.',
  }),
  title: z.string().meta({ description: 'Short title, e.g. "Loot".' }),
  line: z.string().meta({
    description: 'One line, e.g. "Zezima received Dragon warhammer (38.2M) from Lizardman shaman".',
  }),
});
const EventsData = z.array(Event);

// Histories
const historyHead = { account: AccountRef, from: timestamp, to: timestamp };

const SessionsData = z.object({
  ...historyHead,
  sessions: z
    .array(
      z.object({
        id: z.string(),
        started_at: timestamp,
        ended_at: timestamp.nullable().meta({ description: 'null while the session is open.' }),
        last_seen_at: timestamp,
        duration_ms: int.min(0),
        worlds: z.array(int),
        end_reason: z.enum(SESSION_END_REASONS).nullable(),
      }),
    )
    .meta({ description: 'Sessions overlapping the range, newest first.' }),
});

const EquipmentHistoryData = z.object({
  ...historyHead,
  changes: z
    .array(
      z.object({
        changed_at: timestamp,
        items: z.array(Item).meta({ description: 'The whole worn set after the change.' }),
      }),
    )
    .meta({ description: 'Newest first.' }),
});

const WealthData = z.object({
  ...historyHead,
  days: z
    .array(
      z.object({
        day: z.iso.date().meta({ description: 'UTC day.' }),
        last_value: int.meta({
          description:
            'Wealth at the day’s last update (GE): inventory and equipment, plus the bank as the plugin last read it (`bank_value`).',
        }),
        max_value: int.meta({ description: 'The day’s highest wealth.' }),
        bank_value: int.nullable().meta({
          description:
            'The bank value counted in `last_value`; null on days before the plugin sent one (plugin `player.bank`).',
        }),
      }),
    )
    .meta({ description: 'Oldest first.' }),
});

const LocationPoint = z.object({
  at: timestamp,
  x: int,
  y: int,
  plane: int,
  world: int.nullable(),
  is_on_boat: z.boolean(),
  region: Region,
  via: z.enum(TRAIL_STEPS).nullable().meta({
    description:
      'How the player got here from the point before. `move`: walked, ran or sailed, within reach of the point before (stairs are a move to another plane). `entrance`: into or out of the underground, which lies 6400 tiles north of the surface. `house`: from one room of a player-owned house to another, walked although the coordinates jump. `instance`: the same between two rooms of the Gauntlet, the Corrupted Gauntlet or the Chambers of Xeric. `teleport`: anything else that wasn’t walked. `gap`: more than 5 minutes since the point before (offline, not sharing, or never delivered). Null on the first point of a trail when the point before it lies outside the range. Only `move` is a line to draw.',
  }),
});

const trailShape = {
  points: z.array(LocationPoint).meta({
    description:
      'Oldest first. Every tile a 1.6 plugin reported, at the time the plugin saw it; from an older plugin, one point a minute. A player standing still has one point a minute. `via` says for each point whether it was walked to.',
  }),
  truncated: z.boolean().meta({
    description:
      'True when the range holds more points than this trail may carry: these are the newest ones. Ask again with `to` set to the first point’s `at` for the ones before it.',
  }),
};

const LocationsData = z.object({ ...historyHead, ...trailShape });

// GET /locations
export const AccountLocations = z.object({ account: AccountRef, ...trailShape });
const LocationsMultiData = z.object({
  from: timestamp,
  to: timestamp,
  accounts: z.array(AccountLocations).meta({
    description: `In request order; each trail is what \`/accounts/{id}/locations\` returns, except that one response holds at most ${MAX_LOCATION_POINTS_PER_RESPONSE.toLocaleString('en-US')} points, shared equally between its accounts: with more than ${MAX_LOCATION_POINTS_PER_RESPONSE / MAX_LOCATION_POINTS} accounts a long trail is cut sooner.`,
  }),
});

const modeRank = int.nullable().meta({
  description:
    'Rank on the account’s own iron table (`mode`); null for `regular`, or when not listed there.',
});

export const Hiscores = z.object({
  account: AccountRef,
  status: z.enum(['ok', 'pending', 'not_found', 'mismatch']).meta({
    description:
      'The latest lookup. `ok`: found. `pending`: not looked up yet. `not_found`: the name isn’t on the hiscores (renamed, or too low to be ranked). `mismatch`: the hiscores had a skill lower than the plugin reported (they lag, or the name is someone else’s now). With `not_found` and `mismatch` the tables are those of the last lookup that was `ok`.',
  }),
  fetched_at: timestamp.nullable().meta({
    description:
      'When the tables were read; null while no lookup was `ok` (both lists are empty). Cut to the UTC day for a key that can’t read the account’s `activity`.',
  }),
  mode: z.enum(HISCORE_MODES).meta({
    description:
      'The iron table the account is ranked on besides the main one, from its account type; group irons are `regular`.',
  }),
  skills: z
    .array(
      z.object({
        skill: z.string().meta({ description: 'As Jagex writes it; Overall first.' }),
        level: int.meta({
          description: 'The real level (at most 99); the total level for Overall.',
        }),
        xp: int.nullable().meta({ description: 'Null when the hiscores don’t list it.' }),
        rank: int.nullable().meta({ description: 'Rank on the main table; null when not listed.' }),
        mode_rank: modeRank,
      }),
    )
    .meta({ description: 'Every skill on the main table, in Jagex’s order.' }),
  activities: z
    .array(
      z.object({
        activity: z.string().meta({
          description:
            'The row’s name as Jagex writes it (`Zulrah`, `Clue Scrolls (all)`, `LMS - Rank`).',
        }),
        kind: z.enum(ACTIVITY_KINDS).meta({
          description:
            '`clue` for the clue rows, `activity` for minigames, points and Collections Logged, `boss` for everything else (a row the hub doesn’t know counts as a boss).',
        }),
        score: int.min(1).meta({ description: 'The kill count, clue count, points or rating.' }),
        rank: int.nullable(),
        mode_rank: modeRank,
      }),
    )
    .meta({
      description:
        'The rows with a score above 0, in Jagex’s order. A missing row is below the hiscores’ threshold (5 kills for most bosses) or never done.',
    }),
});

// GET /accounts/{id}/collection-log and GET /collection-log (D-131)
const slotShape = {
  item: z.string().meta({ description: 'The item’s name as the game’s popup wrote it.' }),
  item_id: int.nullable().meta({
    description: 'The item id; null when the plugin couldn’t resolve the name.',
  }),
  kill_count: int.nullable().meta({
    description: 'The kill count the plugin read from the chat line before it; null without one.',
  }),
  value_gp: int.nullable().meta({ description: 'Grand Exchange value; 0 for untradeables.' }),
  logged_at: timestamp,
  source: z.string().nullable().meta({
    description:
      'The loot source of the drop within 10 seconds of it (`Zulrah`); null without one (a pet, a shop reward).',
  }),
};

export const CollectionLogSlot = z.object(slotShape).meta({
  description:
    'A collection log slot the hub saw logged (a `collection_log` event). The hub only sees slots logged since the account was paired, never on a special world, and lists an item once, at the first time.',
});

const AccountCollectionLogData = z.object({
  account: AccountRef,
  total: z
    .object({
      logged: int.nullable().meta({
        description:
          '"Collections Logged" on the official hiscores: the whole log’s count; null when not listed.',
      }),
      rank: int.nullable(),
      mode_rank: modeRank,
      mode: z.enum(HISCORE_MODES),
      fetched_at: timestamp.nullable().meta({
        description:
          'When the hiscores were read; null before the first lookup. Cut to the UTC day for a key that can’t read the account’s `activity`.',
      }),
      gained_30d: int.meta({ description: 'Its rise over the last 30 days.' }),
    })
    .nullable()
    .meta({ description: 'From the hiscores (`hiscores`); null without it.' }),
  slots: z
    .array(CollectionLogSlot)
    .nullable()
    .meta({
      description: `The slots the hub saw (\`events\`), newest first, filtered and cut at \`limit\` (\`meta.truncated\`); null without \`events\`. At most the newest ${MAX_SLOTS_PER_ACCOUNT.toLocaleString('en-US')} are read.`,
    }),
  groups: z
    .array(
      z.object({
        source: z.string().nullable().meta({ description: 'null: slots without a source.' }),
        count: int.min(1),
      }),
    )
    .nullable()
    .meta({
      description:
        'Every slot that matched the filters (not only those listed), counted by source: the most first, null last. Null without `events`.',
    }),
});

const GuildCollectionLogData = z.object({
  board: z
    .array(
      z.object({
        account: AccountRef,
        logged: int.nullable().meta({
          description:
            '"Collections Logged" on the hiscores; null without `hiscores` or when not listed.',
        }),
        gained_30d: int
          .nullable()
          .meta({ description: 'Its rise over 30 days; null without `hiscores`.' }),
        seen: int.nullable().meta({ description: 'Slots the hub saw; null without `events`.' }),
        latest: z
          .object({ item: z.string(), item_id: int.nullable(), logged_at: timestamp })
          .nullable()
          .meta({
            description: 'The newest slot seen; null without `events` or before the first.',
          }),
      }),
    )
    .meta({
      description:
        'Most logged first (the hiscores’ count, then the slots seen), at most `limit` (`meta.truncated`). An account with nothing to show is left out.',
    }),
  recent: z
    .array(z.object({ account: AccountRef, ...slotShape }))
    .meta({ description: 'The newest slots across these accounts, newest first, at most 12.' }),
  items: z
    .array(
      z.object({
        item: z.string(),
        item_id: int.nullable(),
        holders: z
          .array(
            z.object({ account: AccountRef, logged_at: timestamp, kill_count: int.nullable() }),
          )
          .meta({ description: 'First logged first.' }),
      }),
    )
    .nullable()
    .meta({
      description: `The \`item\` lookup: every matching item someone logged, the most holders first, at most ${COLLECTION_LOG_LOOKUP_ITEMS}; null without \`item\`.`,
    }),
});

const LeaderboardsData = z.object({
  period: z.enum(LEADERBOARD_PERIODS),
  from: timestamp,
  to: timestamp,
  leaderboards: z.array(
    z.object({
      skill: z.string(),
      entries: z
        .array(z.object({ rank: int.min(1), account: AccountRef, gain: int }))
        .meta({ description: 'Highest gain first, at most 10; only accounts that gained XP.' }),
    }),
  ),
});

const LootLeaderboardData = z.object({
  period: z.enum(LEADERBOARD_PERIODS),
  from: timestamp,
  to: timestamp,
  entries: z
    .array(
      z.object({
        rank: int.min(1),
        event: Event,
      }),
    )
    .meta({
      description:
        'Loot and PK loot with a value, not on a special world, that occurred in [from, to]: highest `value_gp` first (newest first on a tie), at most `limit`. Each `event` is exactly what `/events` serves.',
    }),
});

const KillsLeaderboardData = z.object({
  period: z.enum(KILLS_LEADERBOARD_PERIODS),
  from: timestamp,
  to: timestamp,
  leaderboards: z.array(
    z.object({
      boss: z.string().meta({ description: 'As the hiscores name it.' }),
      entries: z
        .array(z.object({ rank: int.min(1), account: AccountRef, kills: int.min(1) }))
        .meta({ description: 'Most kills first, at most 10; only accounts that gained kills.' }),
    }),
  ),
});

const ProgressActivity = z.object({
  name: z.string().meta({
    description: 'What the time went to: a skill, a boss, “Walking”, …; or “Other” for the rest.',
  }),
  ms: int.min(0),
});

const ProgressData = z.object({
  account: AccountRef,
  timezone: z.string().meta({
    description: 'The time zone days are in: the key creator’s, `UTC` for a service key.',
  }),
  range: z.enum([...PROGRESS_RANGES, 'custom']),
  from: timestamp,
  to: timestamp,
  playtime: z
    .object({
      sessions: int.min(0),
      online_ms: int.min(0).meta({ description: 'Time logged in.' }),
      active_ms: int.min(0).meta({
        description:
          'Time in 5-minute blocks with XP, a drop, a step, an inventory change or a gear change.',
      }),
      longest_ms: int.min(0).nullable().meta({ description: 'The longest session online.' }),
      activities: z.array(ProgressActivity).meta({
        description: `Where the time goes: active time per activity, most first, at most ${PROGRESS_MAX_ACTIVITIES} and “Other”.`,
      }),
      days: z
        .array(
          z.object({
            date: localDate,
            active_ms: int.min(0),
            activities: z.array(ProgressActivity),
          }),
        )
        .meta({ description: 'Days with active time, oldest first.' }),
    })
    .optional()
    .meta({ description: '`activity` and `stats`: play sessions and active time.' }),
  xp: z
    .object({
      gained: int.meta({ description: 'Overall XP gained in the range.' }),
      skills: z
        .array(
          z.object({
            skill: z.string(),
            level: int,
            xp: int,
            gained: int,
            xp_per_hour: int.nullable().meta({
              description:
                'Plugin XP per hour of active time spent on the skill; null without `activity` or such time.',
            }),
          }),
        )
        .meta({ description: 'Every skill, the most gained first.' }),
    })
    .optional()
    .meta({ description: '`stats`.' }),
  loot: z
    .object({
      gp: int.meta({ description: 'Value of the drops in the range (GE).' }),
      drops: int.min(0),
    })
    .optional()
    .meta({ description: '`events`.' }),
  bosses: z
    .object({
      kills: int.min(0).meta({ description: 'Boss kills gained in the range.' }),
      read_at: timestamp.nullable().meta({
        description:
          'When the hiscores were last read; cut to the UTC day without `activity`. Null if never.',
      }),
      list: z
        .array(
          z.object({
            boss: z.string(),
            kill_count: int,
            gained: int.min(0),
            rank: int.nullable(),
            gp: int
              .nullable()
              .meta({ description: 'Loot from it in the range; null without `events`.' }),
          }),
        )
        .meta({ description: 'Bosses on the hiscores: most kills gained first, then kill count.' }),
    })
    .optional()
    .meta({
      description:
        '`hiscores`: kill counts and the kills the hiscores gained between readings (a first reading counts none).',
    }),
  wealth: z
    .object({
      change: int.nullable().meta({
        description:
          'Wealth (bank, inventory and gear, as `/wealth`) at the end of the range minus the start; null without readings.',
      }),
    })
    .optional()
    .meta({ description: '`inventory`.' }),
  goals: z
    .array(
      z.object({
        kind: z.string().meta({ description: '`level`, `xp` or `kc`.' }),
        target: z.string().meta({ description: 'The skill or the boss.' }),
        value: z.number(),
        current: z.number().nullable(),
        progress: z.number().nullable().meta({ description: '0 to 1.' }),
        remaining: z
          .number()
          .nullable()
          .meta({ description: 'XP (level and XP goals) or kills to go.' }),
        per_day: z.number().nullable().meta({ description: 'XP or kills per day over the range.' }),
        eta_days: z
          .number()
          .nullable()
          .meta({ description: 'Days to go at that pace; 0 when reached.' }),
      }),
    )
    .meta({
      description:
        'The owner’s goals, oldest first: level and XP goals with `stats`, kill-count goals with `hiscores`.',
    }),
});

// Envelopes
const Meta = z.object({
  generated_at: timestamp.meta({ description: 'When the hub built this response.' }),
});
const ListMeta = Meta.extend({ count: int.min(0) });
const EventsMeta = ListMeta.extend({
  next_cursor: z.string().nullable().meta({
    description:
      'Pass as `cursor` next time. Without `from`/`to`: always a string; unchanged when nothing new has settled. With them: the cursor of the next (older) page, or null when this page is the range’s last.',
  }),
});
const SnapshotMeta = ListMeta.extend({
  last_modified: timestamp.nullable().meta({
    description:
      'The newest change among the accounts whose `activity` the key reads, for the next `since`; null when it reads none.',
  }),
});

const AccountCollectionLogMeta = ListMeta.extend({
  truncated: z
    .boolean()
    .meta({ description: 'More slots matched than `limit` lets `slots` list.' }),
});
const CollectionLogMeta = Meta.extend({
  searchable: int.min(0).meta({
    description:
      'How many accounts the slots and the lookup were read from (those whose `events` the key reads), for “of N accounts”.',
  }),
  truncated: z.boolean().meta({ description: 'The board had more rows than `limit`.' }),
});

type MetaExtra<M extends z.ZodType> = Omit<z.infer<M>, 'generated_at'>;

/**
 * What a route adds to `meta` beside `generated_at` (v1Ok): nothing, or the fields one of the meta
 * schemas documents, so a misspelt or undocumented meta key doesn't compile.
 */
const Place = z.object({
  name: z.string().meta({
    description: 'The place (as `region` on a location), or `Region <id>` where it has no name.',
  }),
  region: int.meta({ description: 'The game’s map region (64 by 64 tiles) of its first stay.' }),
  ms: int.min(0).meta({ description: 'Time spent there.' }),
  visits: int.min(1).meta({ description: 'Separate stays.' }),
});

const DayData = z.object({
  account: AccountRef,
  timezone: z.string().meta({
    description: 'The time zone the dates are in: the key creator’s, `UTC` for a service key.',
  }),
  dates: z
    .object({ from: localDate, to: localDate })
    .meta({ description: 'The first and the last date covered.' }),
  from: timestamp.meta({ description: 'The start of the first date.' }),
  to: timestamp.meta({ description: 'The end of the last date, or now if that is sooner.' }),
  sessions: z
    .object({
      count: int.min(0),
      total_ms: int.min(0),
      list: z
        .array(
          z.object({
            started_at: timestamp,
            ended_at: timestamp.nullable(),
            duration_ms: int.min(0),
            worlds: z.array(int),
          }),
        )
        .meta({ description: 'Newest first.' }),
    })
    .optional()
    .meta({
      description: '`activity`: the play sessions overlapping the dates (as `/sessions`).',
    }),
  gains: z
    .object({
      total: int.meta({ description: 'Overall XP gained.' }),
      skills: z
        .array(z.object({ skill: z.string(), xp: int }))
        .meta({ description: 'The skills that gained, most first.' }),
    })
    .optional()
    .meta({ description: '`stats`: XP gained over the dates (as `/gains`).' }),
  events: z
    .object({
      count: int.min(0),
      by_type: z.record(z.string(), int).meta({ description: 'Events per type.' }),
      top: z
        .array(Event)
        .meta({ description: `The ${DAY_TOP_EVENTS} most valuable (\`value_gp\`), most first.` }),
      collection_log: z
        .array(Event)
        .meta({ description: 'The `collection_log` events, oldest first.' }),
      truncated: z.boolean().meta({
        description: `More than ${DAY_MAX_EVENTS} events: the counts cover the newest ${DAY_MAX_EVENTS}.`,
      }),
    })
    .optional()
    .meta({ description: '`events`: the events of the dates (as `/events` with `from`/`to`).' }),
  places: z
    .object({
      stays: int.min(0).meta({
        description: 'Separate stays: one ends when the player moves to another place or leaves.',
      }),
      teleports: int.min(0).meta({ description: 'Stays the player teleported into.' }),
      list: z.array(Place).meta({
        description: `Where the time went, most first, at most ${DAY_MAX_PLACES}.`,
      }),
      truncated: z.boolean().meta({
        description: 'The trail held more points than one read carries, or there were more places.',
      }),
    })
    .optional()
    .meta({
      description: '`location_history`: the trail of the dates (as `/locations`) as named places.',
    }),
});

export type WireMetaExtra =
  | Record<string, never>
  | MetaExtra<typeof ListMeta>
  | MetaExtra<typeof EventsMeta>
  | MetaExtra<typeof SnapshotMeta>
  | MetaExtra<typeof AccountCollectionLogMeta>
  | MetaExtra<typeof CollectionLogMeta>;

function envelope<D extends z.ZodType, M extends z.ZodType>(data: D, meta: M) {
  return z.object({ data, meta });
}

export const MeResponse = envelope(MeData, Meta);
export const MemberResponse = envelope(MemberData, Meta);
export const AccountsResponse = envelope(AccountsData, ListMeta);
export const AccountResponse = envelope(AccountDetail, Meta);
export const SnapshotResponse = envelope(SnapshotData, SnapshotMeta);
export const XpResponse = envelope(XpSeries, Meta);
export const XpMultiResponse = envelope(XpMultiData, Meta);
export const GainsResponse = envelope(GainsData, Meta);
export const EventsResponse = envelope(EventsData, EventsMeta);
export const SessionsResponse = envelope(SessionsData, Meta);
export const EquipmentHistoryResponse = envelope(EquipmentHistoryData, Meta);
export const WealthResponse = envelope(WealthData, Meta);
export const LocationsResponse = envelope(LocationsData, Meta);
export const LocationsMultiResponse = envelope(LocationsMultiData, Meta);
export const DayResponse = envelope(DayData, Meta);
export const LeaderboardsResponse = envelope(LeaderboardsData, Meta);
export const LootLeaderboardResponse = envelope(LootLeaderboardData, Meta);
export const KillsLeaderboardResponse = envelope(KillsLeaderboardData, Meta);
export const ProgressResponse = envelope(ProgressData, Meta);
export const HiscoresResponse = envelope(Hiscores, Meta);
export const HiscoresMultiResponse = envelope(z.array(Hiscores), ListMeta);
export const AccountCollectionLogResponse = envelope(
  AccountCollectionLogData,
  AccountCollectionLogMeta,
);
export const CollectionLogResponse = envelope(GuildCollectionLogData, CollectionLogMeta);

export const ErrorResponse = z.object({
  error: z.object({
    code: z.string().meta({
      description:
        'invalid_request (400), unauthorized (401), not_found (404), rate_limited (429), unavailable (503), internal_error (500).',
    }),
    message: z.string(),
    details: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .meta({ description: 'Field errors of a 400.' }),
  }),
});

export type WireMe = z.infer<typeof MeData>;
export type WireMember = z.infer<typeof MemberData>;
export type WireAccountSummary = z.infer<typeof AccountSummary>;
export type WireAccountDetail = z.infer<typeof AccountDetail>;
export type WireSnapshotAccount = z.infer<typeof SnapshotAccount>;
export type WireXpSeries = z.infer<typeof XpSeries>;
export type WireXpMulti = z.infer<typeof XpMultiData>;
export type WireGains = z.infer<typeof GainsData>;
export type WireEvent = z.infer<typeof Event>;
export type WireSessions = z.infer<typeof SessionsData>;
export type WireEquipmentHistory = z.infer<typeof EquipmentHistoryData>;
export type WireWealth = z.infer<typeof WealthData>;
export type WireLocations = z.infer<typeof LocationsData>;
export type WireLocationsMulti = z.infer<typeof LocationsMultiData>;
export type WireDay = z.infer<typeof DayData>;
export type WireOwner = z.infer<typeof Owner>;
export type WireLeaderboards = z.infer<typeof LeaderboardsData>;
export type WireLootLeaderboard = z.infer<typeof LootLeaderboardData>;
export type WireKillsLeaderboard = z.infer<typeof KillsLeaderboardData>;
export type WireProgress = z.infer<typeof ProgressData>;
export type WireHiscores = z.infer<typeof Hiscores>;
export type WireAccountCollectionLog = z.infer<typeof AccountCollectionLogData>;
export type WireCollectionLog = z.infer<typeof GuildCollectionLogData>;
export type WireCollectionLogSlot = z.infer<typeof CollectionLogSlot>;
export type WireItem = z.infer<typeof Item>;
export type WireSkills = z.infer<typeof Skills>;
export type WireItems = z.infer<typeof Items>;
export type WireSnapshotLocation = z.infer<typeof SnapshotLocation>;
