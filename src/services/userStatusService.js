const { ActivityType } = require('discord.js');
const EventEmitter = require('events');
const config = require('../../config');

const ACTIVITY_TYPE_NAMES = {
  [ActivityType.Playing]: 'Playing',
  [ActivityType.Streaming]: 'Streaming',
  [ActivityType.Listening]: 'Listening',
  [ActivityType.Watching]: 'Watching',
  [ActivityType.Custom]: 'Custom Status',
  [ActivityType.Competing]: 'Competing'
};

const STATUS_LABELS = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do Not Disturb',
  offline: 'Offline',
  invisible: 'Offline'
};

class UserStatusService extends EventEmitter {
  constructor() {
    super();
    this.discordClient = null;
    this.targetUserId = config.MONITORED_USER_ID || '1097946900147212428';
    this.intervalId = null;
    this.isMonitoring = false;

    // Live cache by userId
    this.statusCache = new Map();
    // Track last forced REST user profile fetch per userId to respect rate limits
    this.lastProfileFetch = new Map();
    // Active SSE clients for live streaming
    this.sseClients = new Set();
  }

  /**
   * Start live monitoring for the target Discord user
   * @param {import('discord.js').Client} discordClient
   */
  start(discordClient) {
    this.discordClient = discordClient;
    if (this.isMonitoring) return;
    this.isMonitoring = true;

    const refreshSeconds = Math.max(5, config.USER_STATUS_REFRESH_SECONDS || 15);
    console.log(`[User Status Monitor] Tracking Discord user ${this.targetUserId} (live gateway events + ${refreshSeconds}s refresh)`);

    // Initial check right after startup
    this.refreshUserStatus(this.targetUserId, true).catch(err => {
      console.error(`[User Status Monitor] Initial check error for ${this.targetUserId}:`, err.message);
    });

    // Periodic refresh loop to keep timestamps/activities fresh and broadcast live updates
    this.intervalId = setInterval(() => {
      this.refreshUserStatus(this.targetUserId, false).catch(err => {
        console.error(`[User Status Monitor] Periodic check error for ${this.targetUserId}:`, err.message);
      });
    }, refreshSeconds * 1000);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isMonitoring = false;
  }

  /**
   * Handle real-time Discord PresenceUpdate gateway events
   * @param {import('discord.js').Presence | null} oldPresence
   * @param {import('discord.js').Presence} newPresence
   */
  async handlePresenceUpdate(oldPresence, newPresence) {
    const userId = newPresence?.userId || oldPresence?.userId;
    if (!userId) return;

    // Always update if it's our primary monitored user or a user already in cache
    if (userId === this.targetUserId || this.statusCache.has(userId)) {
      const snapshot = await this.buildUserStatusSnapshot(userId, false, newPresence);
      const prev = this.statusCache.get(userId);

      if (prev && prev.status !== snapshot.status) {
        snapshot.lastStatusChange = new Date().toISOString();
        console.log(`[User Status Monitor] User ${snapshot.user?.tag || userId} status changed: ${prev.status} -> ${snapshot.status}`);
      } else if (prev?.lastStatusChange) {
        snapshot.lastStatusChange = prev.lastStatusChange;
      }

      this.statusCache.set(userId, snapshot);
      this.emit('update', snapshot);
      this.broadcastSSE(snapshot);
      this.pushToCloudflarePages(snapshot).catch(() => {});
    }
  }

  /**
   * Force or background refresh a user's status
   * @param {string} userId
   * @param {boolean} forceRestFetch
   */
  async refreshUserStatus(userId = this.targetUserId, forceRestFetch = false) {
    const snapshot = await this.buildUserStatusSnapshot(userId, forceRestFetch);
    const prev = this.statusCache.get(userId);

    if (prev && prev.status !== snapshot.status) {
      snapshot.lastStatusChange = new Date().toISOString();
    } else if (prev?.lastStatusChange) {
      snapshot.lastStatusChange = prev.lastStatusChange;
    }

    this.statusCache.set(userId, snapshot);
    this.emit('update', snapshot);
    this.broadcastSSE(snapshot);
    this.pushToCloudflarePages(snapshot).catch(() => {});
    return snapshot;
  }

