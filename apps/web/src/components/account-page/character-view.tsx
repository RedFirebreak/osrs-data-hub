/**
 * A character as it is now: the body of the character page (/accounts/[publicId]) and of Home, which
 * is the viewer's own most recently played character. Header (name, type, live presence, owner,
 * previous names, and a picker when the viewer has more characters), then the skills panel, the
 * week in one glance, the latest events, where the character is and how it stands, its playtime
 * (today, 30 days and all of it), what it wears and carries, the collection log (D-118), and the
 * hiscores. What changed over time (XP, sessions, wealth) lives on the progress pages, which the
 * skills, the week and the playtime link to. Settings live on the settings page (D-122): whoever may
 * change the account's sharing gets a "Sharing" button in the header that leads there.
 *
 * Each section follows the read model's three states (handoff §10, D-4): hidden when the viewer may
 * not see its category, a "Not shared" card when the plugin never sent it, or the data (`dataSection`
 * in components/common/section-card.tsx applies that rule). Sections backed by a history and the
 * sharing panel stream in behind skeletons. notFound() when the account isn't visible to the viewer
 * (rare here: the routes check before anything streams, NEXT-14).
 *
 * Live: presence follows the LiveProvider (AccountPresence), new events are prepended to the
 * timeline, and the server-rendered numbers refresh every minute (AutoRefresh).
 */
import {
  DAY_MS,
  formatGp,
  formatNumber,
  isRecapSeason,
  itemsValue,
  mapLinkHref,
  recapYear,
  relativeTime,
} from '@hub/core';
import type { Viewer } from '@hub/core';
import { getDb } from '@hub/db';
import {
  getAccountPage,
  getEquipmentHistory,
  getMapLink,
  getUserSettings,
  type AccountPage,
} from '@hub/server';
import { CalendarRangeIcon, SlidersHorizontalIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense, cache } from 'react';
import { AccountHeader } from '@/components/account-page/account-header';
import { EquipmentGrid, GearTrips } from '@/components/account-page/equipment-content';
import { HiscoresContent, hiscoresDescription } from '@/components/account-page/hiscores-content';
import { InventoryContent } from '@/components/account-page/inventory-content';
import { LocationContent } from '@/components/account-page/location-content';
import { SeeOnMapButton } from '@/components/account-page/see-on-map-button';
import { PLAYTIME_DAYS, PlaytimeCard } from '@/components/account-page/playtime-card';
import { WealthCard } from '@/components/account-page/wealth-card';
import { SlayerCard } from '@/components/account-page/slayer-card';
import { StatusEffects, StatusOrbs } from '@/components/account-page/status-content';
import { SkillsPanel } from '@/components/account-page/skills-panel';
import { VitalsContent } from '@/components/account-page/vitals-content';
import { WeekSummary } from '@/components/account-page/week-summary';
import { accountHref } from '@/components/accounts/account-link';
import { CollectionLogCard } from '@/components/collection-log/collection-log-card';
import { CharacterPicker } from '@/components/accounts/character-picker';
import { NotSharedBadge } from '@/components/accounts/not-shared-badge';
import { CardSkeleton } from '@/components/common/card-skeleton';
import { NotSharedCard, SectionCard, dataSection } from '@/components/common/section-card';
import { EventTimeline } from '@/components/events/event-timeline';
import { eventTypeOptions } from '@/components/events/event-types';
import { AutoRefresh } from '@/components/shell/auto-refresh';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { loadOwnAccounts } from '@/lib/own-accounts';
import { recapHref, sharingHref } from '@/lib/routes';
import { requireUser } from '@/lib/session';
import { cn } from '@/lib/utils';

/** Days of gear changes listed. */
const HISTORY_DAYS = 90;
/** Events in "Latest" before "Load more", and per "Load more". */
export const LATEST_EVENTS = 10;

/** The view's data (inside the caller's Suspense boundary). */
const loadAccount = cache(async (publicId: string) => {
  const { user, viewer } = await requireUser();
  const { db } = getDb();
  const { timezone } = await getUserSettings(db, user.id);
  const renderedAt = new Date();
  const [page, mapLink] = await Promise.all([
    getAccountPage(db, viewer, publicId, { now: renderedAt, timezone }),
    getMapLink(db),
  ]);
  return { viewer, timezone, renderedAt, page, mapHref: mapLinkHref(mapLink) };
});

export interface CharacterViewProps {
  publicId: string;
}

