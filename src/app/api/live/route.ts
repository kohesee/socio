/**
 * Live pipeline activity, as server-sent events.
 *
 * Replaces the Supabase Realtime subscription. A trigger on
 * stream_processing_log calls pg_notify('live_stream', 'stream_id:<uuid>') for
 * each new row (see the streaming migration); this handler LISTENs on its own
 * connection and, for each notification, reads the row from v_live_stream as
 * the signed-in researcher and forwards it. Reading it under RLS rather than
 * sending the notification payload through is what keeps the policies in
 * charge of what each subscriber sees.
 *
 * Event-driven rather than polling for the reason the console always was: the
 * rate is bursty — nothing for twenty seconds, then six stages in one second.
 */

import { getCurrentUser } from "@/lib/auth";
import { asAccount, pool } from "@/lib/db";

/** A comment line every so often keeps proxies from closing an idle stream. */
const HEARTBEAT_MS = 25_000;

export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return new Response("Not signed in", { status: 401 });

  const reader = asAccount(user.authUserId);
  const listener = await pool().connect();
  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };

      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        listener.query("unlisten live_stream").catch(() => {}).finally(() => listener.release());
        try {
          controller.close();
        } catch {
          // Already closed by the client going away.
        }
      };

      listener.on("notification", async (message) => {
        const id = message.payload?.split(":")[1];
        if (!id) return;
        try {
          const row = await reader.one("select * from v_live_stream where stream_id = $1", [id]);
          if (row) send(`data: ${JSON.stringify(row)}\n\n`);
        } catch {
          // A row the researcher may not read, or a transient error: skip it.
          // The console is a live view of a log that is also queryable.
        }
      });
      listener.on("error", close);

      await listener.query("listen live_stream");
      // Tells the client the subscription is live, which the console shows.
      send(": connected\n\n");

      const heartbeat = setInterval(() => send(": heartbeat\n\n"), HEARTBEAT_MS);
      request.signal.addEventListener("abort", close);
    },
    cancel() {
      closed = true;
      listener.query("unlisten live_stream").catch(() => {}).finally(() => listener.release());
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
