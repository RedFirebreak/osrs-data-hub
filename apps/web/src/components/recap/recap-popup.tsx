'use client';
/**
 * "Your 2026 is ready" on Home (D-148), once a year: it is remembered on the server as soon as it
 * shows, so closing it, on this device or another, is the end of it. The recap stays behind the
 * button in the header.
 */
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { sendJson } from '@/lib/api-client';
import { recapHref } from '@/lib/routes';
import { RecapStripes, type Stripe } from './recap-stripes';

export interface RecapOffer {
  publicId: string;
  name: string;
  year: number;
  stripes: Stripe[];
}

/** The year offered in this tab: going back to Home can bring the page of before the popup back. */
let offeredHere: number | null = null;

/** `offer` is null when there is nothing to offer. Home's refresh takes it away again a minute
 *  after it was shown, so what was offered first stays until the popup closes. */
export function RecapPopup({ offer }: { offer: RecapOffer | null }) {
  const [shown] = useState(offer);
  const [open, setOpen] = useState(false);
  const show = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!shown || offeredHere === shown.year) return;
    offeredHere = shown.year;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- only the browser knows offeredHere
    setOpen(true);
    void sendJson('/api/app/recap/seen', { method: 'POST', json: { step: 'offered' } });
  }, [shown]);
  if (!shown) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          // Radix passes links over and would start on "Later".
          event.preventDefault();
          show.current?.focus();
        }}
        className="gap-0 overflow-hidden bg-neutral-950 p-0 text-white ring-white/15 sm:max-w-sm"
      >
        <div className="flex flex-col gap-2 p-6 pb-0">
          <p className="text-sm font-semibold">{shown.name}</p>
          <DialogTitle className="text-5xl leading-none font-black tracking-tighter">
            Your {shown.year}
          </DialogTitle>
          <DialogDescription className="mt-2 text-base text-neutral-300">
            Your year in the game is ready to look back on: the levels, the bosses, that one drop.
          </DialogDescription>
          <div className="mt-4 flex gap-2">
            <Button
              asChild
              size="lg"
              className="pressable rounded-full bg-white px-5 text-neutral-950 hover:bg-white/90"
            >
              <Link ref={show} href={recapHref(shown.publicId, { play: true })}>
                Show me
              </Link>
            </Button>
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="lg"
                className="rounded-full text-white hover:bg-white/15 hover:text-white dark:hover:bg-white/15"
              >
                Later
              </Button>
            </DialogClose>
          </div>
        </div>
        <RecapStripes stripes={shown.stripes} className="mt-6 h-36" />
      </DialogContent>
    </Dialog>
  );
}
