/**
 * GET /api/app/accounts/[publicId]/recap/[card]?year=2026 → 200 `image/png`, 1080 × 1350: one card
 * of the year recap (D-147), what the player shares.
 *
 * Session auth (401), and only for the character's owner and contributors: 404 for everyone else,
 * for an unknown card or year, and for a card the year has nothing for. The image itself is private
 * to them (`private` caching); there is no public address for it.
 */
import { getConfig } from '@hub/core';
import { getDb } from '@hub/db';
import {
  RECAP_CARDS,
  getUserSettings,
  getYearRecap,
  isPublicIdLike,
  recapCards,
} from '@hub/server';
import { renderRecapCard } from '@/components/recap/render';
import { ApiError, accountNotFound, handleApi } from '@/lib/http';
import { requireApiUser } from '@/lib/session';

export async function GET(
  request: Request,
  ctx: RouteContext<'/api/app/accounts/[publicId]/recap/[card]'>,
): Promise<Response> {
  return handleApi(async () => {
    const { user, viewer } = await requireApiUser(request);
    const { publicId, card: name } = await ctx.params;
    if (!isPublicIdLike(publicId)) throw accountNotFound();
    const card = RECAP_CARDS.find((c) => c === name);
    const year = /^20\d{2}$/.exec(new URL(request.url).searchParams.get('year') ?? '')?.[0];
    if (!card || !year) throw cardNotFound();
    const { db } = getDb();
    const { timezone } = await getUserSettings(db, user.id);
    const recap = await getYearRecap(db, viewer, publicId, {
      year: Number(year),
      now: new Date(),
      timezone,
    });
    if (!recap) throw accountNotFound();
    if (!recapCards(recap).includes(card)) throw cardNotFound();
    const png = await renderRecapCard(card, recap, { timezone, guild: guildLabel() });
    return new Response(png, {
      headers: {
        'content-type': 'image/png',
        'cache-control': 'private, max-age=60',
        'x-content-type-options': 'nosniff',
      },
    });
  });
}

/** The guild's name where the hub knows it (DISCORD_GUILD_NAME), else the hub's. */
function guildLabel(): string {
  const { discord, hubName } = getConfig();
  return discord.guildName === 'the guild' ? hubName : discord.guildName;
}

function cardNotFound(): ApiError {
  return new ApiError(404, 'not_found', 'There is no such card for this year.');
}
