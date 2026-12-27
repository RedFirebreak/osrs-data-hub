# Auth

Better Auth 1.7 (Discord provider, Drizzle adapter, hooks, sessions, endpoints) and the Discord HTTP API (OAuth, guild member lookups).

Better Auth paths are relative to the installed packages: `better-auth/dist`, `@better-auth/core/dist`,
`@better-auth/drizzle-adapter/dist` (all 1.7.6).

| ID | Symptom |
|---|---|
| [AUTH-1](#auth-1) | Every auth request (sign-in, callback, `get-session`) fails with 500 and `SchemaMismatchError` (`SCHEMA_MISMATCH`). |
| [AUTH-2](#auth-2) | Expiry checks in raw SQL (`expires_at > now()`) are off by the server's UTC offset, or sign-in throws because two `account` rows match one Discord id. |
| [AUTH-3](#auth-3) | Discord sign-in comes back with `?error=email_not_found`, or Discord's consent screen asks for the user's email although only `identify guilds.members.read` is configured. |
| [AUTH-4](#auth-4) | The `account` table holds users' Discord access and refresh tokens in plaintext, and `POST /api/auth/get-access-token` hands them to the browser. |
| [AUTH-5](#auth-5) | Fields returned from `mapProfileToUser` or `getUserInfo` (`discordId`, `roles`, …) end up null, or OAuth sign-up fails with `?error=MISSING_FIELD&error_description=<field>+is+required`. |
| [AUTH-6](#auth-6) | A user rejected at sign-in (not in the guild) still leaves `users` and `account` rows behind, with a fresh token written. |
| [AUTH-7](#auth-7) | After a sign-up that failed halfway, a `users` row exists without its `account` row. |
| [AUTH-8](#auth-8) | A session deleted from the database (sign-out everywhere, offboarding) keeps working in the browser for up to 5 minutes. |
| [AUTH-9](#auth-9) | Behind the reverse proxy, Better Auth rate-limits all users together: one busy client gets everyone 429s. |
| [AUTH-10](#auth-10) | A signed-in user renames themselves with `POST /api/auth/update-user`, overriding the name that comes from Discord. |
| [AUTH-11](#auth-11) | A cross-origin `POST /api/auth/sign-out` (or any cookie-carrying POST to Better Auth) succeeds in vitest with a foreign or missing `Origin`, although production answers 403. |
| [AUTH-12](#auth-12) | Signed-in users who use the hub every day are still signed out about 7 days after signing in; the `session` row's `expires_at` keeps moving forward, the browser's cookie doesn't. |
| [AUTH-13](#auth-13) | While the database is down, every signed-in route answers 500 instead of 503, and the log shows `[Better Auth]: INTERNAL_SERVER_ERROR DrizzleQueryError: Failed query: select … from "session" … params: <session token>`. |
| [AUTH-14](#auth-14) | A member allows an MCP client on the consent page and the hub answers 401 `{"error":"invalid_request","error_description":"request not found"}`, or the provider's authorize answers 200 with `{"redirect":true,"url":…}` instead of redirecting. |
| [AUTH-15](#auth-15) | Every Better Auth route (`/api/auth/ok`, sign-in, `get-session`) answers 500 with an empty body and nothing in the log, while the rest of the hub works. |
| [AUTH-16](#auth-16) | Google Safe Browsing (Chrome's red "Dangerous site" page) lists the hub's `/api/auth/` addresses, the Discord callback among them, while `/` and `/login` stay fine; or a link to `/api/auth/oauth2/authorize?client_id=…` lands on another site without showing a hub page. |
| [AUTH-17](#auth-17) | Discord's "Authorize" screen flashes past and the browser is back on the site before the user pressed anything; it looks as if the button was pressed for them. |
| [AUTH-18](#auth-18) | Google Safe Browsing lists the hub as "Deceptive pages" again weeks after a review passed, with no sample URLs; Chrome's red page appears on the Discord callback (`/api/auth/callback/discord`), while `/` and `/login` load clean. |
| [DISCORD-1](#discord-1) | Re-verification marks every member, or a large share of them, as having left the guild in a single run. |

### AUTH-1
**Every auth request (sign-in, callback, `get-session`) fails with 500 and `SchemaMismatchError` (`SCHEMA_MISMATCH`).**
Better Auth 1.7 checks the Drizzle schema object passed to the adapter against its config at runtime
(`advanced.database.validateSchema`, default true; api/index.mjs:169-170). An `additionalFields` entry
added, or a column renamed, without regenerating the schema breaks login for everyone. The check covers
names and required columns, not types ([AUTH-2](#auth-2)). Fix: change the auth config and
packages/db/src/schema/auth.ts together: regenerate with `npx auth generate` (the 1.7 CLI is the `auth`
package; `@better-auth/cli@latest` is the deprecated 1.4.21), re-apply the hand edits, then
`drizzle-kit generate`. Don't copy schemas from 1.7.0 to 1.7.2, which briefly required an
`account.issuer` column.

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probe P11 on postgres:17-alpine, 2026-09-28); `SOURCE` (better-auth api/index.mjs:169-170, drizzle-adapter index.mjs:575)*

### AUTH-2
**Expiry checks in raw SQL (`expires_at > now()`) are off by the server's UTC offset, or sign-in throws because two `account` rows match one Discord id.**
The generated schema uses `timestamp` without time zone. Drizzle writes `toISOString()` (UTC wall time)
and reads it back as UTC (pg-core/columns/timestamp.js:30-36), so Drizzle alone round-trips, but raw SQL
compares that wall time with `now()` in the session's TimeZone: under `Europe/Amsterdam` a value one hour
ahead already counted as expired. The generated schema also has no unique index on
`(provider_id, account_id)`, and Better Auth throws when two rows match (internal-adapter.mjs:555). Fix:
`{ withTimezone: true }` on every timestamp and `uniqueIndex('account_provider_account_uidx')`
(packages/db/src/schema/auth.ts); the runtime schema check doesn't look at types.

*Source: `OBSERVED` (research sandbox, postgres:17-alpine with TimeZone `Europe/Amsterdam`, 2026-09-28); `SOURCE` (drizzle-orm 0.45.3 pg-core/columns/timestamp.js:30-36, better-auth db/internal-adapter.mjs:555)*

### AUTH-3
**Discord sign-in comes back with `?error=email_not_found`, or Discord's consent screen asks for the user's email although only `identify guilds.members.read` is configured.**
The Discord provider always requests `["identify","email"]` and appends the configured `scope`
(social-providers/discord.mjs:13-15) unless `disableDefaultScope: true`. Without an email the callback
redirects with `email_not_found` before any database write (api/routes/callback.mjs:166-169), and
`users.email` is NOT NULL UNIQUE. Fix: `disableDefaultScope: true` with
`scope: ["identify", "guilds.members.read"]`, and the provider's `getUserInfo` returns the placeholder
`<discordId>@discord.invalid` (`.invalid` is a reserved TLD); packages/db/src/schema/auth.ts records it.

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probes P8a and P8c, 2026-09-28); `SOURCE` (@better-auth/core social-providers/discord.mjs:13-15, better-auth api/routes/callback.mjs:166-169)*

### AUTH-4
**The `account` table holds users' Discord access and refresh tokens in plaintext, and `POST /api/auth/get-access-token` hands them to the browser.**
`account.encryptOAuthTokens` defaults to false (types/init-options.d.mts:1165), the tokens are rewritten
on every sign-in, and the account endpoints (`/get-access-token`, `/refresh-token`, `/account-info`)
return or refresh them for the signed-in user. The hub needs the user token only during the sign-in gate;
the worker uses the bot token. Fix: `databaseHooks.account.create.before` and `update.before` null every
token field, and those endpoints are in `disabledPaths` (a plain 404); the token columns stay null
(packages/db/src/schema/auth.ts).

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probes P16 and P17, 2026-09-28); `SOURCE` (@better-auth/core types/init-options.d.mts:1165)*

### AUTH-5
**Fields returned from `mapProfileToUser` or `getUserInfo` (`discordId`, `roles`, …) end up null, or OAuth sign-up fails with `?error=MISSING_FIELD&error_description=<field>+is+required`.**
Values for `additionalFields` declared `input: false` are filtered out of the provider mapping
(db/schema.mjs:116-127) and silently dropped; a field that is `required: true, input: false` without a
`defaultValue` then fails validation (db/schema.mjs:103-106). Values set in `databaseHooks` aren't
filtered. Fix: write `input: false` fields from `databaseHooks.user.create.before` (and refresh them in
`session.create.before`); give required ones a `defaultValue`, and keep `discordId` `required: false`.

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probes P8b and P9, 2026-09-28); `SOURCE` (better-auth db/schema.mjs:103-127)*

### AUTH-6
**A user rejected at sign-in (not in the guild) still leaves `users` and `account` rows behind, with a fresh token written.**
`databaseHooks.session.create.before` runs after the user and account were created (new user) or the
tokens updated (returning user): throwing there gives the right `?error=<code>` redirect but keeps those
rows. `user.validateUserInfo` (new in 1.7) runs before any write for new users and before the token update
for returning ones; returning `{ error, errorDescription }` redirects to
`errorCallbackURL?error=<code>&error_description=…`. A rejected sign-in also doesn't revoke the user's
existing sessions. Fix: fetch the guild member in the provider's `getUserInfo` (the only place with the
fresh token) and decide in `user.validateUserInfo`; offboarding deletes sessions itself.

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probes P1 to P7 and the flow tests, 2026-09-28); `SOURCE` (better-auth oauth2/link-account.mjs:190-306)*

### AUTH-7
**After a sign-up that failed halfway, a `users` row exists without its `account` row.**
The Drizzle adapter's `transaction` option defaults to false (drizzle-adapter index.d.mts:37-43,
index.mjs:559), so the user insert, the account insert and their hooks don't share a transaction. Fix:
`drizzleAdapter(db, { provider: 'pg', schema, transaction: true })`; a failure then leaves nothing.

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probe P10, 2026-09-28); `SOURCE` (@better-auth/drizzle-adapter index.mjs:559)*

### AUTH-8
**A session deleted from the database (sign-out everywhere, offboarding) keeps working in the browser for up to 5 minutes.**
With `session.cookieCache` enabled, `getSession` trusts the signed cookie until its `maxAge` (default
300 s) without reading the session row. With it off (the default) every `getSession` reads the row, so a
`DELETE FROM session WHERE user_id = $1` from the worker revokes instantly. Fix: keep `cookieCache` off
and don't configure `secondaryStorage`.

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probe P15, 2026-09-28)*

### AUTH-9
**Behind the reverse proxy, Better Auth rate-limits all users together: one busy client gets everyone 429s.**
The client IP is taken from `x-forwarded-for`; with more than one hop and
`advanced.ipAddress.trustedProxies` unset it resolves to null (utils/ip.mjs:174-219), and the rate limiter
(on in production, 100 requests per 10 s, in memory) puts every client in one bucket per path
(api/rate-limiter/index.mjs:239-243). Fix: set `advanced.ipAddress.trustedProxies` to the proxy's address
or CIDR, consistent with the hops the hub's own limiters trust (`TRUST_PROXY_HOPS`, docs/OPERATIONS.md §3).

*Source: `SOURCE` (@better-auth/core utils/ip.mjs:174-219, better-auth api/rate-limiter/index.mjs:239-243)*

### AUTH-10
**A signed-in user renames themselves with `POST /api/auth/update-user`, overriding the name that comes from Discord.**
`input: false` protects the additional fields (`{ isAdmin: true }` gets `400 FIELD_NOT_ALLOWED`; a falsy
value is silently skipped), but the core `name` field stays writable by the user (200). Fix:
`/update-user`, with `/change-email`, `/link-social` and `/unlink-account`, is in `disabledPaths`; names
and avatars come only from Discord, through the hooks.

*Source: `OBSERVED` (research sandbox, better-auth 1.7.6 probe P19, 2026-09-28)*

### AUTH-11
**A cross-origin `POST /api/auth/sign-out` (or any cookie-carrying POST to Better Auth) succeeds in vitest with a foreign or missing `Origin`, although production answers 403.**
Better Auth defaults `advanced.disableOriginCheck` to `isTest()` (`NODE_ENV === 'test'` or `TEST` set,
read once at import), and with it skips both the callbackURL validation and the Origin/CSRF check
(context/create-context.mjs:211, api/middlewares/origin-check.mjs). vitest sets `NODE_ENV=test`, so a
test of the auth routes proves nothing about CSRF, and a request builder that forgets `Origin` still
passes. Fix: in tests, switch it back on after creating the instance:
`(await auth.$context).skipOriginCheck = false` (apps/web `withTestDb` does), or set
`advanced.disableOriginCheck: false` in the config. Direct `auth.api.*` calls without a request are never
origin-checked either way.

*Source: `OBSERVED` (apps/web vitest, better-auth 1.7.6, 2026-09-29: sign-out with `Origin: https://evil.example.com` → 200 until re-enabled, then 403); `SOURCE` (better-auth context/create-context.mjs:211, @better-auth/core env/env-impl.mjs:36)*

### AUTH-12
**Signed-in users who use the hub every day are still signed out about 7 days after signing in; the `session` row's `expires_at` keeps moving forward, the browser's cookie doesn't.**
`auth.api.getSession` renews a session older than `session.updateAge` on read: it moves `expires_at` in
the database, then sets a fresh cookie (api/routes/session.mjs:183-215). Called from a Server Component,
the `nextCookies()` plugin tries `cookies().set()`, which Next only allows in Route Handlers and Server
Actions, and swallows the error (integrations/next-js.mjs:94); it skips the renewal only for client
navigations that carry `RSC: 1` (next-js.mjs:67-69), not for a full page load. So a page render renews
the row but not the cookie, and every route that asks later finds nothing to renew: the cookie keeps the
Max-Age of sign-in. Fix: page-side reads pass `query: { disableRefresh: true }`; let route handlers renew
(Next merges `cookies().set()` into a Route Handler's own Response), e.g. one every page calls anyway.
apps/web: lib/session.ts.

*Source: `OBSERVED` (apps/web standalone `next start`, Next 16.3.6, better-auth 1.7.6, 2026-09-29: a full page load moved `expires_at` by two days with no `Set-Cookie`, and the next route handler then had nothing to renew; with page reads on `disableRefresh`, `GET /api/live/events` renewed the row and answered `Set-Cookie`); `SOURCE` (better-auth api/routes/session.mjs:183-215, integrations/next-js.mjs:67-94; next app-route/module.js appendMutableCookies)*

### AUTH-13
**While the database is down, every signed-in route answers 500 instead of 503, and the log shows `[Better Auth]: INTERNAL_SERVER_ERROR DrizzleQueryError: Failed query: select … from "session" … params: <session token>`.**
`getSession` catches every failure of its store, logs the raw error with its own logger
(`logger.error("INTERNAL_SERVER_ERROR", error)`) and throws a bare `APIError` 500 `FAILED_TO_GET_SESSION`
without a `cause` (api/routes/session.mjs:231-232). The logged `DrizzleQueryError` carries every bound
parameter, here the session token ([DB-3](database.md#db-3)); and `pgErrorCode`/`isTransientDbError` see
nothing on the thrown error, so an outage looks like a bug. Fix: map a Better Auth `APIError` with a 5xx
`statusCode` (`isAPIError` from `better-auth/api`) to 503 + `Retry-After` in the route's error mapper
(apps/web lib/http.ts does), and give `betterAuth()` a `logger.log` that logs errors by name,
`pgErrorCode` and `safeDbErrorMessage` only, never the error object (apps/web lib/auth.ts
`betterAuthLogger`; lib/session.test.ts checks that the token reaches no log call).

*Source: `OBSERVED` (apps/web vitest, database unreachable, better-auth 1.7.6 + drizzle-orm 0.45.3, 2026-09-29: the token appeared twice on stderr, `handleApi` answered 500); `SOURCE` (better-auth api/routes/session.mjs:231-232)*

### AUTH-14
**A member allows an MCP client on the consent page and the hub answers 401 `{"error":"invalid_request","error_description":"request not found"}`, or the provider's authorize answers 200 with `{"redirect":true,"url":…}` instead of redirecting.**
The OAuth provider plugin's consent endpoint carries on with the authorization itself, and that step
throws `UNAUTHORIZED` "request not found" when its context has no `request`
(oauth-provider authorize-*.mjs, `authorizeEndpoint`): an `auth.api.oauth2Consent({ body, headers })`
call from a route handler has none. The provider also answers JSON instead of a redirect whenever
`Sec-Fetch-Mode` is `cors` (`isBrowserFetchRequest`), which Node's own `fetch` always sends, so a test
script built on `fetch` never sees the 302. Fix: answer consent through `auth.handler(new Request(…))`
with the browser's cookie and Origin copied (apps/web `app/api/app/oauth/consent/route.ts`; never a copy
of the incoming request, NEXT-13), and drive navigations in scripts with `node:http`.

*Source: `OBSERVED` (dev stack, better-auth 1.7.15 + @better-auth/oauth-provider 1.7.15, 2026-11-02); `SOURCE` (oauth-provider authorize-*.mjs `authorizeEndpoint`, `handleRedirect`; @better-auth/core utils/fetch-metadata.mjs)*

### AUTH-15
**Every Better Auth route (`/api/auth/ok`, sign-in, `get-session`) answers 500 with an empty body and nothing in the log, while the rest of the hub works.**
`betterAuth()` throws on an invalid configuration (for example the OAuth provider's
`storeClientSecret: 'hashed'` together with `disableJwtPlugin: true`: "unable to store hashed secrets
because id tokens will be signed with secret"), and the hub builds it lazily in `getAuth()` on the first
auth request. The error escapes the route handler before any of our logging, so each request retries the
construction and fails the same way, silently; pages that don't touch auth keep working. Fix: build the
auth instance once in a test or a script when changing its options (apps/web `lib/auth.ts`), and leave
`storeClientSecret` at its default (encrypted) with `disableJwtPlugin`.

*Source: `OBSERVED` (dev stack, @better-auth/oauth-provider 1.7.15, 2026-11-02)*

### AUTH-16
**Google Safe Browsing (Chrome's red "Dangerous site" page) lists the hub's `/api/auth/` addresses, the Discord callback among them, while `/` and `/login` stay fine; or a link to `/api/auth/oauth2/authorize?client_id=…` lands on another site without showing a hub page.**
The OAuth provider plugin is an open redirect once registration is open
(`allowUnauthenticatedClientRegistration`, which MCP clients need): anyone registers a client with any
`redirect_uris`, and `authorizeEndpoint` delivers most errors to that redirect_uri at once, before a
page of the hub is shown and before any sign-in: `prompt=none` without a session (`login_required`), a
missing PKCE challenge (`invalid_request`), an unknown scope, a bad `resource`. Spec-conform (RFC 6749
§4.1.2.1 only forbids it for an unregistered redirect_uri), but with self-registration "registered"
means nothing, and phishing mails use exactly such links on a trusted host. Safe Browsing lists by host
and path prefix, so the whole of `/api/auth/` goes red, including the Discord callback every member
passes. `validateRedirectUri` doesn't help: it can only refuse hosts, and MCP clients' hosts aren't
known in advance. Fix: wrap the handler and turn every answer that sends the browser to another origin
with `error` in its query (a 3xx `Location`, or the `{redirect:true,url}` JSON a fetch gets, AUTH-14) into
`/login?error=<code>` (apps/web `lib/auth-redirects.ts`, used by `app/api/auth/[...all]/route.ts`). A
code still goes to the client after consent, and Deny on the consent page still answers
`access_denied` (that route calls the handler itself). Then ask Google for a review in Search Console.
This was not the whole cause of the hub's listing: it came back after the fix, see AUTH-18.

*Source: `SOURCE` (oauth-provider 1.7.17 authorize-*.mjs `authorizeEndpoint`, `redirectWithPromptNoneError`); `OBSERVED` (in tests, `mcp-oauth.test.ts`, and the transparency report listing scapekeeper.com as partly deceptive while the hub's own pages answer clean, 2026-11-12)*

### AUTH-17
**Discord's "Authorize" screen flashes past and the browser is back on the site before the user pressed anything; it looks as if the button was pressed for them.**
Better Auth's Discord provider sends `prompt=none` unless told otherwise (@better-auth/core
`social-providers/discord`: `prompt: options.prompt || "none"`), and Discord then skips its screen for
anyone who authorized the app before. Harmless in itself, but a silent hand-over of a Discord login is
also what consent-phishing pages do, and members can't see who is asking for what. Fix: `prompt:
'consent'` in the provider's options (apps/web `lib/auth.ts`); Discord then shows its screen every
sign-in, one click.

*Source: `SOURCE` (@better-auth/core 1.7.17 discord provider); `OBSERVED` (newdutchies hub, `/api/auth/sign-in/social` answering `prompt=none`, 2026-11-12)*

### AUTH-18
**Google Safe Browsing lists the hub as "Deceptive pages" again weeks after a review passed, with no sample URLs; Chrome's red page appears on the Discord callback (`/api/auth/callback/discord`), while `/` and `/login` load clean.**
Not settled: Google names nothing, and every review passes, so a person at Google finds nothing
wrong and an automated classifier lists it again (scapekeeper.com: flagged before 8 Oct 2026, 16 Nov
and 27 Dec, the last after AUTH-16 and AUTH-17 were fixed and deployed, and the first before the
OAuth provider existed). What is known: a listing on a path prefix under `/api/` fits (Chrome checks
`/`, `/api/`, `/api/auth/` … of every address in a redirect chain, and only the callback is red); the
"Dangerous" chip later on other pages is Chrome remembering the click-through for that tab. What
Google's scanner gets from a callback link it checks (sent from browsers with Enhanced Safe Browsing)
is our sign-in page with a red "Sign-in failed" alert, since the link has no sign-in state: a lone
"Sign in with Discord" card on a domain named after the game, that even named RuneScape and Jagex
logins to reassure. That is a Discord-account phishing page's shape, the most common scam in the
game's community. Changed in response, as a best guess: `/login` is a front page that says what the
hub is beside the sign-in, names no game company, and answers an expired callback link
(`state_not_found`, `state_mismatch`, `invalid_code`, …) with a quiet note, not a failed sign-in
(apps/web `app/(auth)/login/`). If it is listed again after that, record it here: renaming the
callback path to dodge the listing would be evading it, not a fix.

*Source: `OBSERVED` (Search Console messages and Chrome on newdutchies.scapekeeper.com, 2026-10-08, 2026-11-16, 2026-12-27; prompt=consent and the closed redirects confirmed live 2026-12-27)*

### DISCORD-1
**Re-verification marks every member, or a large share of them, as having left the guild in a single run.**
`GET /guilds/{guild}/members/{user}` with the bot token answers 404 both for a user who isn't a member
(`code 10007`, Unknown Member) and, since January 2023, for a bot that isn't in the guild or a wrong
`DISCORD_GUILD_ID` (`code 10004`, Unknown Guild, where it used to be `403 50001`). Treating any 404 as
"left" offboards everyone once the bot is kicked or the id is wrong. Fix: offboard only on a 404 with
`code === 10007`; any other 404 code, 401, 403 or 5xx fails open and alerts; stop the run when more than
about 20% of users come back as non-members. Not yet observed live (no bot token was available): the
codes are from the docs, the 10004 behaviour from discord-api-docs issue #5840 (closed "not planned"),
and 10007 for a departed user from community reports.

*Source: `DOCS` (discord-api-docs@ce076f0 developers/topics/opcodes-and-status-codes.mdx:144,147; discord-api-docs issue #5840)*
