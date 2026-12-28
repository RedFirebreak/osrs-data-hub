/**
 * "Your 2026" (D-147): a character's year as six cards, for whoever plays it to share as images.
 * In December the year that is ending, still counting; from January on the year before. Only the
 * owner and contributors get the page; to everyone else it is a 404, however much of the character
 * is shared with them. Nothing here is public: what leaves the hub are the images they pick.
 *
 * The first visit starts with the presentation, which ends on this page (D-148).
 *
 * The check that answers 404 runs before anything streams (NEXT-14).
 */
import { getConfig, recapYear } from '@hub/core';
import { getDb } from '@hub/db';
import { getRecapSeen, getUserSettings, getYearRecap, recapCards } from '@hub/server';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { CharacterPicker } from '@/components/accounts/character-picker';
import { RecapShare } from '@/components/recap/recap-share';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { loadOwnAccounts } from '@/lib/own-accounts';
import { RECAP_CARD_LABELS, UNPICKED_CARDS, dayMonth, recapCardText } from '@/lib/recap';
import { storyScenes } from '@/lib/recap-story';
import { recapCardSrc, recapHref } from '@/lib/routes';
import { requireUser } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const { user } = await requireUser();
  const { timezone } = await getUserSettings(getDb().db, user.id);
  return { title: `Your ${recapYear(new Date(), timezone)} · ${getConfig().hubName}` };
}

export default async function RecapPage({ params, searchParams }: PageProps<'/recap/[publicId]'>) {
  const { publicId } = await params;
  const { user } = await requireUser();
  const own = await loadOwnAccounts();
  // See NEXT-14: before any Suspense boundary, so the answer is a real 404.
  const account = own.find((a) => a.publicId === publicId);
  if (!account) notFound();
  const { timezone } = await getUserSettings(getDb().db, user.id);
  const now = new Date();
  const year = recapYear(now, timezone);
  // The presentation starts by itself until it was played once (D-148).
  const play =
    (await searchParams).play === '1' || !(await getRecapSeen(getDb().db, user.id, year)).played;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={`Your ${year}`}
        description={`The year of ${account.name}. Nobody else sees it until you share a card.`}
        actions={
          own.length > 1 ? (
            <CharacterPicker
              current={publicId}
              options={own.map((a) => ({ ...a, href: recapHref(a.publicId) }))}
            />
          ) : undefined
        }
      />
      <Suspense key={publicId} fallback={<RecapSkeleton />}>
        <RecapContent publicId={publicId} year={year} now={now} timezone={timezone} play={play} />
      </Suspense>
    </div>
  );
}

async function RecapContent({
  publicId,
  year,
  now,
  timezone,
  play,
}: {
  publicId: string;
  year: number;
  now: Date;
  timezone: string;
  play: boolean;
}) {
  const { viewer } = await requireUser();
  const recap = await getYearRecap(getDb().db, viewer, publicId, { year, now, timezone });
  if (!recap) notFound();
  const cards = recapCards(recap);
  if (cards.length === 0) {
    return (
      <Card className="px-4 py-10 text-center">
        <CardHeader className="justify-items-center">
          <CardTitle className="text-lg">
            <h2>Nothing to look back on yet</h2>
          </CardTitle>
          <CardDescription className="max-w-prose text-balance">
            The hub has no XP or play time of {recap.account.name} in {year}. Once you have played
            with RuneLite connected, your cards appear here.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  const counted = [
    recap.wholeYear
      ? null
      : `The hub first saw ${recap.account.name} on ${dayMonth(recap.from, timezone)}, so the cards start there.`,
    recap.counting ? `They keep counting until ${year} is over.` : null,
  ].filter(Boolean);
  return (
    <RecapShare
      name={recap.account.name}
      year={year}
      note={counted.join(' ')}
      scenes={storyScenes(recap, cards, timezone)}
      play={play}
      cards={cards.map((card) => ({
        id: card,
        label: RECAP_CARD_LABELS[card],
        text: recapCardText(card, recap, timezone),
        src: recapCardSrc(publicId, card, year),
        picked: !UNPICKED_CARDS.has(card),
      }))}
    />
  );
}

function RecapSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-3" role="status" aria-label="Loading your year">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:col-span-2">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="aspect-4/5 w-full rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}
