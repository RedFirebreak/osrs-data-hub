/**
 * An account's current state (latest_state) as the public API returns it, section by section, for
 * GET /accounts/{id}, GET /snapshot and the data export. Each section is read only when the
 * principal holds its category on the account; what a section contains comes from the account page's
 * helpers (accounts/account-page.ts, accounts/load.ts), so the UI and the API agree on it.
 */
import {
  DAY_MS,
  floorTo,
  itemsValue,
  readSlayerState,
  readStatusState,
  regionName,
  statusAt,
  type Category,
  type SlayerState,
  type StatusState,
  withoutSlayerLocation,
  withoutWilderness,
} from '@hub/core';
import { latestState, type DbOrTx } from '@hub/db';
import { getTableColumns, inArray, sql } from 'drizzle-orm';
import { locationOf, skillLevels, vitalsOf, vitalsUpdatedAt } from '../accounts/account-page';
import { toPresence } from '../accounts/load';
import { parseSkills } from '../accounts/xp';
import type { ApiItem, ApiMeter, ApiSection } from './types';
import { toApiItems } from './types';

export type LatestRow = typeof latestState.$inferSelect;

/** Presence (`activity`). */
export interface ApiPresence {
  /** In game now (D-28: the last game state is an in-game one and the presence timeout hasn't run out). */
  online: boolean;
  /** Last known world, also while offline. */
  world: number | null;
  /** The last known world is a special one (league, deadman, …), handoff §7.1.9. */
  specialWorld: boolean;
  /** Last known game state as the plugin sent it (LOGGED_IN, LOGIN_SCREEN, HOPPING, …). */
  gameState: string | null;
  /** When the hub last received anything for the account. */
  lastSeen: string;
}

/** HP, prayer, spellbook and active prayers (`activity`); each null until the plugin first sent it. */
export interface ApiVitals {
  hp: ApiMeter | null;
  prayer: ApiMeter | null;
  spellbook: string | null;
  /** RuneLite `Prayer` names in prayer book order (D-119); [] when none is on or the player is offline. */
  activePrayers: string[] | null;
}

/**
 * The slayer task, points and streaks (`activity`, D-141), as the plugin last sent them. A task stays
 * assigned while the player is offline, so it is passed on offline too.
 */
export type ApiSlayer = SlayerState;

/**
 * The bank's GE value as the plugin last read it (`player.bank`, D-124), and the plugin's time of
 * that reading: the bank is only read while open, so `readAt` can be days old. `inventory`, like
 * the wealth it counts in (D-125, D-146).
 */
export interface ApiBank {
  value: number;
  readAt: string;
}

/** The bank reading, or null when the plugin never sent one. */
export function bankOf(row: Pick<LatestRow, 'bankValue' | 'bankValueAt'>): ApiBank | null {
  if (row.bankValue === null || row.bankValueAt === null) return null;
  return { value: row.bankValue, readAt: row.bankValueAt.toISOString() };
}

/**
 * The slayer state of a latest_state row, or null when never sent (or unreadable). A Konar task's
 * location only for a reader with a location category, as an event's location (redactEventData).
 */
export function slayerOf(
  row: Pick<LatestRow, 'slayer' | 'slayerUpdatedAt'>,
  categories: ReadonlySet<Category>,
): ApiSlayer | null {
  const state = row.slayerUpdatedAt === null ? null : readSlayerState(row.slayer);
  if (state === null) return null;
  return categories.has('location_live') || categories.has('location_history')
    ? state
    : withoutSlayerLocation(state);
}

/**
 * The status (`activity`, D-143): run energy, special attack, poison, the wilderness level and the
 * running effects. Offline nothing runs and no one is poisoned or in the wilderness (statusAt).
 */
export type ApiStatus = StatusState;

/**
 * The status of a latest_state row as it stands at `now`, or null when never sent (or unreadable).
 * The wilderness level only for a reader with `location_live`: it says roughly where the player is,
 * and the plugin itself drops it with the location.
 */
export function statusOf(
  row: Pick<LatestRow, 'status' | 'statusUpdatedAt'>,
  categories: ReadonlySet<Category>,
  online: boolean,
  now: Date,
): ApiStatus | null {
  const state = row.statusUpdatedAt === null ? null : readStatusState(row.status);
  if (state === null) return null;
  const at = statusAt(state, now, online);
  return categories.has('location_live') ? at : withoutWilderness(at);
}

export interface ApiSkill {
  /** The plugin's skill name ("Attack", …); "Overall" is derived by the hub. */
  skill: string;
  /** As sent: virtual above 99 (PLUGIN-9). For Overall, the real total level (D-44). */
  level: number;
  /** min(level, 99); for Overall the real total level. */
  realLevel: number;
  xp: number;
}

/** Skills (`stats`): Overall first, then the in-game grid order. */
export interface ApiSkills {
  /** Σ min(level, 99), as the game shows it (D-44). */
  totalLevel: number;
  overallXp: number;
  skills: ApiSkill[];
}

/** The live position (`location_live`). */
export interface ApiLocation {
  x: number;
  y: number;
  plane: number;
  isOnBoat: boolean;
  /** The place, e.g. "Lumbridge" or "Wilderness (level 12)" (regionName, D-138); null when unnamed. */
  region: string | null;
  /** No location received for more than 2 minutes (D-18, D-74): the player may be elsewhere now. */
  stale: boolean;
}

/** Worn equipment (`equipment`). `value` is Σ gePrice × quantity. */
export interface ApiEquipment {
  items: ApiItem[];
  value: number;
}

/** The inventory (`inventory`), one entry per slot. `value` is Σ gePrice × quantity. */
export interface ApiInventory {
  items: ApiItem[];
  value: number;
}

