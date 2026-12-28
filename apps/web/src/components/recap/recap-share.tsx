'use client';
/**
 * The recap's cards and what to do with them (D-147): tick the ones to share, then hand them to the
 * device's share sheet or download them; each card can also be copied, to paste into a chat.
 *
 * Every image is fetched once, up front, and shown, shared, copied and saved from that one copy: the
 * browser only opens its share sheet or clipboard right after a click, which a download in between
 * would use up.
 *
 * The presentation (recap-story.tsx, D-148) plays over this page, by itself the first time (`play`).
 */
import { CopyIcon, DownloadIcon, PlayIcon, RotateCwIcon, Share2Icon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/common/section-card';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { sendJson } from '@/lib/api-client';
import type { StoryScene } from '@/lib/recap-story';
import { cn } from '@/lib/utils';
import { RecapStory } from './recap-story';

export interface ShareCard {
  id: string;
  label: string;
  /** The card in words (the image's alternative text). */
  text: string;
  src: string;
  /** Ticked from the start. */
  picked: boolean;
}

export interface RecapShareProps {
  name: string;
  year: number;
  /** What the cards count, in a sentence; empty for a whole, finished year. */
  note: string;
  cards: readonly ShareCard[];
  scenes: readonly StoryScene[];
  /** Start with the presentation. */
  play: boolean;
}

type Loaded = { file: File; url: string } | 'failed';

/** "iron-mira-2026-boss.png" */
export function recapFileName(name: string, year: number, card: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${slug || 'recap'}-${year}-${card}.png`;
}

function save(image: { file: File; url: string }): void {
  const link = document.createElement('a');
  link.href = image.url;
  link.download = image.file.name;
  link.click();
}

export function RecapShare({ name, year, note, cards, scenes, play }: RecapShareProps) {
  const [playing, setPlaying] = useState(play);
  /** The card shown large. */
  const [viewed, setViewed] = useState<string | null>(null);
  const [images, setImages] = useState<Readonly<Record<string, Loaded>>>({});
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(cards.filter((c) => c.picked).map((c) => c.id)),
  );
  const urls = useRef<string[]>([]);

  const load = useCallback(
    async (card: ShareCard, signal?: AbortSignal): Promise<void> => {
      let loaded: Loaded = 'failed';
      try {
        const response = await fetch(card.src, { signal });
        if (response.ok) {
          const file = new File([await response.blob()], recapFileName(name, year, card.id), {
            type: 'image/png',
          });
          loaded = { file, url: URL.createObjectURL(file) };
        }
      } catch {
        // Shown as a card that didn't load, with "Try again".
      }
      if (typeof loaded === 'object') {
        if (signal?.aborted) return URL.revokeObjectURL(loaded.url);
        urls.current.push(loaded.url);
      }
      if (!signal?.aborted) setImages((all) => ({ ...all, [card.id]: loaded }));
    },
    [name, year],
  );

  // The addresses, not the array: a server re-render hands over a new array with the same cards.
  const addresses = cards.map((c) => c.src).join(' ');
  const latestCards = useRef(cards);
  useEffect(() => {
    latestCards.current = cards;
  });
  useEffect(() => {
    const abort = new AbortController();
    const made = urls.current;
    // One after the other: each is drawn when it is asked for.
    void (async () => {
      for (const card of latestCards.current) {
        if (abort.signal.aborted) return;
        await load(card, abort.signal);
      }
    })();
    return () => {
      abort.abort();
      for (const url of made.splice(0)) URL.revokeObjectURL(url);
    };
  }, [addresses, load]);

  useEffect(() => {
    if (!playing) return;
    void sendJson('/api/app/recap/seen', { method: 'POST', json: { step: 'played' } });
    // Without ?play=1, so a reload or a copied address leads to the cards.
    window.history.replaceState(null, '', window.location.pathname);
  }, [playing]);

  const lastCard = cards.at(-1)!;
  const lastImage = images[lastCard.id];
  const viewedCard = cards.find((c) => c.id === viewed);
  const viewedImage = viewed === null ? undefined : images[viewed];

  const chosen = cards.filter((c) => picked.has(c.id));
  const ready = chosen.flatMap((c) => {
    const image = images[c.id];
    return typeof image === 'object' ? [image] : [];
  });
  const allReady = chosen.length > 0 && ready.length === chosen.length;
  const files = ready.map((image) => image.file);
  const canShare =
    ready.length > 0 && typeof navigator.canShare === 'function' && navigator.canShare({ files });

  async function share(): Promise<void> {
    try {
      await navigator.share({ files });
    } catch (err) {
      // Closing the share sheet is no failure.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      toast.error("Couldn't open the share menu. Download the cards instead.");
    }
  }

  async function copy(image: { file: File }): Promise<void> {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': image.file })]);
      toast.success('Card copied. Paste it into a chat.');
    } catch {
      toast.error("Couldn't copy the card. Download it instead.");
    }
  }

  function toggle(id: string, on: boolean): void {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button className="pressable rounded-full" onClick={() => setPlaying(true)}>
          <PlayIcon aria-hidden data-icon="inline-start" />
          Play your year
        </Button>
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <ul className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:col-span-2">
          {cards.map((card) => {
            const image = images[card.id];
            return (
              <li key={card.id} className="flex min-w-0 flex-col gap-2">
                {typeof image === 'object' ? (
                  <button
                    type="button"
                    aria-label={`Open ${card.label}: ${card.text}`}
                    onClick={() => setViewed(card.id)}
                    className="pressable cursor-pointer rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- a blob: address */}
                    <img
                      src={image.url}
                      alt=""
                      className={cn(
                        'aspect-4/5 w-full rounded-xl ring-1 ring-foreground/10 transition-opacity',
                        !picked.has(card.id) && 'opacity-40',
                      )}
                    />
                  </button>
                ) : image === 'failed' ? (
                  <div className="flex aspect-4/5 w-full flex-col items-center justify-center gap-3 rounded-xl p-3 text-center text-sm text-muted-foreground ring-1 ring-foreground/10">
                    This card didn&apos;t load.
                    <Button variant="outline" size="sm" onClick={() => void load(card)}>
                      <RotateCwIcon aria-hidden data-icon="inline-start" />
                      Try again
                    </Button>
                  </div>
                ) : (
                  <Skeleton className="aspect-4/5 w-full rounded-xl" />
                )}
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-sm text-muted-foreground">{card.label}</span>
                  <span className="flex shrink-0">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={typeof image !== 'object'}
                      aria-label={`Copy ${card.label}`}
                      onClick={() => typeof image === 'object' && void copy(image)}
                    >
                      <CopyIcon aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={typeof image !== 'object'}
                      aria-label={`Download ${card.label}`}
                      onClick={() => typeof image === 'object' && save(image)}
                    >
                      <DownloadIcon aria-hidden />
                    </Button>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
        <SectionCard
          id="share"
          title="Share"
          description="Pick what others may see. Where you were is never on a card."
          className="lg:sticky lg:top-20"
        >
          <div className="flex flex-col gap-5">
            <ul className="flex flex-col gap-3">
              {cards.map((card) => (
                <li key={card.id}>
                  <Label className="flex items-center gap-3 font-normal">
                    <Checkbox
                      checked={picked.has(card.id)}
                      onCheckedChange={(on) => toggle(card.id, on === true)}
                    />
                    {card.label}
                  </Label>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              {canShare && (
                <Button disabled={!allReady} onClick={() => void share()}>
                  <Share2Icon aria-hidden data-icon="inline-start" />
                  Share {chosen.length} {chosen.length === 1 ? 'card' : 'cards'}
                </Button>
              )}
              <Button
                variant={canShare ? 'outline' : 'default'}
                disabled={!allReady}
                onClick={() => ready.forEach(save)}
              >
                <DownloadIcon aria-hidden data-icon="inline-start" />
                Download {chosen.length} {chosen.length === 1 ? 'card' : 'cards'}
              </Button>
            </div>
            {note && <p className="text-sm text-pretty text-muted-foreground">{note}</p>}
          </div>
        </SectionCard>
      </div>
      <Dialog open={typeof viewedImage === 'object'} onOpenChange={() => setViewed(null)}>
        <DialogContent className="w-[min(100vw-2rem,(100dvh-7rem)*0.8)] max-w-none gap-3 p-3 sm:max-w-none">
          {viewedCard && typeof viewedImage === 'object' && (
            <>
              <div className="flex items-center gap-1 pr-9">
                <DialogTitle className="flex-1 truncate pl-1">{viewedCard.label}</DialogTitle>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Copy ${viewedCard.label}`}
                  onClick={() => void copy(viewedImage)}
                >
                  <CopyIcon aria-hidden />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Download ${viewedCard.label}`}
                  onClick={() => save(viewedImage)}
                >
                  <DownloadIcon aria-hidden />
                </Button>
              </div>
              <DialogDescription className="sr-only">{viewedCard.text}</DialogDescription>
              {/* eslint-disable-next-line @next/next/no-img-element -- a blob: address */}
              <img
                src={viewedImage.url}
                alt=""
                width={1080}
                height={1350}
                className="h-auto w-full rounded-lg"
              />
            </>
          )}
        </DialogContent>
      </Dialog>
      <RecapStory
        title={`Your ${year}`}
        scenes={scenes}
        finale={{
          src: typeof lastImage === 'object' ? lastImage.url : lastCard.src,
          text: lastCard.text,
        }}
        open={playing}
        onOpenChange={setPlaying}
      />
    </div>
  );
}