export async function CharacterView({ publicId }: CharacterViewProps) {
  const { viewer, timezone, renderedAt, page, mapHref } = await loadAccount(publicId);
  // Hidden since the route's check a moment ago (rare): the not-found UI, if no longer a 404 status.
  if (!page) notFound();
  const now = renderedAt.toISOString();
  // Without `activity` (presence hidden), skills, equipment and inventory carry only the day (D-50).
  const dayOnlyIn = page.presence.visible ? undefined : timezone;
  const ctx: SectionContext = {
    viewer,
    publicId,
    page,
    now,
    timezone,
    renderedAt,
    dayOnlyIn,
    mapHref,
  };
  const own = await loadOwnAccounts();
  const isOwn = own.some((account) => account.publicId === publicId);
  // getSharingSettings admits exactly these viewers (the settings page shows the panel).
  const canChangeSharing =
    page.account.relation === 'owner' ||
    page.account.relation === 'contributor' ||
    page.account.canManage;

  // The year recap (D-147) is for whoever plays the character, and only talked about around New Year.
  const showRecap =
    (page.account.relation === 'owner' || page.account.relation === 'contributor') &&
    isRecapSeason(renderedAt, timezone);

  const main = [
    skillsSection(ctx),
    playtimeSection(ctx),
    wealthSection(ctx),
    eventsSection(ctx),
    hiscoresSection(ctx),
  ].filter(Boolean);
  const aside = [
    weekSection(ctx),
    rightNowSection(ctx),
    slayerSection(ctx),
    wornSection(ctx),
    inventorySection(ctx),
    collectionLogSection(ctx),
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-6">
      <AccountHeader
        account={page.account}
        presence={page.presence}
        now={now}
        timezone={timezone}
        action={
          canChangeSharing || (isOwn && own.length > 1) ? (
            <div className="flex flex-wrap items-center gap-2">
              {showRecap && (
                <Button asChild className="pressable rounded-full">
                  <Link href={recapHref(publicId)}>
                    <CalendarRangeIcon aria-hidden data-icon="inline-start" />
                    Your {recapYear(renderedAt, timezone)}
                  </Link>
                </Button>
              )}
              {canChangeSharing && (
                <Button asChild variant="outline" className="pressable rounded-full">
                  <Link href={sharingHref(publicId)}>
                    <SlidersHorizontalIcon aria-hidden data-icon="inline-start" />
                    Sharing
                  </Link>
                </Button>
              )}
              {isOwn && own.length > 1 && (
                <CharacterPicker
                  current={publicId}
                  options={own.map((account) => ({
                    ...account,
                    href: accountHref(account.publicId),
                  }))}
                />
              )}
            </div>
          ) : undefined
        }
      />
      {main.length === 0 && aside.length === 0 ? (
        <SectionCard
          title="Nothing else shared with you"
          description="The owner of this account doesn't share its stats, events or activity with you."
        />
      ) : (
        <div
          className={cn(
            'grid items-start gap-6',
            main.length > 0 && aside.length > 0 && 'lg:grid-cols-3',
            main.length === 0 && 'md:grid-cols-2',
          )}
        >
          {main.length > 0 && (
            <div className={cn('flex min-w-0 flex-col gap-6', aside.length > 0 && 'lg:col-span-2')}>
              {main}
            </div>
          )}
          {aside.length > 0 && main.length > 0 ? (
            <div className="flex min-w-0 flex-col gap-6">{aside}</div>
          ) : (
            aside
          )}
        </div>
      )}
      <AutoRefresh />
    </div>
  );
}

interface SectionContext {
  viewer: Viewer;
  publicId: string;
  page: AccountPage;
  now: string;
  timezone: string;
  renderedAt: Date;
  /** The viewer's time zone when section times are day-only (D-50), else undefined. */
  dayOnlyIn: string | undefined;
  /** The live map's address while an admin has its link on (D-115), else null. */
  mapHref: string | null;
}

// --- Main column ---------------------------------------------------------------------------------

function skillsSection({ page, publicId, now, dayOnlyIn }: SectionContext) {
  return dataSection(page.skills, {
    id: 'skills',
    title: 'Skills',
    what: 'stats (skills and XP)',
    now,
    updatedDayIn: dayOnlyIn,
    description: (skills) => (
      <span>
        Total level{' '}
        <span className="font-medium text-foreground tabular-nums">
          {formatNumber(skills.totalLevel)}
        </span>{' '}
        · Overall XP{' '}
        <span className="font-medium text-foreground tabular-nums">
          {formatNumber(skills.overallXp)}
        </span>
      </span>
    ),
    content: (skills) => <SkillsPanel publicId={publicId} rows={skills.rows} />,
  });
}

