import { fetchLiveDiscordStatus, jsonResponse } from '../_shared/discordStatus.js';

/**
 * GET /status
 * Root-level Cloudflare Pages endpoint returning live JSON status for Discord user 1097946900147212428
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

