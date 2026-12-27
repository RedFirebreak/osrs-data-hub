/**
 * The hub's front page for anyone signed out (handoff §12 "Login / not allowed"; `/` sends them here).
 * Not a lone sign-in card: a page that says what the hub is, whose it is and what members see in it,
 * with the sign-in beside it (AUTH-18: a bare "Sign in with Discord" card on a domain named after the
 * game is what Google's phishing classifier kept flagging). It names no game company or game login:
 * brand names next to a sign-in on someone else's domain are what phishing pages carry, and the
 * reassurance we added once ("never asks for a RuneScape or Jagex login") didn't keep the flag away.
 * A refused sign-in comes back as /login?error=<code> (lib/auth.ts, AUTH-6) and gets a clear
 * explanation (login-messages.ts); a callback link opened without its sign-in (used twice, expired,
 * a scanner) gets a quiet note instead. "Delete my data" (D-78) lands on /login?deleted=<date>, which
 * says when the data goes and that signing in cancels it (deleted-notice.ts; only a parsed date is
 * shown, never the parameter). Signed-in, active users go straight to Home; an inactive viewer counts
 * as signed out here, or requireUser and this page would redirect in a loop.
 */
import { getConfig } from '@hub/core';
import { getDb } from '@hub/db';
import { getInviteFriends } from '@hub/server';
import {
  CalendarClockIcon,
  ClockIcon,
  InfoIcon,
  MapIcon,
  PlugIcon,
  ShieldCheckIcon,
  TrophyIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { Metadata, Route } from 'next';
import { redirect } from 'next/navigation';
import { HubMark } from '@/components/shell/hub-mark';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getViewer } from '@/lib/session';
import { deletedNotice } from './deleted-notice';
import { loginErrorMessage, normalizeErrorCode } from './login-messages';
import { isOAuthSignIn, oauthContinueUrl } from './oauth-sign-in';
import { SignInButton } from './sign-in-button';

/** The project's documentation: the same for every deployment of the hub. */
const PROJECT_SITE_URL = 'https://scapekeeper.com';

export function generateMetadata(): Metadata {
  const config = getConfig();
  const guildName = config.discord.guildName;
  return {
    title: `${guildName} · ${config.hubName}`,
    description:
      `The guild hub of ${guildName}: levels, loot, boss kills and live events that members ` +
      'share from RuneLite with the HA Exporter plugin. Members of the Discord server sign in ' +
      'with Discord.',
  };
}

const FEATURES = [
  {
    icon: TrophyIcon,
    title: 'Progress and leaderboards',
    text: 'XP and levels over time, boss kill counts and the guild’s weekly leaderboards.',
  },
  {
    icon: ClockIcon,
    title: 'Live events',
    text: 'Level-ups, drops and collection log slots as they happen, in one feed for the guild.',
  },
  {
    icon: MapIcon,
    title: 'Who’s online',
    text: 'Which members are playing right now, and where, for those who share it.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Opt-in sharing',
    text: 'Nothing arrives until a member installs the plugin and pairs it. Each owner decides who sees what.',
  },
] as const;

