const DEFAULT_USER_ID = '1097946900147212428';

const STATUS_LABELS = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do Not Disturb',
  offline: 'Offline',
  invisible: 'Offline'
};

const ACTIVITY_TYPE_NAMES = {
  0: 'Playing',
  1: 'Streaming',
  2: 'Listening',
  3: 'Watching',
  4: 'Custom Status',
  5: 'Competing'
};

// In-memory isolate cache for ultra-fast access across requests on the same Cloudflare edge node
const memoryStore = new Map();

/**
 * Save a live presence snapshot pushed from the Discord Bot into Memory, Cache API, and optional KV
 */
export async function saveBotPushedSnapshot(userId, snapshot, env) {
  const targetId = String(userId || snapshot?.monitoredUserId || DEFAULT_USER_ID).trim();
  const entry = {
    ...snapshot,
    monitoredUserId: targetId,
    pushedAt: Date.now()
  };

  // 1. Save in isolate memory
  memoryStore.set(targetId, entry);

  // 2. Save in Cloudflare KV if STATUS_KV namespace is bound in Pages settings
  if (env && env.STATUS_KV && typeof env.STATUS_KV.put === 'function') {
    try {
      await env.STATUS_KV.put(`status:${targetId}`, JSON.stringify(entry), { expirationTtl: 3600 });
    } catch (e) {
      // Ignore KV write error
    }
  }

  // 3. Save in Cloudflare Edge Cache API
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      const cacheKey = new Request(`https://komerza-status-cache.internal/status/${targetId}`, { method: 'GET' });
      const cacheRes = new Response(JSON.stringify(entry), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'max-age=300'
        }
      });
      await caches.default.put(cacheKey, cacheRes);
    }
  } catch (e) {
    // Ignore Cache API write error
  }

  return entry;
}

/**
 * Retrieve the latest bot-pushed snapshot from Memory, KV, or Edge Cache API
 */
export async function getBotPushedSnapshot(userId, env) {
  const targetId = String(userId || DEFAULT_USER_ID).trim();

  // 1. Check isolate memory (if fresh within 60s)
  const mem = memoryStore.get(targetId);
  if (mem && Date.now() - (mem.pushedAt || 0) < 60000) {
    return mem;
  }

  // 2. Check Cloudflare KV if bound
  if (env && env.STATUS_KV && typeof env.STATUS_KV.get === 'function') {
    try {
      const kvData = await env.STATUS_KV.get(`status:${targetId}`, { type: 'json' });
      if (kvData) {
        memoryStore.set(targetId, kvData);
        return kvData;
      }
    } catch (e) {
      // Ignore KV read error
    }
  }

  // 3. Check Cloudflare Edge Cache API
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      const cacheKey = new Request(`https://komerza-status-cache.internal/status/${targetId}`, { method: 'GET' });
      const cachedRes = await caches.default.match(cacheKey);
      if (cachedRes) {
        const cachedData = await cachedRes.json();
        memoryStore.set(targetId, cachedData);
        return cachedData;
      }
    }
  } catch (e) {
    // Ignore Cache API read error
  }

  return mem || null;
}

/**
 * Build live JSON status for Discord user on Cloudflare Pages
 */
