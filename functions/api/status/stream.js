import { fetchLiveDiscordStatus } from '../../_shared/discordStatus.js';

/**
 * GET /api/status/stream
 * Cloudflare Pages Server-Sent Events (SSE) endpoint that streams live JSON updates
 */
export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const userId = url.searchParams.get('userId') || env.MONITORED_USER_ID || '1097946900147212428';
  const encoder = new TextEncoder();

  let timerId = null;

  const stream = new ReadableStream({
    async start(controller) {
      const sendSnapshot = async () => {
        try {
          const snapshot = await fetchLiveDiscordStatus(userId, env);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(snapshot)}\n\n`));
        } catch (err) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ success: false, error: err.message })}\n\n`));
        }
      };

      // Push initial snapshot immediately
      await sendSnapshot();

      // Push live updates every 5 seconds while stream is open
      timerId = setInterval(sendSnapshot, 5000);

      request.signal.addEventListener('abort', () => {
        if (timerId) clearInterval(timerId);
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      if (timerId) clearInterval(timerId);
    }
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    }
  });
}

