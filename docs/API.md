# osrs-data-hub API v1

A read-only JSON API over the OSRS account data that guild members' HA Exporter RuneLite plugins send to
the hub. It is **pull-only**: poll `/snapshot` and the `/events` cursor feed; there are no webhooks (D-3).

- Base URL: `https://<your hub>/api/v1`
- Interactive reference: `https://<your hub>/docs/api`
- OpenAPI 3.1 document: `https://<your hub>/api/v1/openapi.json` (public, no key needed)
- Static copy: [openapi.json](openapi.json), built with `APP_URL=https://hub.example.com`. The project
  website renders it as its API reference. A test fails when it is stale; refresh it with
  `pnpm openapi:update`.

Design decisions: D-69 … D-77, D-88 … D-94, D-98, D-100, D-131 and D-136 in [ARCHITECTURE.md](ARCHITECTURE.md).

## Authentication

1. Sign in to the hub and open **API keys** (`/api-keys`). Create a key and choose:
   - a **name**;
   - the **categories** it may read (below);
   - its **accounts**: every account you can see, now and later, or only accounts you pick;
   - an **expiry**: never, 30, 90 or 365 days.

   You can hold at most 10 active keys.
2. The key, `ohub_<prefix>_<secret>`, is shown **once**. The hub keeps only a hash. If you lose it,
   revoke it and create a new one. What an active key reads (its name, categories and accounts) can
   be changed later with **Edit** without changing the key itself; a revoked or expired key can be
   deleted from the page.
3. Send it on every request:

       curl -H "Authorization: Bearer ohub_NM5kHo1WTn_…" https://hub.example.com/api/v1/me

What a key can read is worked out **on every request**: its categories ∩ its accounts ∩ what you, its
creator, can see right now under the owners' sharing settings. When someone stops sharing with you, your
keys stop seeing it immediately. Admin rights never apply through the API. Cookies are ignored.

These all get the same `401 unauthorized` (with `WWW-Authenticate: Bearer`): a missing, malformed,
unknown, revoked or expired key, or a key whose creator left the guild.

### Service keys (integration keys)

For the guild's own services (its live map, a shared bot) an admin creates a **service key** on
**Admin → Integrations** (`/admin/integrations`). Same format, categories and expiry as a user key, but
(D-88):

- it belongs to **no user**: offboarding anyone, the admin who created it included, never revokes it,
  and it counts towards nobody's limit of 10 keys;
- it reads what the **guild audience** sees (D-89): the accounts and categories whose sharing audience is
  *guild*. Accounts and categories set to *private* or *selected* stay hidden, exactly as for a member
  who is neither owner, contributor nor grantee, and so does an account its owner hid from the guild
  (D-104), which is left out whole as if it didn't exist. There is no admin override;
- its rate limit is its own: **600 requests per minute** unless the admin set another (1–6000);
  `/snapshot` stays at 1 per second;