export async function fetchLiveDiscordStatus(userId, env = {}) {
  const targetId = String(userId || env.MONITORED_USER_ID || DEFAULT_USER_ID).trim();

  // 1. If BOT_API_URL is configured in Cloudflare Pages env, try proxying live from the Bot server first
  if (env.BOT_API_URL) {
    try {
      const botBase = String(env.BOT_API_URL).replace(/\/$/, '');
      const res = await fetch(`${botBase}/api/status/${targetId}`, {
        headers: { Accept: 'application/json' },
        cf: { cacheTtl: 0 }
      });
      if (res.ok) {
        const botJson = await res.json();
        if (botJson && botJson.success) {
          return {
            ...botJson,
            cloudflarePages: true
          };
        }
      }
    } catch (e) {
      // Fall through to edge resolution
    }
  }

  // 2. Check if the Discord Bot recently pushed a live Gateway snapshot to this Cloudflare Pages deployment
  const pushedSnapshot = await getBotPushedSnapshot(targetId, env);
  if (pushedSnapshot && Date.now() - (pushedSnapshot.pushedAt || 0) < 45000) {
    return {
      ...pushedSnapshot,
      cloudflarePages: true,
      lastUpdated: new Date().toISOString()
    };
  }

  // 3. Fetch live user profile & presence directly from Cloudflare Edge (Discord REST API + Lanyard live presence)
  const [discordRestUser, lanyardData] = await Promise.all([
    fetchDiscordRestUser(targetId, env.DISCORD_TOKEN),
    fetchLanyardPresence(targetId)
  ]);

  let rawStatus = lanyardData?.discord_status || pushedSnapshot?.status || 'offline';
  let activeOn = pushedSnapshot?.activeOn || {
    desktop: lanyardData?.active_on_discord_desktop ? rawStatus : 'offline',
    mobile: lanyardData?.active_on_discord_mobile ? rawStatus : 'offline',
    web: lanyardData?.active_on_discord_web ? rawStatus : 'offline',
    platforms: []
  };

  if (lanyardData) {
    const platforms = [];
    if (lanyardData.active_on_discord_desktop) platforms.push('desktop');
    if (lanyardData.active_on_discord_mobile) platforms.push('mobile');
    if (lanyardData.active_on_discord_web) platforms.push('web');
    activeOn.platforms = platforms;
  }

  const rawActivities = lanyardData?.activities || pushedSnapshot?.activities || [];
  const { customStatus, spotify, formattedActivities } = formatActivities(rawActivities, lanyardData?.spotify || pushedSnapshot?.spotify);
  const userPayload = formatUser(targetId, discordRestUser || lanyardData?.discord_user || pushedSnapshot?.user);

  const normalizedStatus = rawStatus === 'invisible' ? 'offline' : rawStatus;
  const isOnline = normalizedStatus === 'online' || normalizedStatus === 'idle' || normalizedStatus === 'dnd';

  let dataSource = 'cloudflare_edge';
  if (lanyardData) dataSource = 'cloudflare_edge+discord_gateway';
  else if (pushedSnapshot) dataSource = 'cloudflare_edge+bot_sync';
  else if (discordRestUser) dataSource = 'cloudflare_edge+discord_rest';

  return {
    success: true,
    live: true,
    cloudflarePages: true,
    source: dataSource,
    monitoredUserId: targetId,
    status: normalizedStatus,
    statusLabel: STATUS_LABELS[normalizedStatus] || 'Offline',
    isOnline,
    activeOn,
    customStatus: customStatus || pushedSnapshot?.customStatus || null,
    spotify: spotify || null,
    activities: formattedActivities,
    user: userPayload,
    mutualGuildsCount: pushedSnapshot?.mutualGuildsCount || 0,
    guilds: pushedSnapshot?.guilds || [],
    lastStatusChange: pushedSnapshot?.lastStatusChange || new Date().toISOString(),
    lastUpdated: new Date().toISOString(),
    endpoints: {
      self: `/api/status/${targetId}`,
      default: '/api/status',
      liveStreamSSE: `/api/status/stream?userId=${targetId}`
    }
  };
}

