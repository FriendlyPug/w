import { fetchLiveDiscordStatus, saveBotPushedSnapshot, jsonResponse } from '../../_shared/discordStatus.js';

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Secret'
    }
  });
}

/**
 * GET /api/status
 * Cloudflare Pages API Endpoint returning live JSON status for Discord user 1097946900147212428
 */
export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const userId = url.searchParams.get('userId') || env.MONITORED_USER_ID || '1097946900147212428';

  try {
    const data = await fetchLiveDiscordStatus(userId, env);
    return jsonResponse(data, 200);
  } catch (err) {
    return jsonResponse({
      success: false,
      cloudflarePages: true,
      monitoredUserId: userId,
      error: err.message
    }, 500);
  }
}

/**
 * POST /api/status
 * Receives real-time Gateway presence updates pushed directly from the Discord Bot
 */
export async function onRequestPost(context) {
  const { request, env } = context;
  const configuredSecret = env.CF_API_SECRET || env.KOMERZA_WEBHOOK_SECRET || '';

  if (configuredSecret) {
    const incomingSecret = request.headers.get('x-api-secret') || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (incomingSecret !== configuredSecret) {
      return jsonResponse({ success: false, error: 'Unauthorized push secret' }, 401);
    }
  }

  try {
    const body = await request.json();
    const userId = body?.monitoredUserId || body?.user?.id || env.MONITORED_USER_ID || '1097946900147212428';
    const saved = await saveBotPushedSnapshot(userId, body, env);
    return jsonResponse({
      success: true,
      cloudflarePages: true,
      monitoredUserId: userId,
      updatedAt: new Date(saved.pushedAt).toISOString()
    }, 200);
  } catch (err) {
    return jsonResponse({ success: false, error: err.message }, 400);
  }
}

