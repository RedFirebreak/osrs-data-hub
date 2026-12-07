/**
 * GET /events of the public API (handoff §13, D-73): a cursor feed of events ordered by `seq`, for
 * the Discord bot and Home Assistant automations.
 *
 * `seq` is taken at INSERT, not at commit, so a lower seq can become visible after a higher one
 * (DB-4). The feed therefore serves only the SETTLED prefix: seqs below the first row inserted less
 * than API_EVENTS_SETTLE_MS ago (settledCeiling, shared with the live replay). A cursor never passes
 * a row that may still commit, as long as ingest's event-inserting transactions commit within that
 * margin (they insert events last and commit right after).
 *
 * With `from`/`to` the same endpoint reads by time instead (D-98, apiEventsInRange): the events
 * that occurred in the range, newest first, paged on (occurred_at, seq). That order doesn't depend
 * on when a row became visible, so the settled prefix doesn't apply to it.
 */
import type { DbOrTx } from '@hub/db';
import { eventNpcName, events, npcNamedEvent } from '@hub/db';
import { and, asc, desc, gt, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import type { AccountWithAccess } from '../accounts/load';
import { EVENT_ROW_COLUMNS, toFeedEvent, type EventRowLike, type FeedEvent } from '../feed';
import { LIVE_POLL_SETTLE_MS } from '../live/replay';
import { seqFloor, settledCeiling } from '../settled-cursor';
import { loadApiAccounts, requireApiAccounts } from './access';
import { ApiError } from './errors';
import { HISTORY_DEFAULT_DAYS } from './history';
import type { ApiPrincipal } from './key-auth';
import { intParam, listParam, resolveRange } from './params';
import type { ApiAccountRef } from './types';

/**
 * Rows inserted less than this long ago (database clock) end the settled prefix (D-73). The live
 * replay's margin, not the handoff's "~2 s": a commit delayed past the margin (an I/O stall) would be
 * skipped by a cursor for good, while 8 s more latency costs a bot or an automation nothing.
 */
export const API_EVENTS_SETTLE_MS = LIVE_POLL_SETTLE_MS;
export const EVENTS_DEFAULT_LIMIT = 100;
export const EVENTS_MAX_LIMIT = 500;
/** Longest accepted `types` list, and longest type name. */
const MAX_TYPES = 64;
const MAX_TYPE_LENGTH = 64;
/** An `item` or `npc` search is this many characters at least, and at most (D-136). */
export const EVENT_SEARCH_MIN_LENGTH = 2;
export const EVENT_SEARCH_MAX_LENGTH = 64;
/**
 * Rows received longer ago than this are settled by far (ingest's lock and statement timeouts are
 * seconds), so the newest of them bounds the settled-ceiling scan to the last few minutes (seqFloor).
 */
const FLOOR_AGE_MS = 2 * 60 * 1000;
const CURSOR_VERSION = 'v1';
const CURSOR_RE = /^v1:(0|[1-9][0-9]{0,15})$/;
/** The range cursor's own prefix, so neither mode accepts the other's cursor. */
const RANGE_CURSOR_VERSION = 'r1';
const RANGE_CURSOR_RE = /^r1:(0|[1-9][0-9]{0,15}):(0|[1-9][0-9]{0,15})$/;
/** The latest time a Date holds, in ms. */
const MAX_DATE_MS = 8.64e15;

/** An event as the API returns it: the feed's event without the internal cursor and UI hints. */
export interface ApiEvent {
  /** Public event id (uuid v7). */
  id: string;
  /** Stored type: loot, pk_loot, death, level_up, collection_log, superior_spawn,
   *  achievement_diary, combat_task, or an unknown plugin type as sent. */
  type: string;
  account: ApiAccountRef;
  /** When it happened: the plugin's time, clamped to [received − 15 min, received] (D-17). */
  occurredAt: string;
  /** When the hub received it. */
  receivedAt: string;
  /** Loot value in GP where the type has one. */
  valueGp: number | null;
  itemId: number | null;
  npcId: number | null;
  skill: string | null;
  level: number | null;
  tier: string | null;
  points: number | null;
  /** Happened on a special world (league, deadman, …). */
  specialWorld: boolean;
  /**
   * The event as the plugin sent it ({type, data, eventId, timestamp}); its shape depends on `type`.
   * `data.location` (deaths, superior spawns) is removed unless the key reads `location_live` or
   * `location_history` on the account (handoff §10).
   */
  data: unknown;
  /** Short title, e.g. "Loot". */
  title: string;
  /** One line, e.g. "Zezima received Dragon warhammer (38.2M) from Lizardman shaman". */
  line: string;
}

export interface ApiEventsParams {
  /**
   * Omitted: the newest `limit` settled events and a cursor after them. 'now': no events, only the
   * current cursor (start following from here). Otherwise a `nextCursor` from an earlier response:
   * the settled events after it, oldest first.
   */
  cursor?: string;
  /** Only these stored types; empty = every type. */
  types?: string[];
  /** Only these accounts (public ids); each must be one whose events the key may read. */
  accountIds?: string[];
  /** Only events with value_gp ≥ this (events without a value are left out). */
  minValue?: number;
  /**
   * Only loot and PK loot with an item whose name contains this, case-insensitive (D-136): any of
   * the drop's items, not only the most valuable one.
   */
  item?: string;
  /** Only loot, PK loot, deaths and superiors whose NPC (source, killer, superior) contains this. */
  npc?: string;
  /** Default 100, at most 500. */
  limit?: number;
}

export interface ApiEventsPage {
  /** Ascending by seq (the order they were stored). */
  events: ApiEvent[];
  /**
   * Pass as `cursor` next time. Always returned; unchanged when nothing new has settled. Fewer than
   * `limit` events means "caught up for now", not "no more ever".
   */
  nextCursor: string;
}

/** The opaque cursor for "after seq": base64url("v1:<seq>"). */
export function encodeEventsCursor(seq: number): string {
  return Buffer.from(`${CURSOR_VERSION}:${seq}`, 'utf8').toString('base64url');
}

/** The seq inside a cursor from encodeEventsCursor; null for anything else. */
export function decodeEventsCursor(cursor: string): number | null {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 64) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  const match = CURSOR_RE.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  const seq = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isSafeInteger(seq)) return null;
  // Only the canonical spelling: base64url decoding ignores stray bits and padding.
  return encodeEventsCursor(seq) === cursor ? seq : null;
}