async function fetchDiscordRestUser(userId, botToken) {
  if (!botToken) return null;
  try {
    const res = await fetch(`https://discord.com/api/v10/users/${userId}`, {
      headers: {
        Authorization: `Bot ${botToken}`
      }
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (e) {
    // Ignore error
  }
  return null;
}

async function fetchLanyardPresence(userId) {
  try {
    const res = await fetch(`https://api.lanyard.rest/v1/users/${userId}`, {
      cf: { cacheTtl: 0 }
    });
    if (res.ok) {
      const json = await res.json();
      if (json && json.success && json.data) {
        return json.data;
      }
    }
  } catch (e) {
    // Ignore error
  }
  return null;
}

function formatUser(userId, userObj) {
  let createdTimestamp = null;
  let createdAt = null;
  try {
    if (/^\d{17,20}$/.test(String(userId))) {
      createdTimestamp = Number((BigInt(userId) >> 22n) + 1420070400000n);
      createdAt = new Date(createdTimestamp).toISOString();
    }
  } catch {}

  if (!userObj) {
    return {
      id: userId,
      username: null,
      globalName: null,
      displayName: null,
      tag: null,
      discriminator: '0',
      bot: false,
      avatar: null,
      avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
      banner: null,
      bannerUrl: null,
      accentColor: null,
      createdAt,
      createdTimestamp
    };
  }

  // If already formatted by the bot
  if (userObj.avatarUrl) {
    return {
      ...userObj,
      createdAt: userObj.createdAt || createdAt,
      createdTimestamp: userObj.createdTimestamp || createdTimestamp
    };
  }

  const isAnimated = userObj.avatar && String(userObj.avatar).startsWith('a_');
  const avatarUrl = userObj.avatar
    ? `https://cdn.discordapp.com/avatars/${userId}/${userObj.avatar}.${isAnimated ? 'gif' : 'png'}?size=512`
    : 'https://cdn.discordapp.com/embed/avatars/0.png';

  const isBannerAnimated = userObj.banner && String(userObj.banner).startsWith('a_');
  const bannerUrl = userObj.banner
    ? `https://cdn.discordapp.com/banners/${userId}/${userObj.banner}.${isBannerAnimated ? 'gif' : 'png'}?size=1024`
    : null;

  const accentColor = typeof userObj.accent_color === 'number'
    ? `#${userObj.accent_color.toString(16).padStart(6, '0')}`
    : (userObj.accentColor || null);

  return {
    id: userId,
    username: userObj.username || null,
    globalName: userObj.global_name || userObj.globalName || userObj.display_name || userObj.username || null,
    displayName: userObj.display_name || userObj.displayName || userObj.global_name || userObj.username || null,
    tag: userObj.discriminator && userObj.discriminator !== '0'
      ? `${userObj.username}#${userObj.discriminator}`
      : (userObj.username || userId),
    discriminator: userObj.discriminator || '0',
    bot: Boolean(userObj.bot),
    avatar: userObj.avatar || null,
    avatarUrl,
    banner: userObj.banner || null,
    bannerUrl,
    accentColor,
    createdAt,
    createdTimestamp
  };
}

function formatActivities(rawActivities = [], rawSpotify = null) {
  let customStatus = null;
  let spotify = null;
  const formattedActivities = [];

  for (const act of rawActivities) {
    const typeNum = typeof act.type === 'number' ? act.type : 0;
    const typeName = act.typeName || ACTIVITY_TYPE_NAMES[typeNum] || 'Playing';

    if (typeNum === 4 || act.id === 'custom') {
      let emojiObj = null;
      if (act.emoji) {
        const emojiId = act.emoji.id || null;
        const animated = Boolean(act.emoji.animated);
        emojiObj = {
          name: act.emoji.name || null,
          id: emojiId,
          animated,
          url: act.emoji.url || (emojiId ? `https://cdn.discordapp.com/emojis/${emojiId}.${animated ? 'gif' : 'png'}?size=64` : null)
        };
      }
      customStatus = {
        text: act.state || null,
        emoji: emojiObj
      };
    }

    formattedActivities.push({
      name: act.name,
      type: typeNum,
      typeName,
      details: act.details || null,
      state: act.state || null,
      url: act.url || null,
      applicationId: act.applicationId || act.application_id || null,
      timestamps: act.timestamps || null,
      assets: act.assets || null,
      createdAt: act.createdAt || (act.created_at ? new Date(act.created_at).toISOString() : null)
    });
  }

  if (rawSpotify) {
    if (rawSpotify.isListening !== undefined) {
      spotify = rawSpotify;
    } else {
      spotify = {
        isListening: true,
        song: rawSpotify.song || null,
        artist: rawSpotify.artist || null,
        album: rawSpotify.album || null,
        albumArtUrl: rawSpotify.album_art_url || null,
        trackId: rawSpotify.track_id || null,
        trackUrl: rawSpotify.track_id ? `https://open.spotify.com/track/${rawSpotify.track_id}` : null,
        timestamps: {
          start: rawSpotify.timestamps?.start ? new Date(rawSpotify.timestamps.start).toISOString() : null,
          end: rawSpotify.timestamps?.end ? new Date(rawSpotify.timestamps.end).toISOString() : null
        }
      };
    }
  }

  return { customStatus, spotify, formattedActivities };
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Secret',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
    }
  });
}