- it alone sees `account_hash` (D-91), and it may name 50 accounts per bulk request instead of 10 (D-92);
- it alone can ask [`/members/{discord_id}`](#get-membersdiscord_id) whether a Discord account is a
  member of the hub and an admin (D-100). For a user key that endpoint doesn't exist;
- day-based periods (`period=day` on gains and leaderboards) use UTC, since it has no creator settings;
- its name, categories and rate limit can be edited while it is active, and it keeps working with the
  same secret: give the live map a new category by editing its key, not by making a new one (D-111).

`/me` tells the kinds apart: `key.kind` is `user` or `service`, and `user` is `null` for a service key.

| Category | Covers |
|---|---|
| `stats` | skills, XP history, gains, levels |
| `events` | loot, level-ups, deaths, collection log, diaries, combat tasks, superiors, slayer tasks |
| `activity` | online status, world, sessions and playtime, HP, prayer, active prayers, spellbook, slayer task, run energy, special attack, poison, potion effects |
| `location_live` | current coordinates (for the live map) |
| `location_history` | the 30-day trail |
| `equipment` | current gear and its change log |
| `inventory` | current inventory and wealth history |
| `hiscores` | ranks, boss kill counts, clues and minigames from the official hiscores (D-105) |

## Conventions

- **Success:** `{ "data": …, "meta": { "generated_at": "…", … } }`. Lists add `meta.count`.
- **Errors:** `{ "error": { "code": "…", "message": "…" } }`. A 400 adds `details: [{ path, message }]`.
- **Key names:** every key the hub defines is **snake_case** (D-77). Keys that are data pass through
  unchanged: skill names (`"Attack"`), equipment slots, item and account names, and an event's `data`
  object (the plugin's event, with the plugin's own camelCase keys).
- **Timestamps:** ISO-8601 UTC. **Ids:** opaque strings (account ids are 12 base62 characters; event ids
  are uuids).
- **Query parameters:**
  - lists are comma-separated (`skills=attack,defence`);
  - dates are ISO-8601 date-times with `Z` or an offset (`2026-09-29T10:00:00Z`);
  - booleans are `true`/`false`;
  - unknown parameters are ignored;
  - a repeated parameter keeps its last value.
- **Evolution:** v1 only changes additively. New fields and endpoints may appear, so ignore keys you
  don't know.
- **Not found vs not readable:** anything the key can't read answers **404 `not_found`** with exactly the
  body of an unknown id. An unknown account, one outside the key's accounts, and one whose category the
  key can't read all look the same.
- **Omitted vs not shared:** on `/accounts/{id}` and `/snapshot`, a section of a category the key can't
  read on that account is **left out**. A section the key may read but the player's plugin never sent is
  `{ "shared": false, "updated_at": null }` on `/accounts/{id}`, or `null` on `/snapshot`.
- **Stale locations:** a live location older than 2 minutes has `stale: true`.
- **Caching:** `Cache-Control: no-store` everywhere, except:
  - `/snapshot`: `private, no-cache` with a weak `ETag`; `If-None-Match` → `304`;
  - `/openapi.json`: `public, max-age=300`.

## Rate limits

| Limit | Value | On excess |
|---|---|---|
| Per key, all endpoints | 120 requests per sliding minute for a user key; 600 for a service key, or the limit its admin set (`/me` reports it) | `429 rate_limited` + `Retry-After` |
| Per key, `/snapshot` | 1 request per second | `429` + `Retry-After: 1` |
| Per key, `/events/stream` | 3 open streams per key (opening one counts as one request) | `429 rate_limited` + `Retry-After: 30` |
| Failed authentications per client IP | 30 per minute | every request from that IP gets `429` until the window passes |

Every authenticated response carries these headers:

- `X-RateLimit-Limit`: the key's requests per minute (120 for a user key);
- `X-RateLimit-Remaining`;
- `X-RateLimit-Reset`: seconds until the window frees a request (a delta, **not** a timestamp).

`Retry-After` is always a whole number of seconds. A `304` counts too. The limits are kept in the web
process's memory (D-5, D-72).

## CORS

Every response, errors included, carries:

- `Access-Control-Allow-Origin: *`;
- `Access-Control-Expose-Headers: ETag, Retry-After, WWW-Authenticate, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset`.

`OPTIONS` answers the preflight with `204` and:

- `Access-Control-Allow-Methods: GET, OPTIONS`;
- `Access-Control-Allow-Headers: Authorization, If-None-Match, Content-Type`;
- `Access-Control-Max-Age: 600`.

There are no credentials: send the key in the `Authorization` header. Browser apps such as a live map
can call the API directly.

## Errors

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | a malformed or out-of-range parameter (`details` names it) |
| 401 | `unauthorized` | no valid key |
| 404 | `not_found` | unknown or unreadable account, or an unknown path (which `/members/{discord_id}` is for a user key) |
| 429 | `rate_limited` | over a limit; wait `Retry-After` seconds |
| 503 | `unavailable` | the hub is busy or its database is unreachable; retry after `Retry-After` |
| 500 | `internal_error` | a bug; nothing about it is revealed |

    {"error":{"code":"not_found","message":"Account not found."}}
    {"error":{"code":"invalid_request","message":"The request is invalid.","details":[{"path":"from","message":"must be an ISO-8601 date-time with Z or an offset"}]}}

## Endpoints

Examples are shortened with `…`.

### GET /me

The key (kind, name, prefix, categories, scope, rate limit, expiry), its creator (`null` for a service
key) and how many accounts it can see. Useful as a connection test.

    GET /api/v1/me

    {"data":{"key":{"id":"01a0ed84-1852-7784-9a43-157469f2bddc","kind":"user","name":"Home Assistant","prefix":"NM5kHo1WTn",
     "categories":["stats","events","activity","location_live"],"account_scope":"all_visible","rate_limit_per_minute":120,"expires_at":null},
     "user":{"name":"Owner"},"visible_accounts":2},"meta":{"generated_at":"2026-09-29T14:14:12.330Z"}}

    {"data":{"key":{"id":"…","kind":"service","name":"Guild live map","prefix":"…","categories":["activity","location_live"],
     "account_scope":"all_visible","rate_limit_per_minute":600,"expires_at":null},"user":null,"visible_accounts":14},"meta":{…}}

### Owner identity and `account_hash`

`/snapshot`, `/accounts` and `/accounts/{id}` carry, on every account:

- `owner`: `{ "name", "discord_id" }`, the account's owner as the hub's guild page shows them to every
  member, or `null` when the account has no active owner (D-90). Contributors are never exposed.
- `account_hash` (**service keys only**, omitted for user keys, D-91): the plugin's salted SHA-224
  `accountHash`, the value the plugin sends to any endpoint it is paired with. A service that players
  also pair with directly can match a hub account to the same player without relying on the name.

### GET /accounts?names=&ids=&online=

The visible accounts, sorted by name.

Parameters:

- `names`: comma-separated display names, case-insensitive (at most 100);
- `ids`: comma-separated account ids (at most 100);
- `online=true|false`.

With `names` and/or `ids`, only matching accounts are returned. `online`, `world` and `last_seen` are
`null` without `activity`, and such accounts never pass an `online` filter.

    GET /api/v1/accounts?online=true

    {"data":[{"id":"oC8RsqiTuyak","name":"Alpha Main","account_hash":"3f0c…","type":0,"type_label":"Normal",
     "owner":{"name":"Owner","discord_id":"100000000000000042"},"online":true,"world":302,
     "last_seen":"2026-09-29T14:13:42.046Z"}],"meta":{"generated_at":"…","count":1}}

(`account_hash` appears for a service key only.)

### GET /accounts/{id}

One account's current state, section by section:

| Section | Category |
|---|---|
| `presence`, `vitals` | `activity` |
| `skills` | `stats` |
| `location` | `location_live` |
| `equipment` | `equipment` |
| `inventory`, `bank` | `inventory` |

Each section sent by the plugin carries `shared: true` and `updated_at`.

    GET /api/v1/accounts/oC8RsqiTuyak

    {"data":{"id":"oC8RsqiTuyak","name":"Alpha Main","type":0,"type_label":"Normal",
     "owner":{"name":"Owner","discord_id":"100000000000000042"},"first_seen":"2026-09-29T13:24:12.046Z",
     "categories":["stats","events","activity","location_live"],
     "presence":{"shared":true,"updated_at":"2026-09-29T14:13:42.046Z","online":true,"world":302,"special_world":false,
                 "game_state":"LOGGED_IN","last_seen":"2026-09-29T14:13:42.046Z"},
     "vitals":{"shared":true,"updated_at":"…","hp":{"current":99,"max":99},"prayer":{"current":99,"max":99},"spellbook":"lunar","active_prayers":["PROTECT_FROM_MELEE","PIETY"]},
     "slayer":{"shared":true,"updated_at":"…","task":{"name":"Abyssal demons","location":"Catacombs of Kourend",
               "remaining":87,"amount":160},"points":1234,"streaks":{"normal":99,"wilderness":12,"mortimer":5}},
     "skills":{"shared":true,"updated_at":"…","total_level":2372,"overall_xp":534951983,
               "skills":[{"skill":"Overall","level":2372,"real_level":2372,"xp":534951983},
                         {"skill":"Attack","level":108,"real_level":99,"xp":34517847},…]},
     "location":{"shared":true,"updated_at":"…","x":3164,"y":3487,"plane":0,"is_on_boat":false,"stale":false}},
     "meta":{"generated_at":"…"}}

A section the plugin never sent looks like `"inventory":{"shared":false,"updated_at":null}`. Without
`activity`, the `updated_at` of skills, equipment and inventory is cut to the UTC day (D-50).

`slayer` (`activity`, plugin after 1.6.2, D-141) is the slayer state as the plugin last sent it, also
while the player is offline (a task stays assigned): `task` (`null` between tasks) with `name` (as the
game names it, `null` when the plugin couldn't look it up), `location` (Konar's tasks only, and only for
a key that reads `location_live` or `location_history`), `remaining` and `amount` (the task's size when
it was assigned); `points`; and `streaks` `normal`, `wilderness` (Krystilia) and `mortimer`, each `null`
when not sent. Tasks given and finished are the events `slayer_task_assigned` and
`slayer_task_complete` (`points` is the points the task gave).

`status` (`activity`, plugin after 1.6.3, D-143) is how the player stands now: `run_energy` and
`special_attack` (whole percent), `running`, `poison` `{type, damage}` (`type` `none`, `poison` or
`venom`, `damage` the next hit or `null`), `wilderness_level` (`null` outside the wilderness, and for a
key without `location_live`) and `effects`, the potions and other effects running now, each `{id, name,
ends_at, precision_ms}`: `id` is RuneLite's GameTimer name in lower case (`stamina`, `antifire`,
`divine_super_combat`, `teleblock`, …; show an unknown one by its `name`), `ends_at` when it ends, up to
`precision_ms` late. An effect whose end has passed is left out. Offline there are no effects, no poison
and no wilderness level; run energy and special attack keep their last value.

`equipment` and `inventory` hold `items` and `value` (Σ `ge_price × quantity`). An item is
`{id, name, quantity, ge_price, ha_price, equipment_slot, inventory_slot}`, one entry per occupied slot
(five sharks are five entries). `equipment_slot` (`HEAD`, `WEAPON`, …) is set on equipment items.
`bank` (`inventory`, plugin 1.6.3 and later, D-146) is the bank's GE value as the plugin last read it:
`{value, read_at}`. The plugin reads the bank only while it is open, so `read_at` (also the section's
`updated_at`) can be days old; the same value counts in `/wealth`.

    "bank":{"shared":true,"updated_at":"2026-12-06T18:02:11.000Z","value":2847193650,"read_at":"2026-12-06T18:02:11.000Z"}

