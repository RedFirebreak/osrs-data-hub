/**
 * What the login page says for `/login?error=<code>`. The codes come from the sign-in gate in
 * lib/auth.ts (user.validateUserInfo and the session hook, AUTH-6), from Better Auth itself, and from
 * Discord (a user cancelling on the consent screen). Only the mapped text and a sanitized code are
 * ever shown: `error_description` is attacker-controllable and is never rendered.
 */

export interface LoginErrorMessage {
  title: string;
  message: string;
  /**
   * Nothing went wrong that the visitor did: a callback link opened without the sign-in that
   * started it (used twice, expired, copied, or fetched by a crawler or a link scanner). Shown as a
   * quiet note, never as a red "Sign-in failed" alert over a sign-in button: that is the whole of what
   * Google's scanner sees when it checks a callback link, and "your sign-in failed, sign in again"
   * is a phishing page's shape (AUTH-18).
   */
  expired?: boolean;
}

/** Better Auth's codes for a callback without the state of a sign-in begun in this browser. */
const EXPIRED_LINK_CODES = new Set([
  'state_not_found',
  'state_mismatch',
  'please_restart_the_process',
  'invalid_code',
  'no_code',
  'invalid_callback_request',
]);

/** The error code, lower-cased; null when absent or not a plain identifier. */
export function normalizeErrorCode(raw: unknown): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase();
  return /^[a-z0-9_.:-]{1,64}$/.test(code) ? code : null;
}

/**
 * The title and text for a sign-in error, or null when there is no (valid) code. `guildName` is
 * DISCORD_GUILD_NAME ("the guild" when unset). With `invites` (members may invite friends, D-117),
 * someone outside the guild is told a member can invite them.
 */
export function loginErrorMessage(
  raw: unknown,
  guildName: string,
  opts: { invites?: boolean } = {},
): LoginErrorMessage | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const code = normalizeErrorCode(raw);
  if (code && EXPIRED_LINK_CODES.has(code)) {
    return {
      title: 'This sign-in link has expired',
      message: 'It was used already or is too old. Nothing happened with your account.',
      expired: true,
    };
  }
  switch (code) {
    case 'not_guild_member':
      return {
        title: 'Not a member',
        message: opts.invites
          ? `You're not a member of ${guildName}. Join the Discord server, or ask a member to invite you by your Discord username, then try again.`
          : `You're not a member of ${guildName}. Join the Discord server, then try again.`,
      };
    case 'missing_role':
      return {
        title: 'No access role',
        message: `You're in ${guildName} but don't have a role that gives access. Ask an admin.`,
      };
    case 'discord_unavailable':
      return {
        title: "Couldn't reach Discord",
        message: "We couldn't reach Discord to check your membership. Try again in a minute.",
      };
    case 'access_revoked':
      return { title: 'Access removed', message: 'An admin removed your access.' };
    case 'access_denied':
      return {
        title: 'Sign-in cancelled',
        message: 'Discord sign-in was cancelled. Press the button to try again.',
      };
    default:
      return {
        title: 'Sign-in failed',
        message: `Sign-in failed (${code ?? 'unknown_error'}). Try again, and ask an admin if it keeps happening.`,
      };
  }
}