/**
 * latest_state rows by account id. The large jsonb sections are read only when `need` says some
 * account's category allows them (the live map's key, activity + location_live, never pays for
 * inventories); the others come back null.
 */
export async function loadLatestRows(
  db: DbOrTx,
  accountIds: readonly number[],
  need: { skills: boolean; equipment: boolean; inventory: boolean },
): Promise<Map<number, LatestRow>> {
  const out = new Map<number, LatestRow>();
  if (accountIds.length === 0) return out;
  const columns = getTableColumns(latestState);
  const skipped = sql<unknown>`null`;
  const rows = await db
    .select({
      ...columns,
      skills: need.skills ? columns.skills : skipped,
      equipment: need.equipment ? columns.equipment : skipped,
      inventory: need.inventory ? columns.inventory : skipped,
    })
    .from(latestState)
    .where(inArray(latestState.accountId, [...accountIds]));
  for (const row of rows) out.set(row.accountId, row);
  return out;
}

/** Skills, or null when the plugin never sent stats (or they aren't readable). */
export function skillsOf(row: LatestRow): ApiSkills | null {
  if (row.skillsUpdatedAt === null) return null;
  const parsed = parseSkills(row.skills);
  return parsed === null ? null : skillLevels(parsed);
}

/** Items with their value, or null when the section was never sent. */
export function itemsOf(
  items: unknown,
  updatedAt: Date | null,
): { items: ApiItem[]; value: number } | null {
  if (updatedAt === null || !Array.isArray(items)) return null;
  return { items: toApiItems(items), value: itemsValue(items) ?? 0 };
}

/**
 * An account's current state by category, as GET /accounts/{id} and the export return it. Each
 * section follows ApiSection: `shared: true` with its data, `shared: false` when the plugin never
 * sent it, and OMITTED when the reader doesn't hold the category on the account.
 */
export interface ApiStateSections {
  /** `activity`; `updatedAt` = when the hub last heard from the account. */
  presence?: ApiSection<ApiPresence>;
  /** `activity`. */
  vitals?: ApiSection<ApiVitals>;
  /** `activity` (D-141). */
  slayer?: ApiSection<ApiSlayer>;
  /** `activity` (D-143). */
  status?: ApiSection<ApiStatus>;
  /** `stats`. */
  skills?: ApiSection<ApiSkills>;
  /** `location_live`; its `updatedAt` is exact (a live position is presence by nature). */
  location?: ApiSection<ApiLocation>;
  /** `equipment`. */
  equipment?: ApiSection<ApiEquipment>;
  /** `inventory`. */
  inventory?: ApiSection<ApiInventory>;
  /** `inventory` (D-146); `updatedAt` = when the plugin read the bank. */
  bank?: ApiSection<ApiBank>;
}

/**
 * The current state of one account for a reader holding `categories` on it: its latest_state row
 * (the large jsonb sections only where a category allows them) as accountSections.
 */
export async function loadAccountSections(
  db: DbOrTx,
  accountId: number,
  categories: ReadonlySet<Category>,
  now: Date,
): Promise<ApiStateSections> {
  const rows = await loadLatestRows(db, [accountId], {
    skills: categories.has('stats'),
    equipment: categories.has('equipment'),
    inventory: categories.has('inventory'),
  });
  return accountSections(categories, rows.get(accountId), now);
}

/**
 * The sections of `row` that `categories` allow, in the order above; the others are omitted.
 * Without `activity`, the `updatedAt` of skills, equipment and inventory is cut to the UTC day: the
 * plugin sends them with every periodic update, so the exact time would be the last-seen time the
 * owner didn't share (D-50). (The account page cuts to the viewer's local day instead: by design.)
 */
export function accountSections(
  categories: ReadonlySet<Category>,
  row: LatestRow | undefined,
  now: Date,
): ApiStateSections {
  const can = (c: Category) => categories.has(c);
  const stamp = (at: Date | null) => (at === null || can('activity') ? at : floorTo(at, DAY_MS));
  const out: ApiStateSections = {};
  if (can('activity')) {
    const presence = row ? toPresence(row, now) : null;
    out.presence = section(row?.lastSeen ?? null, presence);
    out.vitals = section(
      row ? vitalsUpdatedAt(row) : null,
      row && presence ? vitalsOf(row, presence.online) : null,
    );
    out.slayer = section(row?.slayerUpdatedAt ?? null, row ? slayerOf(row, categories) : null);
    out.status = section(
      row?.statusUpdatedAt ?? null,
      row && presence ? statusOf(row, categories, presence.online, now) : null,
    );
  }
  if (can('stats')) {
    out.skills = section(stamp(row?.skillsUpdatedAt ?? null), row ? skillsOf(row) : null);
  }
  if (can('location_live')) {
    const live = row ? locationOf(row, now) : null;
    out.location = section(
      row?.locationUpdatedAt ?? null,
      live && { ...live, region: regionName(live.x, live.y) },
    );
  }
  if (can('equipment')) {
    const at = row?.equipmentUpdatedAt ?? null;
    out.equipment = section(stamp(at), row ? itemsOf(row.equipment, at) : null);
  }
  if (can('inventory')) {
    const at = row?.inventoryUpdatedAt ?? null;
    out.inventory = section(stamp(at), row ? itemsOf(row.inventory, at) : null);
    const bank = row ? bankOf(row) : null;
    out.bank = section(stamp(row?.bankValueAt ?? null), bank);
  }
  return out;
}

/** A shared section when there is data and a time, else "not shared". */
function section<T extends object>(updatedAt: Date | null, data: T | null): ApiSection<T> {
  if (updatedAt === null || data === null) return { shared: false, updatedAt: null };
  return { ...data, shared: true, updatedAt: updatedAt.toISOString() };
}