function eventsSection({ page, publicId, now }: SectionContext) {
  const events = page.recentEvents;
  if (!events.visible) return null;
  return (
    <SectionCard
      key="events"
      id="events"
      title="Latest"
      description="Loot, level-ups, deaths and more, newest first."
      action={events.shared ? undefined : <NotSharedBadge what="events" />}
    >
      <EventTimeline
        initial={events.shared ? events.data.slice(0, LATEST_EVENTS) : []}
        pageSize={LATEST_EVENTS}
        accountPublicId={publicId}
        typeOptions={eventTypeOptions()}
        now={now}
        linkAccounts={false}
        label={`Events of ${page.account.name}`}
        empty={
          <p className="py-4 text-sm text-muted-foreground">
            {events.shared
              ? 'No events yet.'
              : "No events have arrived for this account. The player's plugin settings decide which events are sent."}{' '}
            New events appear here as they happen.
          </p>
        }
      />
    </SectionCard>
  );
}

function hiscoresSection({ page, publicId, now, dayOnlyIn }: SectionContext) {
  const hiscores = page.hiscores;
  if (!hiscores.visible) return null;
  const view = hiscores.data;
  return (
    <SectionCard
      key="hiscores"
      id="hiscores"
      title="Hiscores"
      description={hiscoresDescription(view)}
      updatedAt={view.fetchedAt}
      now={now}
      updatedDayIn={dayOnlyIn}
    >
      <HiscoresContent view={view} publicId={publicId} />
    </SectionCard>
  );
}

// --- Side column ---------------------------------------------------------------------------------

/** The collection log reads `events` (the slots) and `hiscores` (the total), D-118. */
function collectionLogSection({ page, viewer, publicId, timezone }: SectionContext) {
  if (!page.recentEvents.visible && !page.hiscores.visible) return null;
  return (
    <Suspense
      key="collection-log"
      fallback={
        <CardSkeleton>
          <ContentSkeleton rows={3} />
        </CardSkeleton>
      }
    >
      <CollectionLogCard viewer={viewer} publicId={publicId} timezone={timezone} />
    </Suspense>
  );
}

/** The week reads stats, events and sessions; without any of them there is nothing to wait for. */
function weekSection({ page, viewer, publicId, renderedAt, timezone }: SectionContext) {
  if (!page.skills.visible && !page.recentEvents.visible) return null;
  return (
    <Suspense
      key="week"
      fallback={
        <CardSkeleton>
          <ContentSkeleton rows={4} />
        </CardSkeleton>
      }
    >
      <WeekSummary publicId={publicId} viewer={viewer} now={renderedAt} timezone={timezone} />
    </Suspense>
  );
}

/** Playtime reads the sessions (`activity`, which is also what makes presence visible). */
function playtimeSection({ page, viewer, publicId, renderedAt, timezone }: SectionContext) {
  if (!page.presence.visible) return null;
  return (
    <Suspense
      key="playtime"
      fallback={
        <CardSkeleton>
          <ContentSkeleton rows={4} />
        </CardSkeleton>
      }
    >
      <PlaytimeCard
        publicId={publicId}
        viewer={viewer}
        now={renderedAt}
        timezone={timezone}
        bars={PLAYTIME_DAYS}
      />
    </Suspense>
  );
}

/** Wealth reads the wealth history (`inventory`); its recent sessions also need `activity` (D-125). */
function wealthSection({ page, viewer, publicId, renderedAt }: SectionContext) {
  if (!page.inventory.visible || !page.inventory.shared) return null;
  return (
    <Suspense
      key="wealth"
      fallback={
        <CardSkeleton>
          <ContentSkeleton rows={4} />
        </CardSkeleton>
      }
    >
      <WealthCard publicId={publicId} viewer={viewer} now={renderedAt} />
    </Suspense>
  );
}

/**
 * The slayer task, points and streak (`activity`, D-141); its week of finished tasks needs `events`.
 * Nothing until the plugin has sent slayer data once (older plugins never do).
 */
function slayerSection({ page, viewer, publicId, renderedAt }: SectionContext) {
  const { slayer } = page;
  if (!slayer.visible || !slayer.shared) return null;
  return (
    <Suspense
      key="slayer"
      fallback={
        <CardSkeleton>
          <ContentSkeleton rows={3} />
        </CardSkeleton>
      }
    >
      <SlayerCard
        publicId={publicId}
        viewer={viewer}
        slayer={slayer.data}
        updatedAt={slayer.updatedAt}
        withEvents={page.recentEvents.visible}
        now={renderedAt}
      />
    </Suspense>
  );
}

/**
 * Where the character is and how it stands: the live location; HP, prayer and spellbook; and the
 * status (run energy, special attack, poison, the wilderness level and the running effects, D-143)
 * once the plugin sent it. With the live map linked, the location is a "see on map" button instead
 * of coordinates (D-144).
 */
