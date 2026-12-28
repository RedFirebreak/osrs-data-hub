'use client';
/**
 * Plays the recap (D-148): a full-screen dialog that goes through the scenes of lib/recap-story.ts.
 * Each opens with its line alone; a moment later, or at the first tap, the figure counts up and the
 * rest follows. It never goes on by itself: the next scene comes with a tap, Next, or the arrow
 * keys, space and Enter. The last scene leads to the page with all cards, which is what lies under
 * the dialog, so closing it at any moment ends up there too.
 */
import { ArrowRightIcon, ChevronLeftIcon, XIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { HiscoreIcon, ItemIcon, SkillIcon } from '@/components/icons/osrs-icon';
import { Button } from '@/components/ui/button';
import {
  storyFigure,
  type StoryArt,
  type StoryPicture,
  type StoryScene,
  type StoryUnit,
} from '@/lib/recap-story';
import { useReducedMotion } from '@/lib/use-reduced-motion';
import { cn } from '@/lib/utils';
import { RecapStripes } from './recap-stripes';

/** How long a scene's line stands alone. */
const TEASE_MS = 1_600;
const COUNT_MS = 1_200;

export interface RecapStoryProps {
  title: string;
  scenes: readonly StoryScene[];
  /** The last card's image. */
  finale: { src: string; text: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function RecapStory({ title, scenes, finale, open, onOpenChange }: RecapStoryProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          // Above the event toasts, which would cover the scene's line.
          className="fixed inset-0 z-[1000000000] outline-none data-closed:animate-out data-closed:duration-200 data-closed:fade-out-0"
        >
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          <Player scenes={scenes} finale={finale} onDone={() => onOpenChange(false)} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Player({
  scenes,
  finale,
  onDone,
}: Pick<RecapStoryProps, 'scenes' | 'finale'> & { onDone: () => void }) {
  const [at, setAt] = useState({ index: 0, revealed: false });
  const next = useRef<HTMLButtonElement>(null);
  const scene = scenes[at.index]!;
  const last = at.index === scenes.length - 1;

  useEffect(() => {
    if (at.revealed) return;
    const timer = setTimeout(() => setAt((s) => ({ ...s, revealed: true })), TEASE_MS);
    return () => clearTimeout(timer);
  }, [at]);
  useEffect(() => next.current?.focus({ preventScroll: true }), []);

  function forward(): void {
    if (!at.revealed) setAt({ ...at, revealed: true });
    else if (last) onDone();
    else setAt({ index: at.index + 1, revealed: false });
  }
  /** The scene before, as it stood; its line was read already. */
  function back(): void {
    if (at.index > 0) setAt({ index: at.index - 1, revealed: true });
  }

  const light = scene.ink === 'light';
  const control = cn(
    'rounded-full',
    light
      ? 'text-white hover:bg-white/15 hover:text-white dark:hover:bg-white/15'
      : 'text-neutral-950 hover:bg-black/10 hover:text-neutral-950 dark:hover:bg-black/10',
  );
  return (
    <div
      className={cn(
        'flex h-dvh flex-col transition-colors duration-500 motion-reduce:transition-none',
        light ? 'text-white' : 'text-neutral-950',
      )}
      style={{ background: scene.background }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') forward();
        else if (event.key === 'ArrowLeft') back();
      }}
    >
      <div className="mx-auto flex w-full max-w-lg items-center gap-3 px-5 pt-4">
        <div
          className="flex flex-1 gap-1"
          role="progressbar"
          aria-label="Progress"
          aria-valuemin={1}
          aria-valuemax={scenes.length}
          aria-valuenow={at.index + 1}
        >
          {scenes.map((s, i) => (
            <span
              key={s.id}
              className={cn(
                'h-1 flex-1 rounded-full bg-current transition-opacity duration-300',
                i <= at.index ? 'opacity-100' : 'opacity-25',
              )}
            />
          ))}
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Skip to all cards"
          className={control}
          onClick={onDone}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {/* The whole scene is a button for a finger or a mouse; the keyboard has Back and Next. */}
      <div
        className="mx-auto flex min-h-0 w-full max-w-lg flex-1 cursor-pointer flex-col px-6 select-none"
        aria-live="polite"
        onClick={forward}
      >
        <Scene key={scene.id} scene={scene} revealed={at.revealed} finale={finale} />
      </div>
      <div className="mx-auto flex w-full max-w-lg items-center justify-between px-5 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <Button
          variant="ghost"
          size="lg"
          className={cn(control, at.index === 0 && 'invisible')}
          onClick={back}
        >
          <ChevronLeftIcon aria-hidden data-icon="inline-start" />
          Back
        </Button>
        <Button
          ref={next}
          size="lg"
          className={cn(
            'pressable rounded-full px-5',
            light
              ? 'bg-white text-neutral-950 hover:bg-white/90 focus-visible:ring-white/50'
              : 'bg-neutral-950 text-white hover:bg-neutral-800 focus-visible:ring-black/40',
          )}
          onClick={forward}
        >
          {last && at.revealed ? 'See all cards' : 'Next'}
          <ArrowRightIcon aria-hidden data-icon="inline-end" />
        </Button>
      </div>
    </div>
  );
}

/** Comes in from below, `step` beats after the reveal. */
function Rise({
  step,
  className,
  children,
}: {
  step: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'animate-in duration-500 ease-out fill-mode-both fade-in-0 slide-in-from-bottom-6 motion-reduce:animate-none',
        className,
      )}
      style={{ animationDelay: `${step * 180}ms` }}
    >
      {children}
    </div>
  );
}

function Scene({
  scene,
  revealed,
  finale,
}: {
  scene: StoryScene;
  revealed: boolean;
  finale: RecapStoryProps['finale'];
}) {
  const { art, figure, picture } = scene;
  if (!revealed) {
    return (
      <div className="flex flex-1 items-center">
        <Rise step={0}>
          <p className="text-4xl leading-tight font-semibold tracking-tight text-balance sm:text-5xl">
            {scene.tease}
          </p>
        </Rise>
      </div>
    );
  }
  if (art?.kind === 'card') {
    return (
      <div className="flex min-h-0 flex-1 flex-col justify-center gap-5 py-5">
        <p className="text-xl font-semibold">{scene.tease}</p>
        <div className="flex min-h-0 animate-in justify-center duration-700 fill-mode-both fade-in-0 zoom-in-90 motion-reduce:animate-none">
          {/* eslint-disable-next-line @next/next/no-img-element -- drawn by the hub's own route */}
          <img
            src={finale.src}
            alt={finale.text}
            width={1080}
            height={1350}
            className="h-auto max-h-full w-auto max-w-full rounded-2xl object-contain ring-1 ring-white/20"
          />
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 pt-8 pb-4">
      <p className="text-xl font-semibold text-balance">{scene.tease}</p>
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {picture && <Picture picture={picture} />}
        {art?.kind === 'hours' && <Hours art={art} />}
        {art?.kind === 'stripes' && (
          <RecapStripes stripes={art.stripes} className="h-full max-h-80 w-full" />
        )}
      </div>
      {figure && <Figure figure={figure} />}
      <Rise step={2}>
        <p className="text-2xl font-semibold text-balance">{scene.title}</p>
      </Rise>
      <Rise step={4} className="min-h-12">
        <p className="text-base text-pretty">{scene.detail}</p>
      </Rise>
    </div>
  );
}

function Picture({ picture }: { picture: StoryPicture }) {
  // Pixel art far above its own size: every pixel stays a square.
  const box = 'size-44 object-contain [image-rendering:pixelated] sm:size-56';
  return (
    <div className="animate-in duration-500 ease-out fill-mode-both fade-in-0 zoom-in-50 motion-reduce:animate-none">
      {picture.kind === 'skill' && <SkillIcon skill={picture.skill} className={box} />}
      {picture.kind === 'boss' && <HiscoreIcon activity={picture.boss} className={box} />}
      {picture.kind === 'item' && <ItemIcon itemId={picture.itemId} className={box} />}
    </div>
  );
}

function Hours({ art }: { art: Extract<StoryArt, { kind: 'hours' }> }) {
  return (
    <div className="flex h-full max-h-64 w-full flex-col gap-2" aria-hidden>
      <div className="flex min-h-0 flex-1 items-end gap-1">
        {art.hours.map((share, hour) => (
          <div
            key={hour}
            className={cn(
              'flex-1 origin-bottom animate-recap-rise bg-current motion-reduce:animate-none',
              hour !== art.top && 'opacity-40',
            )}
            style={{ height: `${Math.max(1.5, share * 100)}%`, animationDelay: `${hour * 35}ms` }}
          />
        ))}
      </div>
      <div className="flex justify-between text-xs tabular-nums">
        <span>00:00</span>
        <span>12:00</span>
        <span>23:00</span>
      </div>
    </div>
  );
}

function Figure({ figure }: { figure: NonNullable<StoryScene['figure']> }) {
  const { from, to, unit, showFrom } = figure;
  const text = storyFigure(to, unit);
  return (
    <p className="flex items-baseline gap-4 font-black tracking-tighter">
      <span className="sr-only">{showFrom ? `From ${from} to ${text}` : text}</span>
      {showFrom && (
        <span aria-hidden className="text-5xl opacity-50">
          {storyFigure(from, unit)}
        </span>
      )}
      <span
        aria-hidden
        className={cn('leading-none', text.length > 5 ? 'text-7xl' : 'text-8xl sm:text-9xl')}
      >
        <CountUp from={from} to={to} unit={unit} />
      </span>
    </p>
  );
}

/** Counts from `from` to `to`, fast at first; at once for whoever asked for less motion. */
function CountUp({ from, to, unit }: { from: number; to: number; unit: StoryUnit }) {
  const still = useReducedMotion();
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (still) return;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number): void => {
      const t = Math.min(1, Math.max(0, now - start) / COUNT_MS);
      setProgress(1 - (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [still]);
  return storyFigure(still ? to : from + (to - from) * progress, unit);
}
