import { fetchLiveDiscordStatus, jsonResponse } from '../../_shared/discordStatus.js';

/**
 * GET /api/status/:userId
 * Cloudflare Pages dynamic route for checking a specific Discord user ID (e.g. /api/status/1097946900147212428)
 */
export async function onRequestGet(context) {
  const { params, env } = context;
  const userId = params.userId || env.MONITORED_USER_ID || '1097946900147212428';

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

