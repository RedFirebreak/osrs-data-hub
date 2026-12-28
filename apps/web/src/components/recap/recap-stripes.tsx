/**
 * The year as a stripe per day in the page, growing up one after the other (the popup and the
 * presentation, D-148; the shared images draw their own in cards.tsx). Decorative: the text beside
 * it says what it is.
 */
import { cn } from '@/lib/utils';

/** A first few days stay stripes instead of slabs. */
const MIN_PLACES = 30;
/** From the first stripe's start to the last one's. */
const SWEEP_MS = 1_100;

export interface Stripe {
  /** Height, 0…1. */
  share: number;
  /** null on a day without XP. */
  color: string | null;
}

export function RecapStripes({
  stripes,
  className,
}: {
  stripes: readonly Stripe[];
  className?: string;
}) {
  return (
    <div aria-hidden className={cn('flex items-end', className)}>
      {stripes.map(({ share, color }, i) => (
        <div
          key={i}
          className="mr-px min-w-0 flex-1 origin-bottom animate-recap-rise motion-reduce:animate-none"
          style={{
            height: color === null ? 3 : `${Math.max(5, share * 100)}%`,
            background: color ?? '#2a2a2a',
            animationDelay: `${(i / stripes.length) * SWEEP_MS}ms`,
          }}
        />
      ))}
      {stripes.length < MIN_PLACES && <div style={{ flexGrow: MIN_PLACES - stripes.length }} />}
    </div>
  );
}