  /**
   * Push live Discord Gateway status snapshot to Cloudflare Pages API (/api/status)
   */
  async pushToCloudflarePages(snapshot) {
    const cfUrl = (config.CLOUDFLARE_PAGES_URL || '').trim();
    if (!cfUrl || !snapshot) return;

    const endpoint = cfUrl.endsWith('/api/status')
      ? cfUrl
      : `${cfUrl.replace(/\/$/, '')}/api/status`;

    const headers = {
      'Content-Type': 'application/json'
    };
    if (config.CF_API_SECRET) {
      headers['x-api-secret'] = config.CF_API_SECRET;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(snapshot),
        signal: controller.signal
      }).finally(() => clearTimeout(timeoutId));
    } catch (err) {
      // Ignore transient network errors when pushing to Cloudflare Pages
    }
  }

  /**
   * Get the latest status snapshot for a user (live)
   * @param {string} userId
   * @param {boolean} refreshNow
   */
  async getUserStatus(userId = this.targetUserId, refreshNow = true) {
    const targetId = String(userId || this.targetUserId).trim();
    if (refreshNow || !this.statusCache.has(targetId)) {
      return await this.refreshUserStatus(targetId, false);
    }
    return this.statusCache.get(targetId);
  }

  /**
   * Build the full JSON status payload for a Discord user
   * @param {string} userId
   * @param {boolean} forceProfileFetch
   * @param {import('discord.js').Presence | null} explicitPresence
   */
  async buildUserStatusSnapshot(userId, forceProfileFetch = false, explicitPresence = null) {
    const now = Date.now();
    const prevSnapshot = this.statusCache.get(userId);
    let discordUser = null;
    let presence = explicitPresence || null;
    const mutualGuilds = [];
    let displayName = null;

    if (this.discordClient && this.discordClient.isReady()) {
      // 1. Fetch User object (with rate-limit friendly caching for forced profile banner/accent fetch)
      const lastFetch = this.lastProfileFetch.get(userId) || 0;
      const shouldForceRest = forceProfileFetch || (now - lastFetch > 30000);

      try {
        if (shouldForceRest) {
          discordUser = await this.discordClient.users.fetch(userId, { force: true });
          this.lastProfileFetch.set(userId, now);
        } else {
          discordUser = this.discordClient.users.cache.get(userId) || await this.discordClient.users.fetch(userId);
        }
      } catch (err) {
        discordUser = this.discordClient.users.cache.get(userId) || null;
      }

      // 2. Check all connected guilds for member & live presence
      for (const guild of this.discordClient.guilds.cache.values()) {
        try {
          let member = guild.members.cache.get(userId);
          if (!member) {
            member = await guild.members.fetch({ user: userId, withPresences: true }).catch(() => null);
          }

          const guildPresence = guild.presences?.cache?.get(userId) || member?.presence || null;
          if (guildPresence && !presence) {
            presence = guildPresence;
          }

          if (member) {
            if (!displayName) {
              displayName = member.displayName;
            }
            if (!discordUser && member.user) {
              discordUser = member.user;
            }
            mutualGuilds.push({
              guildId: guild.id,
              guildName: guild.name,
              nickname: member.nickname || null,
              displayName: member.displayName,
              joinedAt: member.joinedAt ? member.joinedAt.toISOString() : null,
              boostingSince: member.premiumSince ? member.premiumSince.toISOString() : null,
              roles: member.roles.cache
                .filter(r => r.id !== guild.id)
                .map(r => ({
                  id: r.id,
                  name: r.name,
                  color: r.hexColor
                }))
            });
          }
        } catch (guildErr) {
          // Ignore individual guild lookup error
        }
      }
    }

    // 2b. If Discord Gateway client isn't ready yet, fetch user profile directly via Discord REST API using Bot Token
    let restUser = null;
    if (!discordUser && config.DISCORD_TOKEN) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4000);
        const userRes = await fetch(`https://discord.com/api/v10/users/${userId}`, {
          headers: {
            Authorization: `Bot ${config.DISCORD_TOKEN}`
          },
          signal: controller.signal
        }).finally(() => clearTimeout(timeoutId));

        if (userRes.ok) {
          restUser = await userRes.json();
        }
      } catch (e) {
        // Ignore REST fallback error
      }
    }

    // 3. Extract status and activities from Discord Gateway presence
    let rawStatus = presence?.status || 'offline';
    let clientStatus = presence?.clientStatus || {};
    let rawActivities = presence?.activities || [];
    let dataSource = presence ? 'discord_gateway' : ((discordUser || restUser) ? 'discord_rest' : 'unavailable');

    // 4. Optional fallback: If no presence found from mutual guilds (e.g. user not in mutual server or Presence Intent not enabled), check Lanyard API if available
    let lanyardData = null;
    if (!presence) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);
        const lanyardRes = await fetch(`https://api.lanyard.rest/v1/users/${userId}`, {
          signal: controller.signal
        }).finally(() => clearTimeout(timeoutId));

        if (lanyardRes.ok) {
          const json = await lanyardRes.json();
          if (json && json.success && json.data) {
            lanyardData = json.data;
            rawStatus = lanyardData.discord_status || rawStatus;
            clientStatus = {
              desktop: lanyardData.active_on_discord_desktop ? rawStatus : undefined,
              mobile: lanyardData.active_on_discord_mobile ? rawStatus : undefined,
              web: lanyardData.active_on_discord_web ? rawStatus : undefined
            };
            if (Array.isArray(lanyardData.activities)) {
              rawActivities = lanyardData.activities;
            }
            dataSource = 'lanyard_fallback';
          }
        }
      } catch (e) {
        // Ignore Lanyard fallback errors
      }
    }

    // Format user profile details
    const userPayload = this.formatUserObject(userId, discordUser, displayName, restUser || lanyardData?.discord_user);

    // Format client platforms
    const activePlatforms = Object.keys(clientStatus).filter(k => Boolean(clientStatus[k]));
    const activeOn = {
      desktop: clientStatus.desktop || 'offline',
      mobile: clientStatus.mobile || 'offline',
      web: clientStatus.web || 'offline',
      platforms: activePlatforms
    };

    // Format activities, custom status, and Spotify
    const { customStatus, spotify, formattedActivities } = this.formatActivities(rawActivities, lanyardData?.spotify);

    const normalizedStatus = rawStatus === 'invisible' ? 'offline' : rawStatus;
    const isOnline = normalizedStatus === 'online' || normalizedStatus === 'idle' || normalizedStatus === 'dnd';

    return {
      success: true,
      live: true,
      source: dataSource,
      monitoredUserId: userId,
      status: normalizedStatus,
      statusLabel: STATUS_LABELS[normalizedStatus] || 'Offline',
      isOnline,
      activeOn,
      customStatus,
      spotify,
      activities: formattedActivities,
      user: userPayload,
      mutualGuildsCount: mutualGuilds.length,
      guilds: mutualGuilds,
      lastStatusChange: prevSnapshot?.lastStatusChange || new Date().toISOString(),
      lastUpdated: new Date().toISOString(),
      endpoints: {
        self: `/api/status/${userId}`,
        default: '/api/status',
        liveStreamSSE: `/api/status/stream?userId=${userId}`
      }
    };
  }

  /**
   * Format Discord User object cleanly
   */
  formatUserObject(userId, discordUser, memberDisplayName, fallbackUser) {
    let createdTimestamp = null;
    let createdAt = null;
    try {
      if (/^\d{17,20}$/.test(String(userId))) {
        createdTimestamp = Number((BigInt(userId) >> 22n) + 1420070400000n);
        createdAt = new Date(createdTimestamp).toISOString();
      }
    } catch {}

    if (discordUser) {
      const avatarUrl = discordUser.displayAvatarURL
        ? discordUser.displayAvatarURL({ size: 512, extension: discordUser.avatar?.startsWith('a_') ? 'gif' : 'png' })
        : null;
      const bannerUrl = discordUser.bannerURL
        ? discordUser.bannerURL({ size: 1024 })
        : null;

      return {
        id: discordUser.id,
        username: discordUser.username,
        globalName: discordUser.globalName || discordUser.username,
        displayName: memberDisplayName || discordUser.globalName || discordUser.username,
        tag: discordUser.tag,
        discriminator: discordUser.discriminator || '0',
        bot: Boolean(discordUser.bot),
        avatar: discordUser.avatar || null,
        avatarUrl,
        banner: discordUser.banner || null,
        bannerUrl,
        accentColor: discordUser.hexAccentColor || null,
        createdAt: discordUser.createdAt ? discordUser.createdAt.toISOString() : createdAt,
        createdTimestamp: discordUser.createdTimestamp || createdTimestamp
      };
    }

    if (fallbackUser) {
      const isAnimated = fallbackUser.avatar && String(fallbackUser.avatar).startsWith('a_');
      const ext = isAnimated ? 'gif' : 'png';
      const avatarUrl = fallbackUser.avatar
        ? `https://cdn.discordapp.com/avatars/${userId}/${fallbackUser.avatar}.${ext}?size=512`
        : `https://cdn.discordapp.com/embed/avatars/0.png`;
      const isBannerAnimated = fallbackUser.banner && String(fallbackUser.banner).startsWith('a_');
      const bannerUrl = fallbackUser.banner
        ? `https://cdn.discordapp.com/banners/${userId}/${fallbackUser.banner}.${isBannerAnimated ? 'gif' : 'png'}?size=1024`
        : null;
      const accentColor = typeof fallbackUser.accent_color === 'number'
        ? `#${fallbackUser.accent_color.toString(16).padStart(6, '0')}`
        : null;

      return {
        id: userId,
        username: fallbackUser.username || 'Unknown',
        globalName: fallbackUser.global_name || fallbackUser.display_name || fallbackUser.username || 'Unknown',
        displayName: memberDisplayName || fallbackUser.display_name || fallbackUser.global_name || fallbackUser.username || 'Unknown',
        tag: fallbackUser.discriminator && fallbackUser.discriminator !== '0'
          ? `${fallbackUser.username}#${fallbackUser.discriminator}`
          : (fallbackUser.username || userId),
        discriminator: fallbackUser.discriminator || '0',
        bot: Boolean(fallbackUser.bot),
        avatar: fallbackUser.avatar || null,
        avatarUrl,
        banner: fallbackUser.banner || null,
        bannerUrl,
        accentColor,
        createdAt,
        createdTimestamp
      };
    }

    return {
      id: userId,
      username: null,
      globalName: null,
      displayName: null,
      tag: null,
      discriminator: null,
      bot: false,
      avatar: null,
      avatarUrl: `https://cdn.discordapp.com/embed/avatars/0.png`,
      banner: null,
      bannerUrl: null,
      accentColor: null,
      createdAt,
      createdTimestamp
    };
  }

  /**
   * Format custom status, Spotify activity, and rich presence activities
   */
  formatActivities(rawActivities = [], lanyardSpotify = null) {
    let customStatus = null;
    let spotify = null;
    const formattedActivities = [];

    for (const act of rawActivities) {
      const typeNum = typeof act.type === 'number' ? act.type : 0;
      const typeName = ACTIVITY_TYPE_NAMES[typeNum] || 'Playing';

      // Check for Custom Status (type 4)
      if (typeNum === ActivityType.Custom || act.id === 'custom') {
        let emojiObj = null;
        if (act.emoji) {
          const emojiId = act.emoji.id || null;
          const animated = Boolean(act.emoji.animated);
          emojiObj = {
            name: act.emoji.name || null,
            id: emojiId,
            animated,
            url: emojiId
              ? `https://cdn.discordapp.com/emojis/${emojiId}.${animated ? 'gif' : 'png'}?size=64`
              : null
          };
        }
        customStatus = {
          text: act.state || null,
          emoji: emojiObj
        };
      }

      // Check for Spotify (type 2 Listening + name 'Spotify' or id 'spotify:1')
      if ((typeNum === ActivityType.Listening && act.name === 'Spotify') || act.id === 'spotify:1') {
        const syncId = act.syncId || act.sync_id || null;
        const largeImage = act.assets?.largeImage || act.assets?.large_image || null;
        let albumArtUrl = null;
        if (act.assets?.largeImageURL && typeof act.assets.largeImageURL === 'function') {
          albumArtUrl = act.assets.largeImageURL();
        } else if (largeImage && String(largeImage).startsWith('spotify:')) {
          albumArtUrl = `https://i.scdn.co/image/${String(largeImage).replace('spotify:', '')}`;
        }

        spotify = {
          isListening: true,
          song: act.details || null,
          artist: act.state ? String(act.state).replace(/;/g, ', ') : null,
          album: act.assets?.largeText || act.assets?.large_text || null,
          albumArtUrl,
          trackId: syncId,
          trackUrl: syncId ? `https://open.spotify.com/track/${syncId}` : null,
          timestamps: {
            start: act.timestamps?.start
              ? (act.timestamps.start instanceof Date ? act.timestamps.start.toISOString() : new Date(act.timestamps.start).toISOString())
              : null,
            end: act.timestamps?.end
              ? (act.timestamps.end instanceof Date ? act.timestamps.end.toISOString() : new Date(act.timestamps.end).toISOString())
              : null
          }
        };
      }

      // Extract asset URLs if available
      let largeImageUrl = null;
      let smallImageUrl = null;
      if (act.assets) {
        if (typeof act.assets.largeImageURL === 'function') {
          largeImageUrl = act.assets.largeImageURL();
        }
        if (typeof act.assets.smallImageURL === 'function') {
          smallImageUrl = act.assets.smallImageURL();
        }
      }

      formattedActivities.push({
        name: act.name,
        type: typeNum,
        typeName,
        details: act.details || null,
        state: act.state || null,
        url: act.url || null,
        applicationId: act.applicationId || act.application_id || null,
        timestamps: act.timestamps
          ? {
              start: act.timestamps.start
                ? (act.timestamps.start instanceof Date ? act.timestamps.start.toISOString() : new Date(act.timestamps.start).toISOString())
                : null,
              end: act.timestamps.end
                ? (act.timestamps.end instanceof Date ? act.timestamps.end.toISOString() : new Date(act.timestamps.end).toISOString())
                : null
            }
          : null,
        assets: act.assets
          ? {
              largeText: act.assets.largeText || act.assets.large_text || null,
              smallText: act.assets.smallText || act.assets.small_text || null,
              largeImage: act.assets.largeImage || act.assets.large_image || null,
              smallImage: act.assets.smallImage || act.assets.small_image || null,
              largeImageUrl,
              smallImageUrl
            }
          : null,
        createdAt: act.createdTimestamp
          ? new Date(act.createdTimestamp).toISOString()
          : (act.created_at ? new Date(act.created_at).toISOString() : null)
      });
    }

    if (!spotify && lanyardSpotify) {
      spotify = {
        isListening: true,
        song: lanyardSpotify.song || null,
        artist: lanyardSpotify.artist || null,
        album: lanyardSpotify.album || null,
        albumArtUrl: lanyardSpotify.album_art_url || null,
        trackId: lanyardSpotify.track_id || null,
        trackUrl: lanyardSpotify.track_id ? `https://open.spotify.com/track/${lanyardSpotify.track_id}` : null,
        timestamps: {
          start: lanyardSpotify.timestamps?.start ? new Date(lanyardSpotify.timestamps.start).toISOString() : null,
          end: lanyardSpotify.timestamps?.end ? new Date(lanyardSpotify.timestamps.end).toISOString() : null
        }
      };
    }

    return {
      customStatus,
      spotify,
      formattedActivities
    };
  }

  /**
   * Register a Server-Sent Events (SSE) response stream for real-time live updates
   */
  addSSEClient(res, userId = this.targetUserId) {
    const clientEntry = { res, userId: String(userId || this.targetUserId).trim() };
    this.sseClients.add(clientEntry);

    res.on('close', () => {
      this.sseClients.delete(clientEntry);
    });

    return clientEntry;
  }

  /**
   * Broadcast updated snapshot to all connected SSE clients watching this userId
   */
  broadcastSSE(snapshot) {
    if (!snapshot || this.sseClients.size === 0) return;
    const payload = `data: ${JSON.stringify(snapshot)}\n\n`;

    for (const client of this.sseClients) {
      if (client.userId === snapshot.monitoredUserId) {
        try {
          client.res.write(payload);
        } catch (err) {
          this.sseClients.delete(client);
        }
      }
    }
  }
}

module.exports = new UserStatusService();
