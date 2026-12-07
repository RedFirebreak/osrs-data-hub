/**
 * The snake_case shapes the export (D-79) and the public API share (D-77): explicit mappers from the
 * read models, one set for both, so Download my data and /api/v1 can't name the same thing
 * differently. The web layer builds its responses from these (apps/web lib/api-v1/wire.ts) and
 * checks each result type against its response schema there. Never a generic key converter: skill
 * names, equipment slots and the plugin's event `data` are data and pass through unchanged.
 */
import type {
  ApiEquipment,
  ApiInventory,
  ApiLocation,
  ApiPresence,
  ApiSkills,
  ApiBank,
  ApiSlayer,
  ApiStatus,
  ApiVitals,
} from '../api/state';
import type { ApiItem, ApiSection } from '../api/types';
import type { FeedEvent } from '../feed';

type Section<W> = ({ shared: true; updated_at: string } & W) | { shared: false; updated_at: null };

/** An ApiSection in the wire format. */
export function wireSection<T extends object, W extends object>(
  s: ApiSection<T>,
  map: (data: T) => W,
): Section<W> {
  if (!s.shared) return { shared: false, updated_at: null };
  return { shared: true, updated_at: s.updatedAt, ...map(s as T) };
}

export function wireItem(item: ApiItem) {
  return {
    id: item.id,
    name: item.name,
    quantity: item.quantity,
    ge_price: item.gePrice,
    ha_price: item.haPrice,
    equipment_slot: item.equipmentSlot,
    inventory_slot: item.inventorySlot,
  };
}

export function wireItems(items: ApiEquipment | ApiInventory) {
  return { items: items.items.map(wireItem), value: items.value };
}

/** Skill names are data: `skill` is copied as the plugin spells it. */
export function wireSkills(skills: ApiSkills) {
  return {
    total_level: skills.totalLevel,
    overall_xp: skills.overallXp,
    skills: skills.skills.map((s) => ({
      skill: s.skill,
      level: s.level,
      real_level: s.realLevel,
      xp: s.xp,
    })),
  };
}

export function wirePresence(p: ApiPresence) {
  return {
    online: p.online,
    world: p.world,
    special_world: p.specialWorld,
    game_state: p.gameState,
    last_seen: p.lastSeen,
  };
}

export function wireVitals(v: ApiVitals) {
  return { hp: v.hp, prayer: v.prayer, spellbook: v.spellbook, active_prayers: v.activePrayers };
}

/** The bank section (D-146): its GE value and when the plugin read it. */
export function wireBank(b: ApiBank) {
  return { value: b.value, read_at: b.readAt };
}

/** The slayer section (D-141): `task` null between tasks, a streak null when the plugin didn't send it. */
export function wireSlayer(s: ApiSlayer) {
  return {
    task: s.task && {
      name: s.task.name,
      location: s.task.location,
      remaining: s.task.remaining,
      amount: s.task.amount,
    },
    points: s.points,
    streaks: {
      normal: s.streaks.normal,
      wilderness: s.streaks.wilderness,
      mortimer: s.streaks.mortimer,
    },
  };
}

/**
 * The status section (D-143): percents, the poison's next hit (null without poison), the wilderness
 * level (null outside it) and the running effects with their end as ISO time.
 */
export function wireStatus(s: ApiStatus) {
  return {
    run_energy: s.runEnergy,
    running: s.running,
    special_attack: s.specialAttack,
    poison: { type: s.poison.type, damage: s.poison.damage },
    wilderness_level: s.wildernessLevel,
    effects: s.effects.map((e) => ({
      id: e.id,
      name: e.name,
      ends_at: new Date(e.endsAt).toISOString(),
      precision_ms: e.precision,
    })),
  };
}

export function wireLocation(l: ApiLocation) {
  return {
    x: l.x,
    y: l.y,
    plane: l.plane,
    is_on_boat: l.isOnBoat,
    region: l.region,
    stale: l.stale,
  };
}

/** One day of wealth, carried plus bank (the API's `days`, the export's `wealth_days`; D-124). */
export function wireWealthDay(d: {
  day: string;
  lastValue: number;
  maxValue: number;
  bankValue: number | null;
}) {
  return { day: d.day, last_value: d.lastValue, max_value: d.maxValue, bank_value: d.bankValue };
}

/**
 * The stored event is always an object (the plugin's event from the raw payload, D-31); anything
 * else would be a storage bug, sent as an empty object rather than breaking the documented type.
 */
function eventData(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}

/**
 * An event as GET /api/v1/events names it, without the account: the export nests its events under
 * their account, and the API adds its own `account` reference.
 */
export function wireEvent(e: Omit<FeedEvent, 'seq' | 'account' | 'icon'>) {
  return {
    id: e.id,
    type: e.type,
    occurred_at: e.occurredAt,
    received_at: e.receivedAt,
    value_gp: e.valueGp,
    item_id: e.itemId,
    npc_id: e.npcId,
    skill: e.skill,
    level: e.level,
    tier: e.tier,
    points: e.points,
    special_world: e.specialWorld,
    data: eventData(e.data),
    title: e.title,
    line: e.line,
  };
}