`inventory_slot` is the inventory slot, 0–27, left to right and then top to bottom (row = slot / 4,
column = slot % 4), from plugin 1.5.1 on; it is `null` on equipment and in inventories sent by an
older plugin, whose items are in the order the plugin sent them (D-86).

    "inventory":{"shared":true,"updated_at":"…","value":1650900,
                 "items":[{"id":4151,"name":"Abyssal whip","quantity":1,"ge_price":1650000,"ha_price":72000,"equipment_slot":null,"inventory_slot":0},
                          {"id":385,"name":"Shark","quantity":1,"ge_price":900,"ha_price":60,"equipment_slot":null,"inventory_slot":27}]}

### GET /snapshot?since=

Every visible account in one response, built for polling every 2–10 s. Limited to 1 request per second
per key.

Each account has `id`, `name`, `type`, `type_label`, `owner` and `categories` (and `account_hash` for a
service key). The other fields depend on the key's categories on that account:

- `activity`: `online`, `world`, `special_world`, `world_types` (the last world's types as the plugin
  sent them, such as `MEMBERS`, `PVP`, `SEASONAL`; `null` until sent; D-146), `game_state`, `last_seen`, `hp`, `prayer`,
  `spellbook`, `active_prayers` (RuneLite `Prayer` names in prayer book order, such as
  `PROTECT_FROM_MELEE`, `PIETY`, `RP_TRINITAS`; `[]` when none is on or the account is offline, `null`
  until the plugin first sent them; D-119), `slayer` (`{task, points, streaks}` as in `/accounts/{id}`,
  `null` until the plugin first sent it; D-141), `status` (as in `/accounts/{id}`, `null` until the plugin
  first sent it; D-143);
- `location_live`: `location` (with `stale` and `updated_at`);
- `stats`: `skills`;
- `equipment`: `equipment`;
- `inventory`: `inventory` and `bank` (`{value, read_at}` as in `/accounts/{id}`, `null` until the
  plugin first sent a bank value; D-146).

A field is omitted without its category, and `null` when readable but never sent. `game_state` is the
last game state the plugin sent (`LOGGED_IN`, `LOGIN_SCREEN`, `HOPPING`, …), the same value as
`presence.game_state` on `/accounts/{id}` (D-94), except that it's `null` once an in-game state
timed out (`online` turned false without the plugin reporting a logout, e.g. a crashed client), so it
never says `LOGGED_IN` for an offline account.

    GET /api/v1/snapshot
    → 200, ETag: W/"iJSsXZ1wy4SjrMLJMHceEMf2oLc", Last-Modified: Tue, 29 Sep 2026 14:13:42 GMT

    {"data":[{"id":"oC8RsqiTuyak","name":"Alpha Main","type":0,"type_label":"Normal",
      "owner":{"name":"Owner","discord_id":"100000000000000042"},"categories":["stats","events","activity","location_live"],
      "online":true,"world":302,"special_world":false,"game_state":"LOGGED_IN","last_seen":"2026-09-29T14:13:42.046Z",
      "hp":{"current":99,"max":99},"prayer":{"current":99,"max":99},"spellbook":"lunar",
      "location":{"x":3164,"y":3487,"plane":0,"is_on_boat":false,"stale":false,"updated_at":"2026-09-29T14:13:42.046Z"},
      "skills":{"total_level":2372,"overall_xp":534951983,"skills":[…]}},
     {"id":"jHSfP5UICcQt","name":"Bravo Alt",…,"online":false,"location":null,…}],
     "meta":{"generated_at":"…","count":2,"last_modified":"2026-09-29T14:13:42.046Z"}}

    GET /api/v1/snapshot   (If-None-Match: W/"iJSsXZ1wy4SjrMLJMHceEMf2oLc")
    → 304 Not Modified (no body)

The `ETag` hashes the response itself (D-74), so it also changes when an account goes offline or a
location turns stale without new data arriving.

**Polling with `since`:** pass the previous `meta.last_modified` as `since` to get only the accounts that
changed after it.

- Accounts that changed up to 30 s before `since` are sent again; merge them by `id`.
- Accounts whose `activity` the key can't read are always sent.
- An account that leaves the key's reach simply stops appearing, so fetch without `since` now and then.
- A sharing change alone is no new data: an account whose `categories` changed (a category made private
  or shared again, `hiscores` included) is not sent with `since` until something else about it changes.
  The next read without `since` has the new `categories`.

### GET /accounts/{id}/xp?skills=&from=&to=&resolution=

XP series of one account (`stats`).

Parameters:

- `skills`: case-insensitive, at most 30; default Overall;
- `from`/`to`: default the last 7 days;
- `resolution`: `auto|5m|1h|1d`, default `auto` (5m up to 7 days, 1h up to 90, 1d beyond, coarser above
  5000 points).

Points are `[bucket start, XP at the end of the bucket]`. XP only changes where a point is. The value in
effect at `from` is carried in as the first point.

    GET /api/v1/accounts/oC8RsqiTuyak/xp?skills=attack&resolution=1h

    {"data":{"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"resolution":"1h",
     "from":"2026-09-22T14:14:12.370Z","to":"2026-09-29T14:14:12.370Z",
     "series":[{"skill":"Attack","points":[["2026-09-29T13:00:00.000Z",34512847],["2026-09-29T14:00:00.000Z",34517847]]}]},
     "meta":{"generated_at":"…"}}

### GET /xp?accounts=a,b&skills=&from=&to=&resolution=

The same series for several accounts, in request order: 1–10 accounts with a user key, 1–50 with a
service key (D-92). If any account isn't readable (`stats`), the whole request is a 404 naming it, as if
it didn't exist; more accounts than the key's cap is a 400.

    GET /api/v1/xp?accounts=oC8RsqiTuyak,jHSfP5UICcQt&skills=overall&resolution=1d

    {"data":{"resolution":"1d","from":"…","to":"…","accounts":[
      {"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"resolution":"1d","from":"…","to":"…",
       "series":[{"skill":"Overall","points":[["2026-09-29T00:00:00.000Z",534951983]]}]},…]},"meta":{…}}

### GET /accounts/{id}/gains?period=day|week|month|year (or from=&to=)

XP gained per skill (`stats`): every skill the account has, Overall first, 0 when nothing was gained.

- `day`: since local midnight in the key creator's time zone;
- `week`/`month`/`year`: the last 7/30/365 days;
- default `day`.

Give either `period` or `from` (optionally with `to`), not both.

    GET /api/v1/accounts/oC8RsqiTuyak/gains?period=week

    {"data":{"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"period":"week","from":"2026-09-22T14:14:12.421Z",
     "to":"2026-09-29T14:14:12.421Z","gains":[{"skill":"Overall","xp":5000},{"skill":"Attack","xp":5000},…]},"meta":{…}}

### GET /events?cursor=&types=&accounts=&min_value=&item=&npc=&limit=&from=&to=