export default async function LoginPage(props: PageProps<'/login'>) {
  const params = await props.searchParams;
  const connecting = isOAuthSignIn(params);
  const current = await getViewer();
  if (current && current.viewer.status === 'active') {
    // Signed in already on an assistant's sign-in (it asked for a fresh login): carry on with it.
    redirect(connecting ? (oauthContinueUrl(params) as Route) : '/');
  }

  const { error, deleted } = params;
  const config = getConfig();
  const guildName = config.discord.guildName;
  const problem = loginErrorMessage(error, guildName, { invites: await invitesOpen(error) });
  const deletion = deletedNotice(deleted);
  // Where the button sends the browser: Discord, or the stand-in of local development (D-101).
  const signInHost = config.discord.authorizeUrl
    ? new URL(config.discord.authorizeUrl).host
    : 'discord.com';

  return (
    // On a phone the sign-in comes right after the introduction, the features below it; side by
    // side from md up, the card beside both.
    <div className="grid w-full max-w-4xl gap-8 md:grid-cols-[1fr_22rem] md:gap-x-10 md:gap-y-6">
      <section aria-labelledby="hub-name" className="md:col-start-1 md:row-start-1 md:self-end">
        <div className="flex flex-col gap-3">
          <HubMark className="size-10 rounded-xl [&_svg]:size-5" />
          <h1 id="hub-name" className="text-3xl font-semibold tracking-tight text-balance">
            {config.hubName}
          </h1>
          <p className="text-lg text-balance text-muted-foreground">
            The guild hub of <span className="font-medium text-foreground">{guildName}</span>.
            Members share their progress from RuneLite, and the guild follows along here.
          </p>
        </div>
      </section>
      <Card className="w-full md:col-start-2 md:row-span-2 md:row-start-1 md:self-center">
        <CardHeader>
          <CardTitle className="text-lg">
            <h2>Members of {guildName}</h2>
          </CardTitle>
          <CardDescription className="text-balance">
            Sign in with the Discord account you use in the guild&apos;s Discord server.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {deletion && (
            <Alert role="status">
              <CalendarClockIcon aria-hidden />
              <AlertTitle>Deletion scheduled</AlertTitle>
              <AlertDescription>
                {deletion.when ? (
                  <p>
                    Your data will be deleted on{' '}
                    <time dateTime={deletion.when.dateTime}>{deletion.when.label}</time>. Sign in
                    again before then to cancel.
                  </p>
                ) : (
                  <p>
                    Your data is scheduled for deletion. Sign in again before it happens to cancel.
                  </p>
                )}
              </AlertDescription>
            </Alert>
          )}
          {connecting && !problem && (
            <Alert role="status">
              <PlugIcon aria-hidden />
              <AlertTitle>An assistant wants to connect</AlertTitle>
              <AlertDescription>
                <p>Sign in first. You&apos;ll see what it asks for before anything is connected.</p>
              </AlertDescription>
            </Alert>
          )}
          {problem?.expired && (
            <Alert role="status">
              <InfoIcon aria-hidden />
              <AlertTitle>{problem.title}</AlertTitle>
              <AlertDescription>{problem.message}</AlertDescription>
            </Alert>
          )}
          {problem && !problem.expired && (
            <Alert variant="destructive">
              <TriangleAlertIcon aria-hidden />
              <AlertTitle>{problem.title}</AlertTitle>
              <AlertDescription>{problem.message}</AlertDescription>
            </Alert>
          )}
          <SignInButton />
          <p className="text-xs text-balance text-muted-foreground">
            You sign in at {signInHost}. The hub gets your Discord name, avatar and server roles,
            never your email or messages. If you&apos;re not in that server, you can&apos;t sign in
            here.
          </p>
        </CardContent>
      </Card>
      <section
        aria-label="What the hub shows"
        className="flex flex-col gap-6 md:col-start-1 md:row-start-2"
      >
        <ul className="grid gap-4 sm:grid-cols-2">
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <li key={title} className="flex gap-3">
              <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
              <div>
                <p className="font-medium">{title}</p>
                <p className="text-sm text-muted-foreground">{text}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">
          {config.hubName} is open source and self-hosted by the guild.{' '}
          <a
            href={PROJECT_SITE_URL}
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            How it works
          </a>
        </p>
      </section>
    </div>
  );
}

/**
 * Whether someone turned away for not being in the guild may hear about invites (D-117). Read only
 * for that error, and a database failure just leaves the hint out: the login page must still render.
 */
async function invitesOpen(error: unknown): Promise<boolean> {
  if (normalizeErrorCode(error) !== 'not_guild_member') return false;
  try {
    return (await getInviteFriends(getDb().db)).enabled;
  } catch {
    return false;
  }
}
