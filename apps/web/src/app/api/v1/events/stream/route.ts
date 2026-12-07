/**
 * GET /api/v1/events/stream?types=&accounts=&min_value= (D-145): the events feed as Server-Sent
 * Events, pushed as they are stored, for a consumer that must not wait for its next poll (Home
 * Assistant's loot and death automations). The consumer opens it, so it needs nothing reachable from
 * the hub; it is the same data as GET /events, with the same key, access and redaction.
 *
 * - Authentication, the rate limits and CORS are withApiKey's: opening a stream is one request.
 * - Each stream reads for itself (apiEventsLive) when the LISTEN connection says events were committed
 *   (LiveHub.addWaker), after it reconnected, and on every heartbeat (a missed notification costs at
 *   most one heartbeat). There is no settle margin: an event is sent once it is committed, and one that
 *   commits late (DB-4) is still sent, on a later read.
 * - Every heartbeat (STREAM_HEARTBEAT_MS) authenticates the key again: a revoked or expired key, or a
 *   creator who left, gets an `unauthorized` message and the stream ends. Sharing changes apply on the
 *   next read, since access is resolved on every read.
 * - At most STREAM_MAX_PER_KEY streams per key in this process: the next one is a 429.
 * - Messages: `event` (data: one event, exactly as on GET /events), `unauthorized` ({}), and comment
 *   lines as heartbeats. No replay and no Last-Event-ID: a consumer that needs every event follows
 *   the cursor feed too and dedupes on the event `id` (or the plugin's `data.eventId`).
 */
import { getDb } from '@hub/db';
import {
  SSE_HEARTBEAT,
  apiEventsLive,
  authenticateApiKey,
  ensureLiveListener,
  getLiveHub,
  getLogger,
  sseHello,
  type ApiEvent,
  type ApiEventsLiveState,
  type ApiPrincipal,
} from '@hub/server';
import { preflight } from '@/lib/api-v1/cors';
import { EVENTS_STREAM_MAX_PER_KEY, EventsStreamQuery } from '@/lib/api-v1/schemas';
import { wireEvent } from '@/lib/api-v1/wire';
import { withApiKey } from '@/lib/api-v1/with-api-key';
import { ApiError } from '@/lib/http';
import { parseQuery } from '@/lib/query';

/** Heartbeat and re-authentication interval. Below the usual 30–60 s proxy idle timeouts. */
export const STREAM_HEARTBEAT_MS = 15_000;
/** Open streams per key in this process (a Home Assistant needs one; a restart briefly two). */
export const STREAM_MAX_PER_KEY = EVENTS_STREAM_MAX_PER_KEY;
export const STREAM_RETRY_AFTER_SECONDS = 30;
/** Bytes queued for a client that doesn't read, before the stream is dropped. */
const MAX_QUEUED_BYTES = 1024 * 1024;

const SSE_HEADERS: Record<string, string> = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
};

const g = globalThis as unknown as { __hubKeyStreams?: Map<string, number> };
/** Open streams per key id (NEXT-3: one map per process, not per module instance). */
function keyStreams(): Map<string, number> {
  g.__hubKeyStreams ??= new Map();
  return g.__hubKeyStreams;
}

/** One SSE message; the data is one line of JSON (see formatSse). */
function message(event: 'event' | 'unauthorized', data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(request: Request): Promise<Response> {
  return withApiKey(request, async ({ db, principal }) => {
    const q = parseQuery(request, EventsStreamQuery);
    const params = { types: q.types, accountIds: q.accounts, minValue: q.min_value };
    const authorization = request.headers.get('authorization');
    const log = getLogger();
    try {
      ensureLiveListener();
    } catch {
      log.error('live: the LISTEN connection could not be started (DATABASE_URL unset?)');
    }

    // The first read checks the parameters (a 404 for an account the key can't read) before the
    // stream starts, and takes note of where "now" is.
    const state: ApiEventsLiveState = { settled: 0, sent: new Set() };
    await apiEventsLive(db, principal, state, params, new Date(), { start: true });

    // No await between this check and the count in start(), so two requests can't both take the
    // last slot.
    const streams = keyStreams();
    if ((streams.get(principal.keyId) ?? 0) >= STREAM_MAX_PER_KEY) {
      throw new ApiError(
        429,
        'rate_limited',
        `At most ${STREAM_MAX_PER_KEY} event streams per key.`,
        { 'Retry-After': String(STREAM_RETRY_AFTER_SECONDS) },
      );
    }

    const encoder = new TextEncoder();
    let cleanup = (): void => {};
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          let closed = false;
          let current: ApiPrincipal = principal;
          let reading = false;
          let again = false;
          streams.set(principal.keyId, (streams.get(principal.keyId) ?? 0) + 1);

          const write = (chunk: string): void => {
            if (closed) throw new Error('stream closed');
            if ((controller.desiredSize ?? 0) <= 0) throw new Error('client too far behind');
            controller.enqueue(encoder.encode(chunk));
          };

          /** Reads and sends what is new; runs once more when woken while it ran. */
          const read = async (): Promise<void> => {
            if (closed) return;
            if (reading) {
              again = true;
              return;
            }
            reading = true;
            try {
              do {
                again = false;
                let found: ApiEvent[];
                try {
                  found = await apiEventsLive(getDb().db, current, state, params);
                } catch (err) {
                  // An account that is no longer readable, or the database is down: keep the stream,
                  // the next wake or heartbeat reads again.
                  log.warn({ err }, 'events stream: read failed; keeping the stream');
                  return;
                }
                for (const event of found) write(message('event', wireEvent(event)));
              } while (again && !closed);
            } catch {
              cleanup();
            } finally {
              reading = false;
            }
          };

          const beat = async (): Promise<void> => {
            if (closed) return;
            try {
              write(SSE_HEARTBEAT);
            } catch {
              return cleanup();
            }
            try {
              const auth = await authenticateApiKey(getDb().db, authorization, new Date());
              if (!auth.ok) {
                try {
                  write(message('unauthorized', {}));
                } catch {
                  // The client is gone anyway.
                }
                return cleanup();
              }
              current = auth.principal;
            } catch {
              log.warn('events stream: key re-check failed; keeping the stream');
            }
            await read();
          };

          const heartbeat = setInterval(() => void beat(), STREAM_HEARTBEAT_MS);
          const stopWaking = getLiveHub().addWaker(() => void read());

          cleanup = () => {
            if (closed) return;
            closed = true;
            clearInterval(heartbeat);
            stopWaking();
            const left = (streams.get(principal.keyId) ?? 1) - 1;
            if (left > 0) streams.set(principal.keyId, left);
            else streams.delete(principal.keyId);
            try {
              controller.close();
            } catch {
              // Already cancelled by the client.
            }
          };

          write(sseHello());
          // Events committed between the first read and the subscription.
          void read();
        },
        cancel() {
          cleanup();
        },
      },
      { highWaterMark: MAX_QUEUED_BYTES, size: (chunk) => chunk.byteLength },
    );
    request.signal.addEventListener('abort', () => cleanup(), { once: true });
    return new Response(stream, { status: 200, headers: SSE_HEADERS });
  });
}

export const OPTIONS = preflight;