function rightNowSection({ page, now, renderedAt, publicId, mapHref }: SectionContext) {
  const { location, vitals, status } = page;
  if (!location.visible && !vitals.visible) return null;
  const shared = [location, vitals, status].filter((s) => s.visible && s.shared);
  if (shared.length === 0) {
    return <NotSharedCard key="now" id="now" title="Right now" what="the location, HP or prayer" />;
  }
  const updatedAt = shared
    .map((s) => (s.visible && s.shared ? s.updatedAt : ''))
    .sort()
    .at(-1);
  const live = status.visible && status.shared ? status.data : null;
  return (
    <SectionCard key="now" id="now" title="Right now" updatedAt={updatedAt} now={now}>
      <div className="flex flex-col gap-5">
        {location.visible &&
          (location.shared ? (
            mapHref !== null ? (
              <SeeOnMapButton publicId={publicId} presence={page.presence} href={mapHref} />
            ) : (
              <LocationContent location={location.data} />
            )
          ) : (
            <NotSent what="the location" />
          ))}
        {vitals.visible &&
          (vitals.shared ? (
            <VitalsContent
              vitals={vitals.data}
              meters={live === null}
              afterMeters={
                live && <StatusOrbs status={live} hp={vitals.data.hp} prayer={vitals.data.prayer} />
              }
              afterPrayers={
                live && <StatusEffects status={live} renderedAt={renderedAt.getTime()} />
              }
            />
          ) : (
            <NotSent what="HP, prayer or the spellbook" />
          ))}
      </div>
    </SectionCard>
  );
}

function NotSent({ what }: { what: string }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <NotSharedBadge what={what} />
      The player&apos;s plugin doesn&apos;t send {what}.
    </p>
  );
}

function wornSection(ctx: SectionContext) {
  return dataSection(ctx.page.equipment, {
    id: 'worn',
    title: 'Worn',
    what: 'the equipment',
    now: ctx.now,
    updatedDayIn: ctx.dayOnlyIn,
    content: (equipment) => (
      <div className="flex flex-col gap-4">
        <EquipmentGrid items={equipment.items} />
        <details className="group text-sm">
          <summary className="cursor-pointer rounded-md text-xs font-medium text-muted-foreground underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            Gear by trip
          </summary>
          <div className="mt-2">
            <Suspense fallback={<ContentSkeleton rows={3} />}>
              <GearTripsLoader ctx={ctx} />
            </Suspense>
          </div>
        </details>
      </div>
    ),
  });
}

async function GearTripsLoader({ ctx }: { ctx: SectionContext }) {
  const to = ctx.renderedAt;
  const changes = await getEquipmentHistory(getDb().db, ctx.viewer, ctx.publicId, {
    from: new Date(to.getTime() - HISTORY_DAYS * DAY_MS),
    to,
  });
  if (changes === null) return null;
  return <GearTrips changes={changes} timezone={ctx.timezone} now={to} />;
}

function inventorySection({ page, now, renderedAt, dayOnlyIn }: SectionContext) {
  const gear =
    page.equipment.visible && page.equipment.shared
      ? (itemsValue(page.equipment.data.items) ?? 0)
      : null;
  return dataSection(page.inventory, {
    id: 'inventory',
    title: 'Inventory',
    what: 'the inventory',
    now,
    updatedDayIn: dayOnlyIn,
    description: (inventory) => {
      const carried = inventory.value + (gear ?? 0);
      const { bank } = inventory;
      return (
        <span className="flex flex-col gap-0.5">
          <span>
            Worth <Gp value={inventory.value} />
            {gear !== null && (
              <>
                {' '}
                · carried with gear <Gp value={carried} />
              </>
            )}
          </span>
          {bank !== null && (
            // D-124: the bank as the plugin last read it, so walking off without gear isn't "poor".
            <span>
              Bank <Gp value={bank.value} />
              {dayOnlyIn === undefined && (
                <span className="text-muted-foreground">
                  {' '}
                  (read {relativeTime(new Date(bank.at), renderedAt)})
                </span>
              )}{' '}
              · total wealth <Gp value={carried + bank.value} />
            </span>
          )}
        </span>
      );
    },
    content: (inventory) => <InventoryContent items={inventory.items} />,
  });
}

function Gp({ value }: { value: number }) {
  return <span className="font-medium text-foreground tabular-nums">{formatGp(value)} gp</span>;
}

// --- Skeletons -----------------------------------------------------------------------------------

function ContentSkeleton({ rows, chart = false }: { rows: number; chart?: boolean }) {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label="Loading">
      {chart && <Skeleton className="h-64 w-full rounded-lg" />}
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-5 w-full" />
      ))}
    </div>
  );
}