/** The parameters both modes share, checked: ApiError 'invalid' for a bad limit, minValue or list. */
function eventFilters(
  params: Pick<ApiEventsParams, 'types' | 'minValue' | 'limit' | 'item' | 'npc'>,
): {
  limit: number;
  minValue: number | null;
  types: string[];
  item: string | null;
  npc: string | null;
} {
  const limit = intParam(params.limit, 'limit', {
    min: 1,
    max: EVENTS_MAX_LIMIT,
    fallback: EVENTS_DEFAULT_LIMIT,
  });
  const minValue =
    params.minValue === undefined
      ? null
      : intParam(params.minValue, 'min_value', {
          min: 0,
          max: Number.MAX_SAFE_INTEGER,
          fallback: 0,
        });
  const types = listParam(params.types, 'types', MAX_TYPES) ?? [];
  if (types.some((t) => t.length === 0 || t.length > MAX_TYPE_LENGTH || t.includes('\u0000'))) {
    throw new ApiError('invalid', 'types must be event type names');
  }
  return {
    limit,
    minValue,
    types,
    item: searchParam(params.item, 'item'),
    npc: searchParam(params.npc, 'npc'),
  };
}

/**
 * An `item` or `npc` search as a LIKE pattern on the lower-cased names (D-136): trimmed, runs of
 * white space as one, lower-cased, `%`, `_` and `\` taken literally. Null when absent; ApiError
 * 'invalid' outside EVENT_SEARCH_MIN_LENGTH … EVENT_SEARCH_MAX_LENGTH characters.
 */
