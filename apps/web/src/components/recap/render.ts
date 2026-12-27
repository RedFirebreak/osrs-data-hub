/**
 * A recap card as a PNG (D-147): next/og draws the element of cards.tsx with the hub's own font and
 * the game's icons from the icon CDN (D-95). Server only.
 *
 * The icons are small pixel art in PNG and WebP. next/og reads no WebP and smooths what it enlarges
 * (NEXT-18), so sharp decodes and enlarges them first, pixel by pixel. An icon that doesn't load leaves its
 * space empty; the card is still made.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getConfig } from '@hub/core';
import { getLogger, type RecapCard, type YearRecap } from '@hub/server';
import { ImageResponse } from 'next/og';
import sharp from 'sharp';
import { hiscoreIconUrl, itemIconUrl, skillIconUrl } from '@/lib/osrs-icons';
import { CARD_HEIGHT, CARD_WIDTH } from '@/lib/recap';
import { cardPictures, recapCardElement, type CardPicture } from './cards';

const ICON_TIMEOUT_MS = 4_000;
/** No icon comes near this; anything larger isn't one. */
const MAX_ICON_BYTES = 256 * 1024;
const MAX_CACHED_ICONS = 200;
/** The enlarged icon's longest side is about this many pixels. */
const ENLARGED_PX = 800;

export async function renderRecapCard(
  card: RecapCard,
  recap: YearRecap,
  opts: { timezone: string; guild: string },
): Promise<Uint8Array<ArrayBuffer>> {
  const keys = [...new Set(cardPictures(card, recap))];
  const loaded = await Promise.all(keys.map(async (key) => [key, await picture(key)] as const));
  const pictures = new Map<string, CardPicture>();
  for (const [key, found] of loaded) if (found) pictures.set(key, found);
  const printed = printable(recap);
  const element = recapCardElement(card, {
    recap: printed,
    timezone: opts.timezone,
    guild: printableText(opts.guild),
    pictures,
  });
  const image = new ImageResponse(element, {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    fonts: await loadFonts(),
  });
  return new Uint8Array(await image.arrayBuffer());
}

/**
 * Text as the hub's font can draw it. See NEXT-19: next/og asks Google Fonts for characters its fonts
 * don't have, which would send a guild's or a character's name there, so nothing else reaches it.
 */
export function printableText(text: string): string {
  return text
    .replace(/[^\u0020-\u007e\u00a1-\u017f\u2018\u2019\u201c\u201d]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function printable(recap: YearRecap): YearRecap {
  const { best } = recap.drops;
  return {
    ...recap,
    account: { ...recap.account, name: printableText(recap.account.name) },
    drops: {
      ...recap.drops,
      best: best && {
        ...best,
        item: printableText(best.item),
        source: best.source && printableText(best.source),
      },
    },
  };
}

// --- Icons ---------------------------------------------------------------------------------------

const icons = new Map<string, CardPicture>();

async function picture(key: string): Promise<CardPicture | null> {
  const base = getConfig().osrsIconsUrl;
  const url = key.startsWith('item:')
    ? itemIconUrl(base, null, Number(key.slice(5)))
    : key.startsWith('boss:')
      ? hiscoreIconUrl(base, key.slice(5))
      : skillIconUrl(base, key);
  if (url === null) return null;
  const cached = icons.get(url);
  if (cached) return cached;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(ICON_TIMEOUT_MS) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_ICON_BYTES) return null;
    const made = await enlarge(bytes);
    if (icons.size >= MAX_CACHED_ICONS) icons.clear();
    icons.set(url, made);
    return made;
  } catch (err) {
    getLogger().warn(
      { url, error: err instanceof Error ? err.message : String(err) },
      'recap: an icon could not be read',
    );
    return null;
  }
}

/** The picture without its empty border, every pixel drawn as a square of whole pixels. */
export async function enlarge(bytes: Buffer): Promise<CardPicture> {
  const { data, info } = await sharp(bytes)
    .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 0 })
    .png()
    .toBuffer({ resolveWithObject: true });
  const scale = Math.max(1, Math.floor(ENLARGED_PX / Math.max(info.width, info.height)));
  const width = info.width * scale;
  const height = info.height * scale;
  const png = await sharp(data).resize(width, height, { kernel: 'nearest' }).png().toBuffer();
  return { src: `data:image/png;base64,${png.toString('base64')}`, width, height };
}

// --- Fonts ---------------------------------------------------------------------------------------

/** Files of the geist package; next.config.ts puts them into the standalone output. */
const FONT_DIR = 'node_modules/geist/dist/fonts/geist-sans';
const FONT_FILES = [
  ['Geist-Regular.ttf', 400],
  ['Geist-SemiBold.ttf', 600],
  ['Geist-Black.ttf', 900],
] as const;

type Font = { name: string; data: Buffer; weight: 400 | 600 | 900; style: 'normal' };
let fonts: Promise<Font[]> | undefined;

function loadFonts(): Promise<Font[]> {
  fonts ??= Promise.all(
    FONT_FILES.map(async ([file, weight]) => ({
      name: 'Geist',
      data: await readFile(path.join(appDir(), FONT_DIR, file)),
      weight,
      style: 'normal' as const,
    })),
  ).catch((err: unknown) => {
    fonts = undefined;
    throw err;
  });
  return fonts;
}

/** apps/web: where Next runs, in development and in the standalone output. Vitest runs from the root. */
function appDir(): string {
  const cwd = process.cwd();
  return process.env.VITEST ? path.join(cwd, 'apps/web') : cwd;
}