The cursor feed of events on accounts whose `events` category the key can read (see
[The events cursor](#the-events-cursor)). With `from` and/or `to` it reads a time range instead (see
[Events in a time range](#events-in-a-time-range)).

Parameters:

- `types`: `loot`, `pk_loot`, `death`, `level_up`, `collection_log`, `superior_spawn`,
  `achievement_diary`, `combat_task`, or an unknown plugin type as sent;
- `accounts`: up to 100 ids, each readable, else 404;
- `min_value`: `value_gp` ≥ this;
- `item` (2–64 characters, case-insensitive, part of a name): only `loot` and `pk_loot` events with an
  item whose name contains it. Any item of the drop counts, not only the one in `item_id` (D-136);
- `npc` (the same rules): only events whose NPC name contains it: the source of `loot` and `pk_loot`,
  the killer of a `death`, the monster of a `superior_spawn`;
- `limit`: 1–500, default 100;
- `from`, `to`: read a time range instead of the feed; `to` defaults to now, `from` to 30 days before
  `to`.

`item` and `npc` work in both modes and combine with the other filters. A hub from before them ignores
them (unknown parameters are ignored), so a client that needs them should check `/openapi.json`.

`data` is the page of events, oldest first; `meta.next_cursor` is the cursor for the next call. Each
event's `data` is the plugin's event object, passed through unchanged (its shape depends on `type`).
`data.location` on deaths and superiors is removed unless the key reads `location_live` or
`location_history` on that account.

    GET /api/v1/events?cursor=djE6MA&types=loot&min_value=1000000

    {"data":[{"id":"01a0ed84-1827-7008-ad3e-ffb85a03171a","type":"loot","account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},
      "occurred_at":"2026-09-29T14:13:40.046Z","received_at":"2026-09-29T14:13:42.046Z","value_gp":35237280,
      "item_id":11828,"npc_id":3162,"skill":null,"level":null,"tier":null,"points":null,"special_world":false,
      "data":{"type":"loot","eventId":"d57690f0-…","timestamp":1790691220046,
              "data":{"type":"NPC","npcId":3162,"totalValue":35237280,"items":[{"id":11828,"name":"Armadyl chestplate","gePrice":35236970,…},…],…}},
      "title":"Loot","line":"Alpha Main received Armadyl chestplate (35.2M) from Kree'arra"}],
     "meta":{"generated_at":"…","count":1,"next_cursor":"djE6MQ"}}

### GET /events/stream?types=&accounts=&min_value=

The same events as the cursor feed, pushed as Server-Sent Events as soon as the hub has stored them
(D-145): no settle margin and no poll interval, so a loot drop or a death arrives within about a
second. The client opens the stream with its key, so the hub never needs to reach it. Same key, same
`events` access, same redaction and the same event object as `/events`. `types`, `accounts` and
`min_value` work as there; `item`, `npc`, `cursor`, `limit`, `from` and `to` are not taken.

    GET /api/v1/events/stream?types=loot,death
    Authorization: Bearer ohub_…
    Accept: text/event-stream

    retry: 5000
    : connected

    : ping

    event: event
    data: {"id":"01a0ed84-…","type":"loot","account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},…}

    event: unauthorized
    data: {}

- An `event` message's `data` is one event, exactly as one entry of `/events`' `data`.
- Only events stored after the stream opened: there is no replay and no `Last-Event-ID`. A client that
  must not miss an event (while it reconnects, or while the hub restarts) follows the cursor feed as
  well and drops duplicates by `id` (or by the plugin's `data.eventId`). An event can arrive on the
  stream before the cursor feed serves it, never only on the stream.
- A comment line (`: ping`) every 15 s. Each one also checks the key again: a key that was
  revoked, expired or whose creator left gets `event: unauthorized` and the stream ends. Don't
  reconnect with that key. Sharing changes apply to the next event without reconnecting.
- At most 3 open streams per key; the next is `429 rate_limited` with `Retry-After: 30`. Errors before
  the stream starts are the usual JSON errors (401, 404 for an account the key can't read, 422).
- The stream ends when the hub restarts. Reconnect with a growing, jittered delay (for example 1 s
  doubling to 60 s, plus up to a few seconds at random) so that many clients don't all return in the
  same second, and treat a 404 on this path as a hub from before the stream: poll `/events` only.
- Keep the read timeout above the heartbeat (30 s or more), and turn off response buffering in a
  proxy in front of the hub (the hub sends `X-Accel-Buffering: no`).
- Each open stream holds no database connection: the hub listens once per process and each stream
  runs one small query when events were stored.

### GET /accounts/{id}/sessions?from=&to=

Play sessions overlapping the range, newest first (`activity`). Default: the last 30 days.

    {"data":{"account":{…},"from":"…","to":"…","sessions":[{"id":"01a0ed84-…","started_at":"2026-09-29T13:24:12.046Z",
     "ended_at":null,"last_seen_at":"2026-09-29T14:13:42.046Z","duration_ms":2970000,"worlds":[302],"end_reason":null}]},"meta":{…}}

`end_reason` is `logout`, `shutdown`, `disabled`, `timeout`, or `null` while the session is open.

### GET /accounts/{id}/equipment-history?from=&to=

Every change of the worn set, newest first, each with the whole set after it (`equipment`). Default: 30
days.

    {"data":{"account":{…},"from":"…","to":"…","changes":[{"changed_at":"2026-09-29T13:24:12.046Z",
     "items":[{"id":10828,"name":"Helm of Neitiznot","quantity":1,"ge_price":47601,"ha_price":30000,"equipment_slot":"HEAD","inventory_slot":null},…]}]},"meta":{…}}

### GET /accounts/{id}/wealth?from=&to=

Wealth per UTC day, oldest first (`inventory`): inventory and equipment at GE prices plus the bank as
the plugin last read it (`bank_value`, null on days before it sent one; D-124). Default: 30 days. The
MCP tool `wealth` answers with it (D-139).

    {"data":{"account":{…},"from":"…","to":"…","days":[{"day":"2026-09-29","last_value":2931668594,"max_value":2931668594,"bank_value":2847193650}]},"meta":{…}}

### GET /accounts/{id}/locations?from=&to=

The location trail, oldest first (`location_history`, kept 30 days). Default: the last **24 hours**
(the other histories default to 30 days).

    {"data":{"account":{…},"from":"…","to":"…","truncated":false,"points":[
      {"at":"2026-09-29T13:24:25.236Z","x":3164,"y":3487,"plane":0,"world":302,"is_on_boat":false,"region":"Grand Exchange","via":null},
      {"at":"2026-09-29T13:24:25.832Z","x":3166,"y":3489,"plane":0,"world":302,"is_on_boat":false,"region":"Grand Exchange","via":"move"},…]},"meta":{…}}

- **`region`** is the place, as the live map names it ("Lumbridge", "Near Lumbridge" beside it,
  "Wilderness (level 20)", "Ferox Enclave", "An instance"), or null where none applies. The same
  field is on the location of `/snapshot` and `/accounts/{id}`; the names are `GET /regions.json`
  (D-138).

- **What a point is.** With plugin 1.6 or newer: every tile the player was on, one point per game
  tick (0.6 s) on which the tile, plane or boat state changed, dated by the player's PC (D-102). With
  an older plugin, and while a player stands still: one point a minute.
- **`via`** says how the player got to a point from the one before it (D-103). Only `move` is a
  line to draw.

  | `via` | What happened |
  | --- | --- |
  | `move` | Walked, ran or sailed: the point is within reach of the one before. Stairs are a move to another `plane`. |
  | `entrance` | Into or out of the underground (a cave, a dungeon, a basement), which lies 6400 tiles north of the surface. The player went through an entrance at this spot. |
  | `house` | From one room of a player-owned house to the next. The player walked, but the coordinates are those of the map area each room was copied from, so they jump. |
  | `instance` | The same between two rooms of the Gauntlet, the Corrupted Gauntlet or the Chambers of Xeric, which the game also builds from copied rooms. |
  | `teleport` | Anything else that wasn't walked: a teleport, including into or out of the house or an instance. |
  | `gap` | More than 5 minutes since the point before: offline, not sharing, or a stretch that never reached the hub. Nothing is known about what happened in between. |
  | `null` | The first point of the trail, when the point before it lies before `from`. |

  - Reach is one game tick's run: 2 tiles plus 6 of margin for lag, 8 in all, and 4 plus 6 while
    both points are on a boat (`is_on_boat`). The time since the point before plays no part: a
    point is the tick on which the tile changed, so a player who stood for 40 seconds and is then
    110 tiles away didn't walk there.
  - More labels may be added. Treat one you don't know as "not walked".
  - The label belongs to the pair of points, so it is only right on the trail as the hub returns it.
    When you thin a trail, keep both points of every step that isn't a `move`.
  - A point a minute from an older plugin (its `at` is a whole minute) is judged by the time since
    the point before instead, 2 tiles per 0.6 s: a minute's run is within reach, so a teleport of
    under 200 tiles reads as a `move`.
  - A stretch of a 1.6 trail that never reached the hub and was walked reads as a `teleport` when
    it is shorter than 5 minutes: the hub can't tell it from one.
  - A late message can add a point between two you already have, which changes the label of the
    point after it.
  - When `truncated` is true the first point has its label too: the hub knows the point it left out.
- **`world`** is the world of the message a point arrived in, so tiles walked just before a hop carry
  the new world.
- **Limit.** At most 20,000 points, the newest ones. `truncated: true` means older points in the
  range were left out: ask again with `to` set to the first point's `at` (that point is returned
  again, as the last one).
- **Following a trail.** Ask with `from` set to the last point's `at`. A point can be dated up to 10 s
  after the hub received it, and a late message can add points up to 30 minutes back: a message up to
  15 minutes old keeps its own times, and its points may lie up to 15 minutes before it. So overlap the
  requests rather than assuming the trail only grows at its end.
- **The same stretch twice.** The hub knows a point it already has by its time. It keeps the
  plugin's times only for a message dated between 15 minutes before and 10 s after the moment it
  arrives; a message from a PC whose clock runs further ahead is dated by its arrival instead. When
  the plugin sends such a message a second time although the first copy arrived (after a timeout,
  for one), the two copies are dated differently and the trail holds that stretch twice: the same
  tiles again some seconds later, 30 s later in a test with a clock 30 s ahead. A stretch that
  waited in the plugin's queue during an outage arrives late and is dated differently from the
  messages that arrived on time: it lies some seconds late in the trail, mixed with what was
  walked after it. A correct clock gives every point once. Up to plugin 1.6.1 only a message with
  an event in it is sent again; HA Exporter pull request 45 (unmerged on 2026-10-06) sends every
  message with trail points again. The hub leaves this as it is (D-102,
  [PLUGIN-14](gotchas/plugin.md#plugin-14)).

### GET /locations?accounts=a,b&from=&to=

The location trails of several accounts in one call (`location_history`), in request order, each
what `/accounts/{id}/locations` returns for the same range. 1–10 accounts with a user key, 1–50 with
a service key (D-92). If any account isn't readable, the whole request is a 404 naming it. Default:
the last 24 hours.

One response holds at most 100,000 points, shared equally between its accounts: each trail gets
`min(20,000, ⌊100,000 / accounts⌋)` points, so up to 5 accounts nothing differs from the per-account
endpoint, 8 accounts get 12,500 each and 50 get 2,000. Each trail has its own `truncated`; page a
truncated one with `to`, per account or in a call that names fewer accounts.

    GET /api/v1/locations?accounts=oC8RsqiTuyak,jHSfP5UICcQt

    {"data":{"from":"…","to":"…","accounts":[
      {"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"truncated":false,"points":[{"at":"2026-09-29T13:24:25.236Z","x":3164,"y":3487,"plane":0,"world":302,"is_on_boat":false,"via":null},…]},
      {"account":{"id":"jHSfP5UICcQt","name":"Bravo Alt"},"truncated":false,"points":[]}]},"meta":{…}}

### GET /accounts/{id}/day?date= (or from=&to=)

What an account did on a date, in one call (D-138; the MCP tool `day_summary` answers with it):

    {"data":{"account":{…},"timezone":"Europe/Amsterdam","dates":{"from":"2026-11-02","to":"2026-11-02"},
      "from":"2026-11-01T23:00:00.000Z","to":"2026-11-02T19:41:00.000Z",
      "sessions":{"count":2,"total_ms":12600000,"list":[{"started_at":"…","ended_at":null,"duration_ms":5400000,"worlds":[302]},…]},
      "gains":{"total":412000,"skills":[{"skill":"Slayer","xp":250000},…]},
      "events":{"count":31,"by_type":{"loot":24,"level_up":5,"collection_log":2},"top":[…],"collection_log":[…],"truncated":false},
      "places":{"stays":14,"teleports":6,"list":[{"name":"Catacombs of Kourend","region":6557,"ms":5100000,"visits":2},…],"truncated":false}},"meta":{…}}

- **Dates.** `date=YYYY-MM-DD` for one date (default today), or `from` and `to` for up to 7. A date
  is a calendar date in the time zone of whoever made the key (their settings; UTC for a service
  key), which `timezone` says; `from`/`to` in the body are the instants covered, ending now for
  today. A date that hasn't started yet, or a malformed one, is a 400.
- **Sections.** Each is what its own endpoint serves for the same instants, and is only there when
  the key reads its category: `sessions` (`activity`, as `/sessions`: overlapping the dates, newest
  first), `gains` (`stats`, as `/gains`: Overall as `total`, then the skills that gained, most
  first), `events` (`events`, as `/events?from=&to=`: counted per type, the 5 most valuable and the
  collection log slots, each an event as `/events` serves it; `truncated` past 2,000 events) and
  `places` (`location_history`, as `/locations`: the trail as stays at a named place; a stay ends when
  the player moves to another place or at a `gap`; per place the time and the stays, most time first,
  at most 50). A key that reads none of the four gets the account's 404.

### GET /accounts/{id}/progress?range= (or from=&to=)

The account's Progress page for a range, in one call (D-139; the MCP tool `progress` answers with it).
It reads the page's own model, so it says what the page says, narrowed to the key:

    {"data":{"account":{…},"timezone":"Europe/Amsterdam","range":"7d","from":"2026-10-26T19:41:00.000Z","to":"2026-11-02T19:41:00.000Z",
      "playtime":{"sessions":9,"online_ms":61200000,"active_ms":48300000,"longest_ms":14400000,
        "activities":[{"name":"Slayer","ms":21000000},{"name":"Zulrah","ms":9000000},…,{"name":"Other","ms":1200000}],
        "days":[{"date":"2026-10-27","active_ms":7200000,"activities":[{"name":"Slayer","ms":5400000},…]},…]},
      "xp":{"gained":1840000,"skills":[{"skill":"Slayer","level":91,"xp":6012000,"gained":610000,"xp_per_hour":52000},…]},
      "loot":{"gp":48200000,"drops":312},
      "bosses":{"kills":143,"read_at":"2026-11-02T18:10:00.000Z","list":[{"boss":"Zulrah","kill_count":1205,"gained":61,"rank":40120,"gp":18300000},…]},
      "wealth":{"change":-12500000},
      "goals":[{"kind":"level","target":"Slayer","value":95,"current":91,"progress":0.62,"remaining":2600000,"per_day":87000,"eta_days":30}]},"meta":{…}}

- **Range.** `range` is `today` (since local midnight), `7d` (default), `30d`, `90d` or `1y`, each
  ending now; or `from` and `to`, dates (`YYYY-MM-DD`, both included) or instants. A custom range
  over 366 days keeps its end. Days (`today`, `playtime.days`) are in the key creator's time zone
  (UTC for a service key), which `timezone` says.
- **Sections**, each only with its category (a key that reads none of them gets the account's 404):
  - `playtime` (`activity` and `stats`): play sessions in the range, time logged in (`online_ms`) and
    active time (`active_ms`: 5-minute blocks with XP, a drop, a step, an inventory change or a gear
    change; D-107, D-127), the longest session, and where the active time went: per activity (a skill,
    a boss, …; the top 8 and `Other`) and per day. Blocks with no activity to name (a walk, an
    inventory change) count in `active_ms` but in no activity, as on the page.
  - `xp` (`stats`): XP gained (Overall; hiscores fills of mobile play included), and every skill with
    its level, XP, gain and `xp_per_hour` over its active time (null without such time).
  - `loot` (`events`): the value of the drops and their number.
  - `bosses` (`hiscores`): the boss kills the hiscores gained between readings in the range (an
    account's first reading counts none), and every boss on the hiscores with its kill count, rank,
    kills gained and the loot from it (`gp`, null without `events`). `read_at` is cut to the UTC day
    without `activity` (D-50).
  - `wealth` (`inventory`): wealth at the end minus the start (as `/wealth`), null without readings.
  - `goals`: the owner's goals, level and XP goals with `stats`, kill-count goals with `hiscores`;
    `per_day` and `eta_days` are over the range.

### GET /leaderboards/gains?skill=&period=day|week|month

The guild's gains leaderboards over accounts whose `stats` the key reads: the top 10 per skill, only
accounts that gained XP.

- Without `skill`: Overall first, then every skill anyone gained XP in.
- With `skill`: exactly that board.
- Default `period=day`.

    GET /api/v1/leaderboards/gains?skill=attack

    {"data":{"period":"day","from":"2026-09-29T00:00:00.000Z","to":"2026-09-29T14:14:12.533Z",
     "leaderboards":[{"skill":"Attack","entries":[{"rank":1,"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"gain":5000}]}]},"meta":{…}}

### GET /leaderboards/loot?period=day|week|month&limit=

The period's most valuable drops over accounts whose `events` the key reads (D-94).

- Only `loot` and `pk_loot` events with a `value_gp`, never on a special world, that occurred between
  `from` and `to`.
- Highest `value_gp` first; drops of equal value newest first. `rank` counts from 1.
- `period` as for the gains leaderboards (`day` since local midnight in the key creator's time zone,
  UTC for a service key; `week`/`month` the last 7/30 days). Default `period=day`.
- `limit`: 1–50, default 10.
- Each `event` is exactly what `/events` serves for it, `data.location` removed the same way. A drop
  can show up here a few seconds before the `/events` cursor serves it, which holds back events
  younger than its settle margin.
- `entries` is empty when nothing qualifies, also for a key that reads no account's `events`.
- The admin's guild feed filter (D-81) doesn't apply, as for the rest of the API.

    GET /api/v1/leaderboards/loot?period=week&limit=2

    {"data":{"period":"week","from":"2026-09-22T14:14:12.533Z","to":"2026-09-29T14:14:12.533Z",
     "entries":[
      {"rank":1,"event":{"id":"01a0ed84-1827-7008-ad3e-ffb85a03171a","type":"loot","account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},
        "occurred_at":"2026-09-29T14:13:40.046Z","received_at":"2026-09-29T14:13:42.046Z","value_gp":35237280,
        "item_id":11828,"npc_id":3162,"skill":null,"level":null,"tier":null,"points":null,"special_world":false,
        "data":{"type":"loot","eventId":"d57690f0-…","timestamp":1790691220046,"data":{…}},
        "title":"Loot","line":"Alpha Main received Armadyl chestplate (35.2M) from Kree'arra"}},
      {"rank":2,"event":{"id":"…","type":"pk_loot","account":{"id":"jHSfP5UICcQt","name":"Bravo Alt"},"value_gp":1250000,…}}]},
     "meta":{"generated_at":"…"}}

### GET /leaderboards/kills?boss=&period=week|month

The guild page's boss leaderboards (D-110, D-139): boss kills gained over the last 7 days (`week`,
default) or 30 (`month`), the top 10 per boss, over accounts whose `hiscores` the key reads and that
aren't hidden from the guild. Kills are the rises between hiscore readings, so an account's first
reading counts none, and there is no `day`: the hub reads the hiscores after a session.

- Without `boss`: every boss anyone gained kills of, the most kills in total first.
- With `boss` (case-insensitive, as the hiscores name it): that board, empty when nobody gained any.

    GET /api/v1/leaderboards/kills?boss=zulrah

    {"data":{"period":"week","from":"2026-10-26T19:41:00.000Z","to":"2026-11-02T19:41:00.000Z",
     "leaderboards":[{"boss":"Zulrah","entries":[{"rank":1,"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"kills":61}]}]},"meta":{…}}

### GET /accounts/{id}/hiscores

What the hub last read from the official OSRS hiscores for the account (`hiscores`, D-105). The hub
looks an account up about 10 minutes after a session ends, once a day otherwise, and at once when it
is new or renamed, so polling every few minutes is plenty. Not part of `/snapshot`.

    {"data":{"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"status":"ok","fetched_at":"2026-10-09T21:40:00.000Z",
     "mode":"ironman",
     "skills":[{"skill":"Overall","level":2277,"xp":312000000,"rank":91000,"mode_rank":4100},
       {"skill":"Attack","level":99,"xp":13034431,"rank":120000,"mode_rank":5100},…],
     "activities":[{"activity":"Zulrah","kind":"boss","score":512,"rank":12000,"mode_rank":800},
       {"activity":"Clue Scrolls (all)","kind":"clue","score":340,"rank":50000,"mode_rank":null},…]},"meta":{…}}

- `status`: `ok`; `pending` (not looked up yet); `not_found` (the name isn't on the hiscores: renamed,
  or too low to be ranked); `mismatch` (the hiscores showed less XP than the plugin already reported:
  they lag, or the name is someone else's now). For the last two, the data is the last ok lookup's.
- `fetched_at`: when the data was read; `null` if never (then both lists are empty). Without
  `activity` on the account, cut to the start of its UTC day (D-50): lookups follow the end of a
  session.
- `mode`: `regular`, `ironman`, `hardcore_ironman` or `ultimate_ironman`, from the account type. Group
  irons are `regular`.
- `skills`: every skill, Overall first, names as Jagex writes them. `level` is the real level (the
  total level for Overall); `xp` and `rank` are `null` where the hiscores list none.
- `activities`: only scores above 0, in Jagex's order, names as Jagex writes them. A missing one is
  below the hiscores' threshold (5 kills for most bosses) or never done. `kind` is `boss`, `clue` or
  `activity` (minigames, points, Collections Logged); a name the hub doesn't know counts as `boss`.
- `rank` is on the main hiscores, `mode_rank` on the account's own iron table (`null` for `regular`
  and where it isn't listed).

### GET /hiscores?accounts=a,b

The same for several accounts, in request order: at most 10 with a user key, 50 with a service key
(D-92), each of which the key must read `hiscores` of (else 404 naming it). Without `accounts`, every
visible account whose `hiscores` the key reads, by name.

    {"data":[{"account":{…},"status":"ok","fetched_at":"…","mode":"regular","skills":[…],"activities":[…]},…],
     "meta":{"generated_at":"…","count":2}}

### GET /accounts/{id}/collection-log?source=&since=&limit=

The account's collection log, as its collection log page shows it (D-118, D-131): the count from the
official hiscores (`hiscores`) and the slots the hub saw logged (`events`). The key needs one of the
two on the account, else 404; the part it can't read is `null`.

    GET /api/v1/accounts/oC8RsqiTuyak/collection-log?limit=2

    {"data":{"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},
      "total":{"logged":612,"rank":4321,"mode_rank":null,"mode":"regular","fetched_at":"2026-10-24T10:17:00.000Z","gained_30d":3},
      "slots":[{"item":"Tanzanite fang","item_id":12922,"kill_count":212,"value_gp":10221949,
                "logged_at":"2026-10-21T18:00:03.000Z","source":"Zulrah"},
               {"item":"Pet snakeling","item_id":12921,"kill_count":null,"value_gp":0,
                "logged_at":"2026-10-20T09:00:00.000Z","source":null}],
      "groups":[{"source":"Zulrah","count":4},{"source":"Vorkath","count":1},{"source":null,"count":2}]},
     "meta":{"generated_at":"…","count":2,"truncated":true}}

- `total.logged`: "Collections Logged" on the hiscores, the whole log's count; `null` when the
  hiscores don't list the account for it. `gained_30d` is its rise over 30 days (never counting a
  first reading). `fetched_at` is cut to the UTC day without `activity`, as on `/hiscores` (D-50).
- `slots`: only what the hub saw: slots logged since the account was paired, never on a special world,
  each item once (at the first time). Newest first. `kill_count` is what the plugin read from the chat;
  `source` is the loot source of the drop that came within 10 seconds of it, `null` without one (pets,
  shop rewards). At most the newest 2,500 are read.
- `source` keeps only slots from that source (case-insensitive); `since` only slots logged at or after
  it; `limit` (1–500, default 100) cuts `slots`, and `meta.truncated` says it did.
- `groups` counts every slot that matched the filters, not only those listed: the most first, `null`
  last.

### GET /collection-log?item=&accounts=&limit=

The guild's collection log page (D-118, D-131) over every account whose `events` or `hiscores` the
key reads and that isn't hidden from the guild (D-104). A user key sees what its creator's guild log
page shows, narrowed to the key; a service key the guild audience.

    GET /api/v1/collection-log?item=tumeken

    {"data":{"board":[{"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"logged":612,"gained_30d":3,"seen":7,
                       "latest":{"item":"Tanzanite fang","item_id":12922,"logged_at":"2026-10-21T18:00:03.000Z"}},…],
      "recent":[{"account":{"id":"oC8RsqiTuyak","name":"Alpha Main"},"item":"Tanzanite fang","item_id":12922,
                 "kill_count":212,"value_gp":10221949,"logged_at":"2026-10-21T18:00:03.000Z","source":"Zulrah"},…],
      "items":[{"item":"Tumeken's shadow (uncharged)","item_id":27277,
                "holders":[{"account":{"id":"jHSfP5UICcQt","name":"Bravo Alt"},"logged_at":"2026-10-12T20:41:09.000Z","kill_count":57}]}]},
     "meta":{"generated_at":"…","searchable":23,"truncated":false}}

- `board`: most logged first (the hiscores' count, then the slots seen); `logged` and `gained_30d` need
  `hiscores`, `seen` and `latest` need `events` (`null` otherwise). An account with neither a hiscores
  count nor a slot seen is left out. `limit` (1–500, default 100) cuts it, and `meta.truncated` says
  so.
- `recent`: the 12 newest slots across these accounts.
- `item` ("who has X", 2–64 characters, case-insensitive, part of the name): `items` lists every item
  whose name contains it that someone logged, the most holders first, at most 30; holders first
  logged first. Without `item`, `items` is `null`. Only slots the hub saw count: someone who got the
  item before pairing isn't a holder.
- `meta.searchable`: how many accounts the slots and the lookup were read from (those whose `events`
  the key reads), so an answer can say "none of the 23 accounts that share their log".
- `accounts`: only these ids (at most 10 with a user key, 50 with a service key, D-92), each one the
  board could list, else 404.

### GET /members/{discord_id}

**Service keys only** (D-100). Whether one Discord account is a member of the hub, and an admin. It is
for a guild service that signs people in with Discord itself, such as the live map, and lets the hub
decide who may come in. One Discord user id in, one verdict out: there is no list and no lookup by
name, and the key needs no category for it.

    GET /api/v1/members/100000000000000042

    {"data":{"discord_id":"100000000000000042","member":true,"is_admin":false,"name":"Owner"},"meta":{"generated_at":"…"}}

    GET /api/v1/members/100000000000000099

    {"data":{"discord_id":"100000000000000099","member":false,"is_admin":false,"name":null},"meta":{"generated_at":"…"}}

A service key always gets a `200` for a well-formed id:

- `member` is `true` when a hub user with that Discord id exists and is active. `name` is their display
  name on the hub and `is_admin` their admin flag.
- Otherwise the answer is `member: false`, `is_admin: false`, `name: null`. An id the hub has never seen
  and a user who left the guild or was removed look exactly alike.
- `is_admin` is for the service's own admin pages. It changes nothing about what the key reads: a
  service key reads what the guild audience sees, whoever is signed in to the service (D-89).
- The verdict is the hub's state at the time of the request: someone who is offboarded answers
  `member: false` on the next one.

Other answers:

- An id that isn't 15 to 22 digits is a `400 invalid_request`, never a 404.
- A **user key** gets `404 not_found` with the body of an unknown path, whoever created it: the endpoint
  doesn't exist for personal keys.
- So for a service key a 404 means one thing: the hub is older than this endpoint.

The two error bodies:

    {"error":{"code":"invalid_request","message":"discord_id must be a Discord user id (15 to 22 digits)"}}
    {"error":{"code":"not_found","message":"There is no such endpoint in API v1."}}

### POST /mcp

The hub as an MCP server for AI assistants (D-128): JSON-RPC over Streamable HTTP, stateless, with
the same key, limits and CORS as every endpoint here. Its tools read only what the endpoints above
serve. Clients, tools and examples: [MCP.md](MCP.md). It also takes the hub's own OAuth access tokens
(`ohat_…`) of assistants that connected by signing in (D-137), each acting as the key the member's
consent made; no other endpoint takes them. Its 401 names where that sign-in starts
(`WWW-Authenticate: Bearer resource_metadata="…"`).

### GET /openapi.json

The OpenAPI 3.1 description of all of the above, generated from the same schemas the routes validate
with (D-75). Public; no key needed.

### GET /regions.json

The place names behind `region` (D-138): `{"source":"…","regions":{"12850":"Lumbridge",…}}`, the
game's map region id (64 × 64 tiles, `((x >> 6) << 8) | (y >> 6)`) to its name, from RuneLite
(BSD-2-Clause). The places that follow from the coordinates (the Wilderness and its level, the Ferox
Enclave, instances, "Near …") are worked out on top of it and aren't listed. Public, no key and no
rate limit; cache it for a day, it only changes with a hub release.

## The events cursor

1. Start with `GET /events?cursor=now`. You get no events, just `meta.next_cursor`: "everything from now
   on". Leave out `cursor` instead to get the newest `limit` events first.
2. Then always pass the previous `meta.next_cursor`. You get the events stored after it, oldest first,
   and a new cursor. Store the cursor after processing the page.
3. Fewer than `limit` events means "caught up for now". Poll again later with the same cursor; it stays
   unchanged while nothing new has arrived.

Other rules:

- The cursor always moves forward, also past events your filters leave out. Cursors are opaque strings;
  don't parse them.
- The feed only serves events stored at least 10 s ago, so it can never skip an event whose write is
  still being committed (D-73). Expect an event 10–15 s after the hub received it. For events within
  a second, keep [`/events/stream`](#get-eventsstreamtypesaccountsmin_value) open as well.
- `occurred_at` is when it happened in game, as the plugin stamped it, clamped to the 15 minutes up to
  `received_at` (D-17). `received_at` is when the hub got it.

## Events in a time range

`GET /events?from=&to=` answers "what happened between A and B" (D-98), for example the events along
a player's location trail. Giving `from`, `to` or both selects this mode. The rest of the request is as
on the feed: `accounts`, `types`, `min_value`, `limit`, the event shape, the 404 for an unreadable
account and the removal of `data.location`.

1. Ask for the range, e.g. `GET /events?accounts=oC8RsqiTuyak&from=2026-09-01T00:00:00Z&to=2026-10-01T00:00:00Z`.
   You get the **newest** `limit` events with `occurred_at` from `from` to `to`, both included, newest
   first. Events of the same instant come in the reverse of the order the hub stored them.
2. `meta.next_cursor` is the cursor of the next, older page, or `null` when this page is the last one.
   Pass it as `cursor` with the same `from`, `to` and filters. Stop whenever you have enough.

Other rules:

- Defaults: `to` = now, `from` = `to` − 30 days. There is no maximum range. A `from` after `to` is a 400.
- Without `accounts`, the range covers every account whose `events` the key reads, as one merged stream.
- Paging visits every event once, without gaps or repeats, whatever arrives in the meantime: new events
  are newer than the cursor.
- There is no settle margin in this mode, so an event can show up here a few seconds before the feed
  serves it. An event that arrives late (the plugin resends for up to about 10 minutes) with an
  `occurred_at` in a stretch already paged is not revisited by that walk; read the newest part of the
  range again to pick it up.
- The two modes have different cursors. `cursor=now` or a feed cursor together with `from`/`to`, and a
  range cursor without them, are a 400.
- A hub from before this feature ignores `from` and `to` (unknown parameters are ignored) and answers
  with the feed's newest `limit` events and a `next_cursor` that is never `null`. `/openapi.json`
  lists `from` among `/events`' parameters only where the range read exists.

    GET /api/v1/events?accounts=oC8RsqiTuyak&from=2026-09-29T00:00:00Z&to=2026-09-30T00:00:00Z&limit=2

    {"data":[{"id":"01a0ed84-1827-7008-ad3e-ffb85a03171a","type":"loot","occurred_at":"2026-09-29T14:13:40.046Z",…},
             {"id":"01a0ed71-…","type":"level_up","occurred_at":"2026-09-29T13:58:02.511Z",…}],
     "meta":{"generated_at":"…","count":2,"next_cursor":"cjE6MTc5MDY5MDI4MjUxMToxNw"}}

## Known consumers

- **Home Assistant** ("hub mode" in [ha-osrs-data](https://github.com/RedFirebreak/ha-osrs-data),
  its `hub.py`):
  - polls `/snapshot` every 10 s by default (5–300, the user's choice) with `If-None-Match`, without
    `since`, and turns each account back into the plugin's payload shape for the same sensors as a
    paired client (online, world and its types, HP, prayer, skills, location, gear, inventory, bank
    value, active prayers, slayer, status);
  - keeps `/events/stream` open for events within a second, and follows `/events?cursor=` as well
    (starting at `cursor=now`, keeping the cursor across restarts) for what the stream missed; it fires
    each event's `data`, the plugin's own event, as an HA event, and the plugin's `eventId` dedupes an
    event that came both ways or that a directly paired client also sent;
  - reads `/me` to show the key's name and categories, and refuses a key without `activity`;
  - with a service key, matches a hub account to a directly paired one on `account_hash`, else on the
    name.
  - Suggested key: `activity` (required), `stats`, `events` (+ `location_live`, `equipment`,
    `inventory`). About 13 requests a minute at the default interval.
  - This replaces pairing every RuneLite client with Home Assistant, and needs nothing to reach Home
    Assistant from outside.
- **Discord bot:**
  - `/events?cursor=` for the drop feed (e.g. `types=loot,collection_log,pk_loot&min_value=1000000`);
  - `/leaderboards/gains?period=day|week|month`, `/leaderboards/kills?period=week` (with `hiscores`);
  - `/accounts?online=true` for "who's online";
  - `/collection-log?item=` for "who has a Tumeken's shadow" (with `events`);
  - `/events?item=&from=` or `/events?npc=` for "when did X last get a drop from Zulrah".
  - Suggested key: `events`, `stats`, `activity` (+ `hiscores` for kill counts and the log's count).
- **AI assistants** (Claude, Claude Code, Cursor) through `POST /mcp` ([MCP.md](MCP.md)): a member's
  own key with the "For an AI assistant" preset (`stats`, `events`, `activity`, `location_history`,
  `equipment`, `inventory`, `hiscores`; D-140), or a service key for a guild bot. Claude.ai connects by signing in instead and gets a
  key of the same kind, marked "Connected assistant" on the API keys page (D-137).
- **Live map** ([ha-osrs-map](https://github.com/RedFirebreak/ha-osrs-map), polling the hub
  server-side with a **service key**, D-88):
  - poll `/snapshot?since=` (1/s at most; every 2–10 s is plenty) with a key holding `location_live` and
    `activity`, and a full refresh without `since` now and then to drop accounts that left. Browsers
    could call it directly too (CORS).
  - Only accounts that share `location_live` with the guild (the default since D-82; accounts the hub
    knew before that default keep `private` until their owner changes it), and whose players send
    their location, have a `location`. Grey out `stale: true` positions.
  - `owner.discord_id` and `account_hash` link a hub account to the player who paired with the map
    directly (D-90, D-91); `/xp?accounts=` and `/locations?accounts=` take 50 accounts per call
    (D-92).
  - `/locations?accounts=&from=` (with `location_history`) for the trails: every tile since plugin
    1.6 (D-102). Always send `from`, check `truncated`, and for a long window page backwards with
    `to` or thin on your side; a week of play is far more than one response carries. `via` on each
    point says whether to draw a line to it, a teleport, an entrance or nothing (D-103).
  - `game_state` on `/snapshot` (with `activity`) for its status panel, and `/leaderboards/loot`
    (with `events`) for its top-drops panel (D-94).
  - `/events?accounts=&from=&to=` (with `events`) for the events along a trail: the last 24 hours or
    7 days, or one play session of the player it is watching (D-98).
  - `/accounts/{id}/sessions?from=` (with `activity`) for that player's play sessions of the last 7
    days, which its trail length menu offers next to 24 hours and 7 days. A session that is still
    going on has no `ended_at`; the map then asks for the trail from its start with no `to`.
  - `/members/{discord_id}` to decide who may sign in to the map and who is an admin there (D-100): the
    map signs people in with Discord itself and asks the hub about their Discord user id. It keeps no
    accounts of its own. A 404 tells it the hub is too old to have the endpoint.
  - There is no push for keys yet (D-93): polling is the contract.