function searchParam(value: string | undefined, name: string): string | null {
  if (value === undefined) return null;
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (
    text.length < EVENT_SEARCH_MIN_LENGTH ||
    text.length > EVENT_SEARCH_MAX_LENGTH ||
    text.includes('\u0000')
  ) {
    throw new ApiError(
      'invalid',
      `${name} must be ${EVENT_SEARCH_MIN_LENGTH} to ${EVENT_SEARCH_MAX_LENGTH} characters`,
    );
  }
  return `%${text.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The `item` and `npc` conditions on `e` (the events table or an alias of it). `item` reads
 * loot_items through loot_items_name_trgm_idx; `npc` is events_npc_name_trgm_idx's expression and
 * predicate, spelt as there so the planner can use it.
 */
function searchConditions(
  e: { seq: AnyPgColumn; type: AnyPgColumn; data: AnyPgColumn },
  filters: { item: string | null; npc: string | null },
): SQL[] {
  const out: SQL[] = [];
  if (filters.item !== null) {
    out.push(
      sql`exists (select 1 from loot_items li where li.event_seq = ${e.seq} and li.name like ${filters.item})`,
    );
  }
  if (filters.npc !== null) {
    out.push(sql`${npcNamedEvent(e)} and ${eventNpcName(e)} like ${filters.npc}`);
  }
  return out;
}

/**
 * A page of the cursor feed (D-73): events of the accounts whose `events` category the key may read
 * (D-70), redacted for the key's categories on each account, ordered by seq, from the settled prefix
 * only (see the module comment). Filters: `types`, `accountIds` (ApiError 'not_found' for an account
 * the key can't read events of, like an unknown one), `minValue` (on value_gp). The cursor advances
 * past settled rows the filters leave out, so they aren't scanned again. ApiError 'invalid' for a
 * malformed cursor, limit, minValue or list.
 */
export async function apiEvents(
  db: DbOrTx,
  principal: ApiPrincipal,
  params: ApiEventsParams = {},
  now: Date = new Date(),
): Promise<ApiEventsPage> {
  const { limit, minValue, types, item, npc } = eventFilters(params);
  const after = parseCursor(params.cursor);
  if (params.cursor === 'now') {
    return { events: [], nextCursor: encodeEventsCursor(await settledSeqAfter(db, 0, now)) };
  }

  const accounts = await eventReadableAccounts(db, principal, params.accountIds);
  const settled = await settledSeqAfter(db, after ?? 0, now);
  if (accounts.size === 0) return { events: [], nextCursor: encodeEventsCursor(settled) };

  const filter = and(
    inArray(events.accountId, [...accounts.keys()]),
    lte(events.seq, settled),
    after === null ? undefined : gt(events.seq, after),
    types.length > 0 ? inArray(events.type, types) : undefined,
    minValue === null ? undefined : gte(events.valueGp, minValue),
    ...searchConditions(events, { item, npc }),
  );
  // See DB-15: one account reads its order off events_account_seq_idx (seq DESC NULLS LAST), forward
  // or backward, which only matches with the index's null order spelled out. Several accounts walk
  // events_seq_uidx, a plain ascending index that only the plain forms match.
  const newestFirst = accounts.size === 1 ? sql`${events.seq} DESC NULLS LAST` : desc(events.seq);
  const oldestFirst = accounts.size === 1 ? sql`${events.seq} ASC NULLS FIRST` : asc(events.seq);
  const rows = await db
    .select(EVENT_ROW_COLUMNS)
    .from(events)
    .where(filter)
    .orderBy(after === null ? newestFirst : oldestFirst)
    .limit(limit);
  if (after === null) rows.reverse(); // the newest `limit`, oldest first

  const last = rows.at(-1);
  // A full page may have more after it; otherwise every settled row up to `settled` was considered.
  const next = after !== null && rows.length === limit && last ? last.seq : settled;
  return { events: toApiEvents(rows, accounts), nextCursor: encodeEventsCursor(next) };
}

/** What apiEventsLive needs between two reads of one stream (D-145). */
export interface ApiEventsLiveState {
  /** Every event up to this seq was considered: the settled prefix of the last read. */
  settled: number;
  /** Seqs above `settled` that were already sent: committed, but not settled yet. */
  sent: Set<number>;
}

/** Most events one read of a stream sends; the rest follow on the next read. */
export const EVENTS_LIVE_MAX_PER_READ = EVENTS_MAX_LIMIT;

/**
 * The live read behind GET /events/stream (D-145): every committed event after `state.settled` that
 * the stream hasn't sent yet, oldest first, without the feed's settle margin. A row that commits
 * late (a lower seq visible after a higher one, DB-4) is still sent, on the read after it became
 * visible: only the settled prefix moves `state.settled` on, and the seqs above it that were sent
 * are remembered in `state.sent`. Mutates `state`. The key's access is resolved on every read
 * (eventReadableAccounts), so an account that stops being readable sends nothing more; the events
 * are the feed's (toApiEvents), redaction included.
 *
 * `start`: a stream's first read. It sends nothing and only takes note of where "now" is, like
 * `cursor=now`, with the committed rows above the settled prefix counted as sent.
 */
export async function apiEventsLive(
  db: DbOrTx,
  principal: ApiPrincipal,
  state: ApiEventsLiveState,
  params: Pick<ApiEventsParams, 'types' | 'accountIds' | 'minValue'> = {},
  now: Date = new Date(),
  opts: { start?: boolean } = {},
): Promise<ApiEvent[]> {
  const { minValue, types } = eventFilters(params);
  // Also the 404 for an account the key can't read (before a stream starts).
  const accounts = await eventReadableAccounts(db, principal, params.accountIds);
  const settled = await settledSeqAfter(db, state.settled, now);
  if (opts.start) {
    const tail = await db.select({ seq: events.seq }).from(events).where(gt(events.seq, settled));
    state.settled = settled;
    state.sent = new Set(tail.map((r) => r.seq));
    return [];
  }
  const rows =
    accounts.size === 0
      ? []
      : await db
          .select(EVENT_ROW_COLUMNS)
          .from(events)
          .where(
            and(
              inArray(events.accountId, [...accounts.keys()]),
              gt(events.seq, state.settled),
              types.length > 0 ? inArray(events.type, types) : undefined,
              minValue === null ? undefined : gte(events.valueGp, minValue),
            ),
          )
          .orderBy(asc(events.seq))
          .limit(EVENTS_LIVE_MAX_PER_READ + state.sent.size);
  const fresh = rows.filter((r) => !state.sent.has(r.seq)).slice(0, EVENTS_LIVE_MAX_PER_READ);
  for (const row of fresh) state.sent.add(row.seq);
  // A cut-off read must not move past what it didn't send.
  const cut = fresh.length === EVENTS_LIVE_MAX_PER_READ ? (fresh.at(-1)?.seq ?? settled) : settled;
  state.settled = Math.max(state.settled, Math.min(settled, cut));
  for (const seq of state.sent) if (seq <= state.settled) state.sent.delete(seq);
  return toApiEvents(fresh, accounts);
}

function parseCursor(cursor: string | undefined): number | null {
  if (cursor === undefined || cursor === 'now') return null;
  const seq = decodeEventsCursor(cursor);
  if (seq === null) throw new ApiError('invalid', 'cursor is not a cursor from this feed');
  return seq;
}

export interface ApiEventsRangeParams {
  /** Default: `to` − 30 days. */
  from?: Date;
  /** Default: now. */
  to?: Date;
  /** A `nextCursor` from an earlier page of the same range; omitted for the first (newest) page. */
  cursor?: string;
  /** As on the feed (ApiEventsParams). */
  types?: string[];
  accountIds?: string[];
  minValue?: number;
  item?: string;
  npc?: string;
  limit?: number;
}

export interface ApiEventsRangePage {
  /** Newest first: descending by occurredAt, events of the same instant by descending seq. */
  events: ApiEvent[];
  /** Pass as `cursor` for the next (older) page; null when this page is the range's last. */
  nextCursor: string | null;
}

/** The opaque cursor for "older than this event": base64url("r1:<occurredAt ms>:<seq>"). */
export function encodeEventsRangeCursor(occurredAt: Date, seq: number): string {
  const text = `${RANGE_CURSOR_VERSION}:${occurredAt.getTime()}:${seq}`;
  return Buffer.from(text, 'utf8').toString('base64url');
}

/** The position inside a cursor from encodeEventsRangeCursor; null for anything else. */
export function decodeEventsRangeCursor(cursor: string): { occurredAt: Date; seq: number } | null {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 64) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  const match = RANGE_CURSOR_RE.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!match) return null;
  const ms = Number(match[1]);
  const seq = Number(match[2]);
  if (ms > MAX_DATE_MS || !Number.isSafeInteger(seq)) return null;
  const position = { occurredAt: new Date(ms), seq };
  // Only the canonical spelling: base64url decoding ignores stray bits and padding.
  return encodeEventsRangeCursor(position.occurredAt, seq) === cursor ? position : null;
}

/**
 * /events with `from`/`to` (D-98): the events that occurred in [from, to] (both included; defaults
 * as for the histories) on the accounts the feed would serve (eventReadableAccounts, `accountIds`
 * as there), with the feed's filters and conversion (toApiEvents), newest first. Pages are keyed on
 * (occurred_at, seq), so an event is visited once whatever arrives meanwhile; `nextCursor` is null
 * on the last page. Not limited to the settled prefix: an event can be here before the feed serves
 * it, and one that arrives late in a stretch already paged isn't revisited. ApiError 'invalid' for
 * a bad range, filter or cursor (the feed's cursors included).
 */
export async function apiEventsInRange(
  db: DbOrTx,
  principal: ApiPrincipal,
  params: ApiEventsRangeParams,
  now: Date = new Date(),
): Promise<ApiEventsRangePage> {
  const { limit, minValue, types, item, npc } = eventFilters(params);
  const range = resolveRange(params, now, HISTORY_DEFAULT_DAYS);
  const before = params.cursor === undefined ? null : decodeEventsRangeCursor(params.cursor);
  if (params.cursor !== undefined && before === null) {
    throw new ApiError('invalid', 'cursor is not a cursor of a from/to request');
  }

  const accounts = await eventReadableAccounts(db, principal, params.accountIds);
  if (accounts.size === 0) return { events: [], nextCursor: null };

  // Per account, the newest keys straight off events_account_occurred_idx (one ordered index range
  // each, whatever the range holds), merged; then the full rows of the winners only. One row more
  // than the page tells whether another page follows. occurred_at is stored in whole milliseconds
  // (ingest computes it from JS dates, D-17), so the cursor's time is exact.
  // See DB-15: the inner ORDER BY must say NULLS LAST, as the index does, to be read off it.
  const to = before && before.occurredAt < range.to ? before.occurredAt : range.to;
  const search = searchConditions(alias(events, 'e'), { item, npc });
  const page = sql`(
    SELECT k.seq FROM unnest(${sql.param([...accounts.keys()])}::int[]) AS a(id)
    CROSS JOIN LATERAL (
      SELECT e.occurred_at, e.seq FROM events e
      WHERE e.account_id = a.id
        AND e.occurred_at >= ${range.from.toISOString()}::timestamptz
        AND e.occurred_at <= ${to.toISOString()}::timestamptz
        ${before ? sql`AND (e.occurred_at, e.seq) < (${before.occurredAt.toISOString()}::timestamptz, ${before.seq}::bigint)` : sql``}
        ${types.length > 0 ? sql`AND e.type = ANY(${sql.param(types)}::text[])` : sql``}
        ${minValue === null ? sql`` : sql`AND e.value_gp >= ${minValue}::bigint`}
        ${search.length > 0 ? sql`AND ${sql.join(search, sql` AND `)}` : sql``}
      ORDER BY e.occurred_at DESC NULLS LAST, e.seq DESC
      LIMIT ${limit + 1}
    ) k
    ORDER BY k.occurred_at DESC, k.seq DESC
    LIMIT ${limit + 1})`;
  const rows = await db
    .select(EVENT_ROW_COLUMNS)
    .from(events)
    .where(inArray(events.seq, page))
    .orderBy(desc(events.occurredAt), desc(events.seq));

  const served = rows.slice(0, limit);
  const last = served.at(-1);
  return {
    events: toApiEvents(served, accounts),
    nextCursor:
      rows.length > limit && last ? encodeEventsRangeCursor(last.occurredAt, last.seq) : null,
  };
}

/**
 * The accounts whose events the key may read (D-70), by internal id (only `accountIds` when given).
 * Shared with the loot leaderboard, so both serve exactly the same accounts.
 */
export async function eventReadableAccounts(
  db: DbOrTx,
  principal: ApiPrincipal,
  accountIds: readonly string[] | undefined,
): Promise<Map<number, AccountWithAccess>> {
  const entries =
    accountIds !== undefined && accountIds.length > 0
      ? await requireApiAccounts(db, principal, accountIds, 'events', 'accounts')
      : (await loadApiAccounts(db, principal)).filter((e) => e.access.categories.has('events'));
  return new Map(entries.map((e) => [e.account.id, e]));
}

/**
 * The highest seq above `afterSeq` in the settled prefix (below settledCeiling), or `afterSeq` when
 * there is none. One statement, so the ceiling and the maximum see the same rows. The ceiling scan
 * starts at seqFloor (the newest row received more than FLOOR_AGE_MS before `now`) and the maximum is
 * one probe of the seq index, so this reads only the last few minutes' rows whatever the cursor.
 */
async function settledSeqAfter(db: DbOrTx, afterSeq: number, now: Date): Promise<number> {
  const floor = seqFloor(new Date(now.getTime() - FLOOR_AGE_MS));
  const ceiling: SQL = settledCeiling(afterSeq, floor, API_EVENTS_SETTLE_MS);
  const result = await db.execute<{ settled: number | string | null }>(sql`
    SELECT max(${events.seq}) AS settled FROM ${events}
    WHERE ${events.seq} > ${afterSeq} AND ${events.seq} < ${ceiling}`);
  const settled = result.rows[0]?.settled;
  return settled === null || settled === undefined ? afterSeq : Number(settled);
}

/**
 * Stored rows → API events, each redacted for the key's categories on its account (handoff §10);
 * rows of an account not in `accounts` are dropped. Shared with the loot leaderboard, so an event
 * reads the same there as on /events.
 */
export function toApiEvents(
  rows: readonly (EventRowLike & { accountId: number })[],
  accounts: ReadonlyMap<number, AccountWithAccess>,
): ApiEvent[] {
  return rows.flatMap((row) => {
    const entry = accounts.get(row.accountId);
    return entry ? [toApiEvent(toFeedEvent(row, feedRef(entry), entry.access.categories))] : [];
  });
}

function feedRef(entry: AccountWithAccess): { publicId: string; name: string } {
  return { publicId: entry.account.publicId, name: entry.account.name };
}

/** The feed's event → the API's: `seq` stays internal (the cursor is opaque), `icon` is a UI hint. */
function toApiEvent(event: FeedEvent): ApiEvent {
  return {
    id: event.id,
    type: event.type,
    account: { id: event.account.publicId, name: event.account.name },
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    valueGp: event.valueGp,
    itemId: event.itemId,
    npcId: event.npcId,
    skill: event.skill,
    level: event.level,
    tier: event.tier,
    points: event.points,
    specialWorld: event.specialWorld,
    data: event.data,
    title: event.title,
    line: event.line,
  };
}
