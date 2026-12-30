const express = require('express');
const crypto = require('crypto');
const config = require('../../config');
const { isOwner, hasSupportRole } = require('../utils/permissions');
const komerzaClient = require('../api/komerzaClient');
const storageService = require('./storageService');
const supabaseVault = require('./supabaseVault');
const uptimeService = require('./uptimeService');
const stockService = require('./stockService');
const userStatusService = require('./userStatusService');
const { logEvent, getAuditLogs } = require('./auditService');
const { EmbedBuilder, ActivityType } = require('discord.js');

// In-memory active webpanel sessions (token -> session)
const sessions = new Map();
// Single-use OAuth2 CSRF states (state -> expiresAt)
const oauthStates = new Map();

// Clean expired sessions and OAuth states periodically (every 10 min)
setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions.entries()) {
    if (session.expiresAt && session.expiresAt < now) {
      sessions.delete(token);
    }
  }
  for (const [st, exp] of oauthStates.entries()) {
    if (exp < now) oauthStates.delete(st);
  }
}, 600000).unref();

/**
 * Helper to check if a user has Manage Guild (0x20) or Administrator (0x8) permissions from Discord OAuth2 guilds payload
 */
function hasManageGuildPerm(guildObj) {
  if (!guildObj) return false;
  if (guildObj.owner) return true;
  try {
    const perms = BigInt(guildObj.permissions || '0');
    return (perms & 0x8n) === 0x8n || (perms & 0x20n) === 0x20n;
  } catch {
    return false;
  }
}

/**
 * Creates Express Router for Web Panel APIs and Discord OAuth2
 * @param {import('discord.js').Client} discordClient
 */
function createWebpanelRouter(discordClient) {
  const router = express.Router();

  // Helper to parse cookies cleanly
  function parseCookie(req, name) {
    if (!req.headers.cookie) return null;
    const match = req.headers.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    return match ? decodeURIComponent(match[1]) : null;
  }

  // Helper to extract session from httpOnly Cookie or Authorization header ONLY (no query param tokens!)
  function getSession(req) {
    let token = null;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7).trim();
    }

    if (!token) {
      token = parseCookie(req, 'komerza_session');
    }

    if (!token) return null;

    const session = sessions.get(token);
    if (!session) return null;

    if (session.expiresAt && session.expiresAt < Date.now()) {
      sessions.delete(token);
      return null;
    }

    return session;
  }

  // Check if session can access/manage a given guildId store
  function canAccessGuildStore(session, guildId) {
    if (!session) return false;
    if (session.user.role === 'owner') return true;
    // Flagship default store is accessible to owner & support staff
    if (!guildId || guildId === 'default') {
      return session.user.role === 'support';
    }
    const manageable = session.user.manageableGuildIds || [];
    return manageable.includes(String(guildId));
  }

  // Middleware: Require authenticated Discord OAuth2 session
  function requireAuth(req, res, next) {
    const session = getSession(req);
    if (!session) {
      return res.status(401).json({ error: 'Unauthorized. Please sign in using Discord OAuth2.', code: 'UNAUTHORIZED' });
    }
    req.session = session;
    next();
  }

  // Middleware: Require Owner or Support (for bot-wide controls & flagship ops)
  function requireStaff(req, res, next) {
    const session = getSession(req);
    if (!session) {
      return res.status(401).json({ error: 'Unauthorized. Please sign in using Discord OAuth2.', code: 'UNAUTHORIZED' });
    }
    if (session.user.role !== 'owner' && session.user.role !== 'support') {
      return res.status(403).json({ error: 'Forbidden. Bot Owner or Support Staff access required.', code: 'FORBIDDEN_STAFF_REQUIRED' });
    }
    req.session = session;
    next();
  }

  // Middleware: Require Owner permissions specifically
  function requireOwner(req, res, next) {
    const session = getSession(req);
    if (!session) {
      return res.status(401).json({ error: 'Unauthorized. Please sign in using Discord OAuth2.', code: 'UNAUTHORIZED' });
    }
    if (session.user.role !== 'owner') {
      return res.status(403).json({ error: 'Forbidden. Owner permissions required for this action.', code: 'FORBIDDEN_OWNER_REQUIRED' });
    }
    req.session = session;
    next();
  }

  // -------------------------------------------------------------
  // AUTHENTICATION ROUTES (Strict Discord OAuth2 ONLY + CSRF state)
  // -------------------------------------------------------------

  /**
   * GET /api/auth/config
   * Public info needed by the frontend login page
   */
  router.get('/auth/config', (req, res) => {
    const callbackUrl = `${config.PANEL_URL.replace(/\/$/, '')}/api/auth/callback`;
    const hasSecret = Boolean(config.CLIENT_SECRET && config.CLIENT_SECRET.trim().length > 5);
    const botInviteUrl = config.CLIENT_ID
      ? `https://discord.com/oauth2/authorize?client_id=${config.CLIENT_ID}&permissions=271707216&scope=bot%20applications.commands`
      : null;

    res.json({
      appName: config.APP_NAME || 'KEYVAULT',
      clientId: config.CLIENT_ID || null,
      panelUrl: config.PANEL_URL,
      callbackUrl,
      hasSecret,
      oauthOnly: true,
      botInviteUrl,
      supabaseConfigured: supabaseVault.isConfigured(),
      storeName: 'elirakeys.xyz',
      developer: config.DEVELOPER_NAME || 'raeno'
    });
  });

  /**
   * GET /api/auth/login
   * Redirects user to Discord's OAuth2 authorization screen with CSRF state
   */
  router.get('/auth/login', (req, res) => {
    const callbackUrl = `${config.PANEL_URL.replace(/\/$/, '')}/api/auth/callback`;

    if (!config.CLIENT_ID) {
      return res.redirect('/login.html?error=missing_client_id');
    }
    if (!config.CLIENT_SECRET) {
      return res.redirect('/login.html?error=no_client_secret');
    }

    const stateToken = crypto.randomBytes(24).toString('hex');
    oauthStates.set(stateToken, Date.now() + 10 * 60 * 1000);

    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || config.PANEL_URL.startsWith('https://');
    res.cookie('komerza_oauth_state', stateToken, {
      maxAge: 10 * 60 * 1000,
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps
    });

    const discordUrl =
      `https://discord.com/oauth2/authorize?client_id=${config.CLIENT_ID}` +
      `&response_type=code&redirect_uri=${encodeURIComponent(callbackUrl)}` +
      `&scope=identify%20guilds&state=${encodeURIComponent(stateToken)}`;
    res.redirect(discordUrl);
  });

  /**
   * GET /api/auth/callback
   * Discord OAuth2 exchange with CSRF state check & multi-tenant guild discovery
   */
  router.get('/auth/callback', async (req, res) => {
    const { code, error, state } = req.query;

    if (error) {
      return res.redirect(`/login.html?error=${encodeURIComponent(error)}`);
    }

    if (!code) {
      return res.redirect('/login.html?error=missing_code');
    }

    if (!config.CLIENT_SECRET) {
      return res.redirect('/login.html?error=no_client_secret');
    }

    // Verify CSRF state token
    const cookieState = parseCookie(req, 'komerza_oauth_state');
    const validState = state && cookieState && state === cookieState && oauthStates.has(String(state));
    if (!validState) {
      logEvent('auth', 'oauth_csrf_blocked', 'Blocked OAuth2 callback with invalid or missing CSRF state');
      return res.redirect('/login.html?error=invalid_state&details=Session+verification+expired.+Please+try+signing+in+again.');
    }
    oauthStates.delete(String(state));
    res.clearCookie('komerza_oauth_state');

    const callbackUrl = `${config.PANEL_URL.replace(/\/$/, '')}/api/auth/callback`;

    try {
      // 1. Exchange authorization code for access token
      const tokenResponse = await fetch('https://discord.com/api/v10/oauth2/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          client_id: config.CLIENT_ID,
          client_secret: config.CLIENT_SECRET,
          grant_type: 'authorization_code',
          code: String(code),
          redirect_uri: callbackUrl
        })
      });

      const tokenData = await tokenResponse.json();

      if (!tokenResponse.ok || !tokenData.access_token) {
        console.error('[Webpanel Auth] Token exchange failed:', tokenData);
        return res.redirect(`/login.html?error=token_exchange_failed&details=${encodeURIComponent(tokenData.error_description || tokenData.error || 'Unknown error')}`);
      }

      // 2. Fetch authenticated user profile AND their Discord guilds from OAuth2
      const [userResponse, guildsResponse] = await Promise.all([
        fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` }
        }),
        fetch('https://discord.com/api/v10/users/@me/guilds', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` }
        })
      ]);

      if (!userResponse.ok) {
        return res.redirect('/login.html?error=failed_to_fetch_user');
      }

      const discordUser = await userResponse.json();
      const userId = discordUser.id;
      const oauthGuilds = guildsResponse.ok ? await guildsResponse.json() : [];

      const manageableGuilds = Array.isArray(oauthGuilds)
        ? oauthGuilds
            .filter(hasManageGuildPerm)
            .map(g => ({
              id: g.id,
              name: g.name,
              iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
              owner: Boolean(g.owner),
              botPresent: discordClient.guilds.cache.has(g.id)
            }))
        : [];
      const manageableGuildIds = manageableGuilds.map(g => g.id);

      // 3. Role Determination (Owner / Support / Multi-Tenant Store Host)
      let isOwnerUser = userId === config.OWNER_ID;
      let isSupportUser = false;

      for (const guild of discordClient.guilds.cache.values()) {
        if (guild.id === config.GUILD_ID && guild.ownerId === userId) {
          isOwnerUser = true;
        }
        try {
          const member = await guild.members.fetch(userId).catch(() => null);
          if (member && hasSupportRole(member)) {
            isSupportUser = true;
          }
        } catch {}
      }

      // Allow Bot Owner, Support Staff, OR any Discord user who manages at least one server to host their own store
      const isStoreHost = manageableGuilds.length > 0;
      if (!isOwnerUser && !isSupportUser && !isStoreHost) {
        logEvent('auth', 'access_denied', `Denied login attempt by ${discordUser.username} (${userId}): No manageable servers or staff role`, {
          userId,
          username: discordUser.username
        });
        return res.redirect(`/login.html?error=access_denied&user=${encodeURIComponent(discordUser.username)}&id=${userId}`);
      }

      // 4. Create authorized session (httpOnly cookie ONLY — never in URL)
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const role = isOwnerUser ? 'owner' : (isSupportUser ? 'support' : 'host');
      const roleLabel = isOwnerUser ? 'Bot Owner' : (isSupportUser ? 'Support Staff' : 'Store Host');

      const avatarUrl = discordUser.avatar
        ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png?size=128`
        : `https://cdn.discordapp.com/embed/avatars/${(BigInt(discordUser.id) >> 22n) % 6n}.png`;

      const sessionObj = {
        token: sessionToken,
        user: {
          id: discordUser.id,
          username: discordUser.username,
          globalName: discordUser.global_name || discordUser.username,
          avatar: discordUser.avatar,
          avatarUrl,
          role,
          roleLabel,
          manageableGuilds,
          manageableGuildIds
        },
        createdAt: Date.now(),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000 // 24 hours
      };

      sessions.set(sessionToken, sessionObj);

      logEvent('auth', 'login_success', `User ${discordUser.username} (${roleLabel}) signed in via Discord OAuth2`, {
        userId,
        role
      });

      const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || config.PANEL_URL.startsWith('https://');
      res.cookie('komerza_session', sessionToken, {
        maxAge: 24 * 60 * 60 * 1000,
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttps
      });

      return res.redirect('/');
    } catch (err) {
      console.error('[Webpanel Auth] Error during callback processing:', err);
      return res.redirect(`/login.html?error=auth_exception&details=${encodeURIComponent(err.message)}`);
    }
  });

  /**
   * GET /api/auth/me
   * Returns current authenticated user, role details, and manageable guilds
   */
  router.get('/auth/me', requireAuth, (req, res) => {
    const role = req.session.user.role;
    const isOwnerUser = role === 'owner';
    const isStaffUser = isOwnerUser || role === 'support';

    res.json({
      authenticated: true,
      user: req.session.user,
      permissions: {
        isOwner: isOwnerUser,
        isSupport: isStaffUser,
        isHost: role === 'host',
        canDeliver: true,
        canRefund: isOwnerUser || role === 'host',
        canAssignRoles: isOwnerUser,
        canSyncCommands: isStaffUser,
        canSendEmbeds: isStaffUser,
        canManageVault: true
      }
    });
  });

  /**
   * POST /api/auth/logout
   */
  router.post('/auth/logout', (req, res) => {
    const session = getSession(req);
    if (session) {
      sessions.delete(session.token);
      logEvent('auth', 'logout', `User ${session.user.username} signed out`);
    }
    res.clearCookie('komerza_session');
    res.json({ success: true, message: 'Logged out successfully' });
  });

  /**
   * GET /api/discord/manageable-guilds
   * Returns Discord servers the logged-in user can host a Komerza store on
   */
  router.get('/discord/manageable-guilds', requireAuth, (req, res) => {
    const userGuilds = req.session.user.manageableGuilds || [];
    const hydrated = userGuilds.map(g => {
      const botPresent = discordClient.guilds.cache.has(g.id);
      const savedStore = storageService.getGuildStore(g.id);
      return {
        ...g,
        botPresent,
        hasCustomStore: Boolean(savedStore?.isCustom),
        storeName: savedStore?.isCustom ? savedStore.storeName : null,
        webhookUrl: `${config.PANEL_URL.replace(/\/$/, '')}/webhook/${g.id}`
      };
    });
    res.json({
      guilds: hydrated,
      botInviteUrl: config.CLIENT_ID
        ? `https://discord.com/oauth2/authorize?client_id=${config.CLIENT_ID}&permissions=271707216&scope=bot%20applications.commands`
        : null
    });
  });

  // -------------------------------------------------------------
  // DASHBOARD STATS & METRICS
  // -------------------------------------------------------------

  /**
   * GET /api/stats
   * Comprehensive live statistics of bot, store, uptime, and database
   */
  router.get('/stats', requireAuth, async (req, res) => {
    const mem = process.memoryUsage();
    const dbStats = storageService.getDatabaseStats();
    const monitors = storageService.getLiveStockMonitors();

    // Bot stats
    const botStats = {
      online: discordClient.isReady(),
      tag: discordClient.user ? discordClient.user.tag : 'Connecting...',
      id: discordClient.user ? discordClient.user.id : config.CLIENT_ID,
      avatarUrl: discordClient.user?.displayAvatarURL({ size: 128 }) || config.BOT_LOGO_URL,
      wsPingMs: discordClient.ws.ping,
      uptimeSeconds: Math.floor(process.uptime()),
      guildsCount: discordClient.guilds.cache.size || 0,
      usersCount: Array.from(discordClient.guilds.cache.values()).reduce((acc, g) => acc + (g.memberCount || 0), 0),
      channelsCount: discordClient.channels.cache.size || 0,
      commandsCount: discordClient.commands ? discordClient.commands.size : 0,
      memoryRssMb: (mem.rss / (1024 * 1024)).toFixed(1),
      memoryHeapMb: (mem.heapUsed / (1024 * 1024)).toFixed(1),
      nodeVersion: process.version
    };

    // Store & Uptime status
    const uptimeStats = {
      targetUrl: config.UPTIME_TARGET_URL || 'https://elirakeys.xyz',
      state: uptimeService.lastState || 'unknown',
      lastStatus: uptimeService.lastStatus || 'Checking...',
      lastChecked: uptimeService.lastChecked || null,
      consecutiveFailures: uptimeService.consecutiveFailures || 0
    };

    res.json({
      bot: botStats,
      database: dbStats,
      liveMonitorsCount: monitors.length,
      uptime: uptimeStats,
      timestamp: new Date().toISOString()
    });
  });

  // -------------------------------------------------------------
  // GUILD & CHANNEL EXPLORER
  // -------------------------------------------------------------

  /**
   * GET /api/guilds
   */
  router.get('/guilds', requireAuth, (req, res) => {
    const list = Array.from(discordClient.guilds.cache.values()).map(g => ({
      id: g.id,
      name: g.name,
      iconUrl: g.iconURL ? (g.iconURL({ size: 128 }) || null) : null,
      memberCount: g.memberCount || 0,
      ownerId: g.ownerId,
      isPrimary: g.id === config.GUILD_ID
    }));
    res.json(list);
  });

  /**
   * GET /api/channels
   * Returns text-based channels that the bot can post in
   */
  router.get('/channels', requireAuth, (req, res) => {
    const guildId = req.query.guildId || config.GUILD_ID;
    let guild = guildId ? discordClient.guilds.cache.get(guildId) : null;
    if (!guild) {
      guild = discordClient.guilds.cache.first();
    }

    if (!guild) {
      return res.json([]);
    }

    const textChannels = guild.channels.cache
      .filter(c => c.isTextBased() && !c.isDMBased())
      .map(c => ({
        id: c.id,
        name: c.name,
        type: c.type,
        parentName: c.parent?.name || null,
        isWebhookChannel: c.id === config.WEBHOOK_CHANNEL_ID
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    res.json({
      guild: { id: guild.id, name: guild.name },
      channels: textChannels
    });
  });

  /**
   * GET /api/members
   * Search/list members in the primary guild
   */
  router.get('/members', requireAuth, async (req, res) => {
    const query = (req.query.q || '').toLowerCase();
    const guildId = req.query.guildId || config.GUILD_ID;
    const guild = discordClient.guilds.cache.get(guildId) || discordClient.guilds.cache.first();

    if (!guild) {
      return res.json([]);
    }

    try {
      let members = guild.members.cache;
      if (members.size < 50) {
        members = await guild.members.fetch({ limit: 100 }).catch(() => guild.members.cache);
      }

      const supportRoleId = config.SUPPORT_ROLE_ID;
      const customerRoleId = config.CUSTOMER_ROLE_ID;

      const results = [];
      for (const m of members.values()) {
        const username = m.user.username.toLowerCase();
        const displayName = m.displayName.toLowerCase();
        const id = m.id;

        if (query && !username.includes(query) && !displayName.includes(query) && !id.includes(query)) {
          continue;
        }

        const isOwnerUser = m.id === config.OWNER_ID || guild.ownerId === m.id;
        const isSupportUser = supportRoleId ? m.roles.cache.has(supportRoleId) : false;
        const isCustomer = customerRoleId ? m.roles.cache.has(customerRoleId) : false;

        results.push({
          id: m.id,
          username: m.user.username,
          tag: m.user.tag,
          displayName: m.displayName,
          avatarUrl: m.displayAvatarURL({ size: 64 }),
          roles: m.roles.cache.map(r => ({ id: r.id, name: r.name, color: r.hexColor })),
          isOwner: isOwnerUser,
          isSupport: isSupportUser,
          isCustomer
        });

        if (results.length >= 100) break;
      }

      res.json(results);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // BOT REMOTE CONTROL (Presence, Commands Sync, Embeds)
  // -------------------------------------------------------------

  /**
   * POST /api/bot/presence
   * Update bot activity name and online status
   */
  router.post('/bot/presence', requireAuth, (req, res) => {
    const { activityName, activityType, status } = req.body || {};

    if (!discordClient.user) {
      return res.status(500).json({ error: 'Discord bot user is not initialized' });
    }

    try {
      const typeMap = {
        WATCHING: ActivityType.Watching,
        PLAYING: ActivityType.Playing,
        LISTENING: ActivityType.Listening,
        COMPETING: ActivityType.Competing
      };

      const selectedType = typeMap[activityType] || ActivityType.Watching;

      discordClient.user.setPresence({
        activities: activityName ? [{ name: activityName, type: selectedType }] : [],
        status: status || 'online'
      });

      logEvent('bot', 'update_presence', `Presence updated to ${status || 'online'} | ${activityName || 'Default'} by ${req.session.user.username}`);

      res.json({ success: true, message: 'Presence updated successfully' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/bot/sync-commands
   * Force re-sync slash commands with Discord API
   */
  router.post('/bot/sync-commands', requireAuth, async (req, res) => {
    const { guildOnly } = req.body || {};

    try {
      const commands = [];
      for (const cmd of discordClient.commands.values()) {
        commands.push(cmd.data.toJSON());
      }

      const guildId = config.GUILD_ID;
      const targetGuild = guildId ? discordClient.guilds.cache.get(guildId) : null;

      if (guildOnly && targetGuild) {
        await targetGuild.commands.set(commands);
        logEvent('bot', 'sync_commands', `Synced ${commands.length} commands to guild ${targetGuild.name} by ${req.session.user.username}`);
        return res.json({
          success: true,
          type: 'guild',
          count: commands.length,
          target: targetGuild.name
        });
      }

      await discordClient.application.commands.set(commands);
      logEvent('bot', 'sync_commands_global', `Synced ${commands.length} commands globally by ${req.session.user.username}`);

      return res.json({
        success: true,
        type: 'global',
        count: commands.length
      });
    } catch (err) {
      console.error('[Webpanel] Command sync error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/bot/send-embed
   * Broadcast an announcement or custom embed to a Discord channel
   */
  router.post('/bot/send-embed', requireAuth, async (req, res) => {
    const {
      channelId,
      title,
      description,
      color,
      author,
      thumbnailUrl,
      imageUrl,
      footerText,
      mention
    } = req.body || {};

    if (!channelId) {
      return res.status(400).json({ error: 'channelId is required' });
    }

    if (!title && !description) {
      return res.status(400).json({ error: 'Either title or description is required' });
    }

    try {
      const channel = await discordClient.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased()) {
        return res.status(404).json({ error: 'Channel not found or bot lacks permission to view it.' });
      }

      const embed = new EmbedBuilder();

      if (title) embed.setTitle(title);
      if (description) embed.setDescription(description);

      // Color handling (default Seattle Moss #3e5341)
      let parsedColor = 0x3e5341;
      if (color) {
        parsedColor = parseInt(String(color).replace('#', ''), 16) || 0x3e5341;
      }
      embed.setColor(parsedColor);

      if (author) embed.setAuthor({ name: author });
      if (thumbnailUrl) embed.setThumbnail(thumbnailUrl);
      if (imageUrl) embed.setImage(imageUrl);

      const footer = footerText || `Sent via Komerza Web Panel by ${req.session.user.username}`;
      embed.setFooter({
        text: footer,
        iconURL: req.session.user.avatarUrl || config.BOT_LOGO_URL
      });
      embed.setTimestamp();

      const messageOptions = { embeds: [embed] };

      if (mention === 'everyone') {
        messageOptions.content = '@everyone';
      } else if (mention === 'here') {
        messageOptions.content = '@here';
      }

      const sentMsg = await channel.send(messageOptions);

      logEvent('bot', 'send_embed', `Sent embed to #${channel.name} (${channel.id}) by ${req.session.user.username}: "${title || 'Untitled'}"`, {
        channelId,
        messageId: sentMsg.id
      });

      res.json({
        success: true,
        messageId: sentMsg.id,
        channelName: channel.name
      });
    } catch (err) {
      console.error('[Webpanel] Send embed failed:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // ROLE MANAGEMENT (Grant & Revoke)
  // -------------------------------------------------------------

  /**
   * POST /api/roles/assign
   * Grant Customer or Support Role to a target User ID
   */
  router.post('/roles/assign', requireAuth, async (req, res) => {
    const { userId, roleType } = req.body || {};

    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }

    // Assigning Support Role requires Owner permissions
    if (roleType === 'support' && req.session.user.role !== 'owner') {
      return res.status(403).json({ error: 'Only Bot Owner can grant Support Role.' });
    }

    const roleId = roleType === 'support' ? config.SUPPORT_ROLE_ID : config.CUSTOMER_ROLE_ID;

    if (!roleId) {
      return res.status(400).json({ error: `Role ID for ${roleType || 'customer'} is not configured in .env` });
    }

    try {
      const guild = discordClient.guilds.cache.get(config.GUILD_ID) || discordClient.guilds.cache.first();
      if (!guild) {
        return res.status(500).json({ error: 'No guild available in bot cache' });
      }

      const member = await guild.members.fetch(userId).catch(() => null);
      if (!member) {
        return res.status(404).json({ error: `Member ${userId} not found in guild ${guild.name}` });
      }

      const role = guild.roles.cache.get(roleId);
      if (!role) {
        return res.status(404).json({ error: `Role ${roleId} does not exist in guild` });
      }

      await member.roles.add(role, `Granted via Web Panel by ${req.session.user.username}`);

      logEvent('role', 'grant_role', `Granted ${role.name} to ${member.user.tag} (${member.id}) by ${req.session.user.username}`);

      res.json({
        success: true,
        message: `Successfully granted ${role.name} to ${member.user.tag}`
      });
    } catch (err) {
      console.error('[Webpanel] Role grant error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/roles/revoke
   * Revoke Customer or Support Role from a target User ID
   */
  router.post('/roles/revoke', requireAuth, async (req, res) => {
    const { userId, roleType } = req.body || {};

    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }

    if (roleType === 'support' && req.session.user.role !== 'owner') {
      return res.status(403).json({ error: 'Only Bot Owner can revoke Support Role.' });
    }

    const roleId = roleType === 'support' ? config.SUPPORT_ROLE_ID : config.CUSTOMER_ROLE_ID;

    if (!roleId) {
      return res.status(400).json({ error: `Role ID for ${roleType || 'customer'} is not configured in .env` });
    }

    try {
      const guild = discordClient.guilds.cache.get(config.GUILD_ID) || discordClient.guilds.cache.first();
      if (!guild) {
        return res.status(500).json({ error: 'No guild available' });
      }

      const member = await guild.members.fetch(userId).catch(() => null);
      if (!member) {
        return res.status(404).json({ error: `Member ${userId} not found in guild` });
      }

      const role = guild.roles.cache.get(roleId);
      if (!role) {
        return res.status(404).json({ error: `Role ${roleId} does not exist in guild` });
      }

      await member.roles.remove(role, `Revoked via Web Panel by ${req.session.user.username}`);

      logEvent('role', 'revoke_role', `Revoked ${role.name} from ${member.user.tag} (${member.id}) by ${req.session.user.username}`);

      res.json({
        success: true,
        message: `Successfully revoked ${role.name} from ${member.user.tag}`
      });
    } catch (err) {
      console.error('[Webpanel] Role revoke error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // STORE & ORDERS (Komerza API)
  // -------------------------------------------------------------

  // -------------------------------------------------------------
  // MULTI-STORE & SERVER STORE OPERATIONS
  // -------------------------------------------------------------

  /**
   * GET /api/stores
   * Lists stores accessible to the logged-in user (Multi-tenant isolation)
   */
  router.get('/stores', requireAuth, (req, res) => {
    const result = [];
    const role = req.session.user.role;
    const isStaff = role === 'owner' || role === 'support';

    if (isStaff) {
      result.push({
        id: 'default',
        guildId: null,
        name: 'elirakeys.xyz (Flagship Default)',
        storeName: 'elirakeys.xyz',
        storeId: config.KOMERZA_STORE_ID,
        storeUrl: config.KOMERZA_STORE_URL || 'https://elirakeys.xyz',
        isDefault: true
      });
    }

    const guildStores = storageService.getAllGuildStores();
    for (const gs of guildStores) {
      if (!canAccessGuildStore(req.session, gs.guildId)) continue;
      const guild = discordClient.guilds.cache.get(gs.guildId);
      const guildName = guild ? guild.name : `Server ${gs.guildId}`;
      result.push({
        id: gs.guildId,
        guildId: gs.guildId,
        name: `${guildName} (${gs.storeName || 'Custom Store'})`,
        storeName: gs.storeName || 'Custom Store',
        storeId: gs.storeId,
        storeUrl: gs.storeUrl || 'https://elirakeys.xyz',
        customerRoleId: gs.customerRoleId,
        supportRoleId: gs.supportRoleId,
        webhookUrl: `${config.PANEL_URL.replace(/\/$/, '')}/webhook/${gs.guildId}`,
        isDefault: false
      });
    }

    res.json(result);
  });

  /**
   * GET /api/store/config
   * Get store settings for a specific guild (tenant-isolated, redacts secrets)
   */
  router.get('/store/config', requireAuth, (req, res) => {
    const guildId = req.query.guildId;
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden. You do not manage this Discord server.' });
    }
    const store = storageService.getGuildStore(guildId);
    res.json({
      ...store,
      apiKey: store.apiKey ? '••••••••' : '',
      webhookSecret: store.webhookSecret ? '••••••••' : '',
      hasApiKey: Boolean(store.apiKey),
      hasWebhookSecret: Boolean(store.webhookSecret),
      webhookUrl: guildId ? `${config.PANEL_URL.replace(/\/$/, '')}/webhook/${guildId}` : `${config.PANEL_URL.replace(/\/$/, '')}/webhook`
    });
  });

  /**
   * POST /api/store/config
   * Save/update store settings for a specific guild & register in Supabase Vault
   */
  router.post('/store/config', requireAuth, async (req, res) => {
    const { guildId, storeId, apiKey, storeUrl, storeName, customerRoleId, supportRoleId, webhookSecret } = req.body || {};

    if (!guildId) {
      return res.status(400).json({ error: 'guildId is required to configure a server store.' });
    }

    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden. You can only configure stores for Discord servers you manage.' });
    }

    if (!storeId || storeId.trim().length === 0) {
      return res.status(400).json({ error: 'storeId is required.' });
    }

    const success = storageService.setGuildStore(guildId, {
      storeId: storeId.trim(),
      apiKey: (apiKey || '').trim(),
      storeUrl: (storeUrl || '').trim(),
      storeName: (storeName || '').trim(),
      customerRoleId: (customerRoleId || '').trim(),
      supportRoleId: (supportRoleId || '').trim(),
      webhookSecret: (webhookSecret || '').trim()
    });

    if (!success) {
      return res.status(500).json({ error: 'Failed to save store configuration.' });
    }

    // Mirror store metadata into Supabase Vault
    supabaseVault.upsertStore({
      guildId,
      storeId: storeId.trim(),
      storeName: (storeName || '').trim() || 'Komerza Store',
      storeUrl: (storeUrl || '').trim(),
      ownerDiscordId: req.session.user.id
    }).catch(() => {});

    logEvent('bot', 'store_configured', `Configured store ${storeName || storeId} for server ${guildId} by ${req.session.user.username}`);

    const updated = storageService.getGuildStore(guildId);
    res.json({
      success: true,
      message: `Store ${updated.storeName} configured successfully!`,
      webhookUrl: `${config.PANEL_URL.replace(/\/$/, '')}/webhook/${guildId}`,
      store: {
        ...updated,
        apiKey: updated.apiKey ? '••••••••' : '',
        webhookSecret: updated.webhookSecret ? '••••••••' : ''
      }
    });
  });

  /**
   * DELETE /api/store/config
   * Reset guild store to default Elira store
   */
  router.delete('/store/config', requireAuth, (req, res) => {
    const guildId = req.body.guildId || req.query.guildId;
    if (!guildId) {
      return res.status(400).json({ error: 'guildId is required.' });
    }
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden. You can only reset stores for Discord servers you manage.' });
    }

    storageService.deleteGuildStore(guildId);
    logEvent('bot', 'store_reset', `Reset store for server ${guildId} by ${req.session.user.username}`);

    res.json({
      success: true,
      message: 'Store configuration removed.'
    });
  });

  /**
   * POST /api/store/test-connection
   * Test live Komerza API credentials
   */
  router.post('/store/test-connection', requireAuth, async (req, res) => {
    const { storeId, apiKey } = req.body || {};
    const testStoreId = (storeId || config.KOMERZA_STORE_ID || '').trim();
    const testApiKey = (apiKey || config.KOMERZA_API_KEY || '').trim();

    try {
      const pingRes = await komerzaClient.ping(testApiKey || undefined);
      let storeInfo = null;

      if (testStoreId) {
        const storeRes = await komerzaClient.getStore(testStoreId, testApiKey || undefined);
        if (storeRes.success) {
          storeInfo = storeRes.data;
        }
      }

      const productsRes = await komerzaClient.getProducts(testStoreId, testApiKey || undefined);
      const productCount = Array.isArray(productsRes.data) ? productsRes.data.length : 0;

      res.json({
        success: pingRes.online,
        latencyMs: pingRes.latencyMs,
        authenticated: pingRes.authenticated,
        storeName: storeInfo?.name || 'Komerza Store',
        productsCount: productCount,
        error: pingRes.error || (pingRes.online ? null : 'Could not reach Komerza API')
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/store/overview
   */
  router.get('/store/overview', requireAuth, async (req, res) => {
    const guildId = req.query.guildId;
    const store = storageService.getGuildStore(guildId);

    try {
      const pingRes = await komerzaClient.ping(store.apiKey);
      let storeData = null;

      if (store.storeId) {
        const storeRes = await komerzaClient.getStore(store.storeId, store.apiKey);
        if (storeRes.success) {
          storeData = storeRes.data;
        }
      }

      res.json({
        api: pingRes,
        store: storeData,
        storeUrl: store.storeUrl || 'https://elirakeys.xyz',
        storeId: store.storeId,
        storeName: store.storeName,
        isCustom: store.isCustom
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/store/products
   */
  router.get('/store/products', requireAuth, async (req, res) => {
    const guildId = req.query.guildId;
    const store = storageService.getGuildStore(guildId);

    try {
      const result = await komerzaClient.getProducts(store.storeId, store.apiKey);

      let products = [];
      if (result.success && result.data) {
        if (Array.isArray(result.data)) products = result.data;
        else if (Array.isArray(result.data.data)) products = result.data.data;
        else if (Array.isArray(result.data.items)) products = result.data.items;
        else if (Array.isArray(result.data.products)) products = result.data.products;
      }

      res.json({
        success: result.success,
        error: result.error || null,
        products,
        storeName: store.storeName,
        storeUrl: store.storeUrl
      });
    } catch (err) {
      res.status(500).json({ error: err.message, products: [] });
    }
  });

  /**
   * GET /api/store/orders
   * Search or list orders
   */
  router.get('/store/orders', requireAuth, async (req, res) => {
    const guildId = req.query.guildId;
    const store = storageService.getGuildStore(guildId);
    const { query } = req.query;

    try {
      let result;
      if (query && query.trim().length > 0) {
        result = await komerzaClient.searchOrders(query.trim(), store.storeId, store.apiKey);
      } else {
        result = await komerzaClient.getOrders(store.storeId, {}, store.apiKey);
      }

      let orders = [];
      if (result.success && result.data) {
        if (Array.isArray(result.data)) orders = result.data;
        else if (Array.isArray(result.data.data)) orders = result.data.data;
        else if (Array.isArray(result.data.orders)) orders = result.data.orders;
      }

      res.json({
        success: result.success,
        error: result.error || null,
        orders,
        storeName: store.storeName
      });
    } catch (err) {
      res.status(500).json({ error: err.message, orders: [] });
    }
  });

  /**
   * GET /api/store/order/:id
   */
  router.get('/store/order/:id', requireAuth, async (req, res) => {
    const guildId = req.query.guildId;
    const store = storageService.getGuildStore(guildId);

    try {
      const result = await komerzaClient.getOrder(req.params.id, store.storeId, store.apiKey);
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/store/order/:id/deliver
   */
  router.post('/store/order/:id/deliver', requireAuth, async (req, res) => {
    const guildId = req.body.guildId || req.query.guildId;
    const store = storageService.getGuildStore(guildId);

    try {
      const orderId = req.params.id;
      const result = await komerzaClient.deliverOrder(orderId, store.storeId, store.apiKey);

      logEvent('order', 'deliver_order', `Order ${orderId} delivered via panel by ${req.session.user.username} (${store.storeName})`);

      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/store/order/:id/refund
   * Owner-restricted!
   */
  router.post('/store/order/:id/refund', requireOwner, async (req, res) => {
    const guildId = req.body.guildId || req.query.guildId;
    const store = storageService.getGuildStore(guildId);

    try {
      const orderId = req.params.id;
      const result = await komerzaClient.refundOrder(orderId, store.storeId, store.apiKey);

      logEvent('order', 'refund_order', `Order ${orderId} REFUNDED via panel by Owner ${req.session.user.username} (${store.storeName})`);

      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/store/coupons
   */
  router.get('/store/coupons', requireAuth, async (req, res) => {
    const guildId = req.query.guildId;
    const store = storageService.getGuildStore(guildId);

    try {
      const result = await komerzaClient.getCoupons(store.storeId, store.apiKey);
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // -------------------------------------------------------------
  // ORDER CLAIMS REGISTRY (Database)
  // -------------------------------------------------------------

  /**
   * GET /api/claims
   */
  router.get('/claims', requireAuth, (req, res) => {
    try {
      const claims = storageService.getAllClaims();
      res.json({
        success: true,
        count: claims.length,
        claims
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * DELETE /api/claims/:orderId
   * Owner-restricted: remove claim to allow re-claiming
   */
  router.delete('/claims/:orderId', requireOwner, (req, res) => {
    try {
      const success = storageService.removeClaim(req.params.orderId);
      logEvent('role', 'claim_deleted', `Claim for order ${req.params.orderId} deleted by Owner ${req.session.user.username}`);
      res.json({ success });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // -------------------------------------------------------------
  // LIVE STOCK MONITORS
  // -------------------------------------------------------------

  /**
   * GET /api/stock/monitors
   */
  router.get('/stock/monitors', requireAuth, (req, res) => {
    const list = storageService.getLiveStockMonitors();
    res.json(list);
  });

  /**
   * POST /api/stock/trigger-sync
   * Updates all active live stock messages in Discord
   */
  router.post('/stock/trigger-sync', requireAuth, async (req, res) => {
    try {
      await stockService.updateAllLiveMessages(discordClient);
      logEvent('bot', 'stock_sync_triggered', `Live stock messages refreshed across all channels by ${req.session.user.username}`);
      res.json({ success: true, message: 'Live stock sync initiated.' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/stock/create-monitor
   * Posts a new live stock monitor in the specified channel
   */
  router.post('/stock/create-monitor', requireAuth, async (req, res) => {
    const { channelId } = req.body || {};

    if (!channelId) {
      return res.status(400).json({ error: 'channelId is required' });
    }

    try {
      const channel = await discordClient.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased()) {
        return res.status(404).json({ error: 'Channel not found or not text-based' });
      }

      const payload = await stockService.generateStockPayload();
      const message = await channel.send(payload);

      storageService.addLiveStockMonitor(message.id, channel.id, channel.guildId || '');

      logEvent('bot', 'monitor_created', `Created live stock monitor in #${channel.name} (${message.id}) by ${req.session.user.username}`);

      res.json({
        success: true,
        messageId: message.id,
        channelName: channel.name
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * DELETE /api/stock/monitors/:messageId
   */
  router.delete('/stock/monitors/:messageId', requireAuth, (req, res) => {
    try {
      storageService.removeLiveStockMonitor(req.params.messageId);
      logEvent('bot', 'monitor_removed', `Removed stock monitor ${req.params.messageId} by ${req.session.user.username}`);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // WEBSITE UPTIME PROBE
  // -------------------------------------------------------------

  /**
   * POST /api/uptime/probe
   * Execute immediate health check against elirakeys.xyz
   */
  router.post('/uptime/probe', requireAuth, async (req, res) => {
    const guildId = req.body?.guildId || req.query.guildId;
    const store = storageService.getGuildStore(guildId);
    const targetUrl = (req.body?.url || store?.storeUrl || config.UPTIME_TARGET_URL || 'https://elirakeys.xyz').trim();
    const start = Date.now();

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      const resp = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'KomerzaBot-WebPanel-Probe/1.0'
        },
        signal: controller.signal
      }).finally(() => clearTimeout(timeoutId));

      const latencyMs = Date.now() - start;

      res.json({
        success: true,
        targetUrl,
        statusCode: resp.status,
        statusText: resp.statusText,
        isUp: resp.status >= 200 && resp.status < 400 || resp.status === 403,
        latencyMs,
        headers: {
          server: resp.headers.get('server') || 'Unknown',
          cfRay: resp.headers.get('cf-ray') || null,
          contentType: resp.headers.get('content-type') || null
        }
      });
    } catch (err) {
      res.json({
        success: false,
        targetUrl,
        isUp: false,
        latencyMs: Date.now() - start,
        error: err.message
      });
    }
  });

  // -------------------------------------------------------------
  // SUPABASE LICENSE KEY VAULT (DISASTER RECOVERY BACKUP)
  // -------------------------------------------------------------

  /**
   * GET /api/vault/status
   */
  router.get('/vault/status', requireAuth, async (req, res) => {
    const guildId = req.query.guildId || null;
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden. You do not have access to this store vault.' });
    }
    const store = storageService.getGuildStore(guildId);
    const status = await supabaseVault.getStatus(store?.storeId || null);
    res.json(status);
  });

  /**
   * GET /api/vault/keys
   */
  router.get('/vault/keys', requireAuth, async (req, res) => {
    const guildId = req.query.guildId || null;
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden. You do not have access to this store vault.' });
    }
    if (!supabaseVault.isConfigured()) {
      return res.json({ success: false, configured: false, keys: [], total: 0, error: 'Supabase is not configured in .env yet.' });
    }

    const store = storageService.getGuildStore(guildId);
    try {
      const result = await supabaseVault.listKeys({
        storeId: store?.storeId || undefined,
        status: req.query.status || 'all',
        search: req.query.q || '',
        product: req.query.product || '',
        limit: parseInt(req.query.limit || '100', 10),
        offset: parseInt(req.query.offset || '0', 10)
      });
      res.json({ success: true, configured: true, ...result });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message, keys: [], total: 0 });
    }
  });

  /**
   * POST /api/vault/keys
   * Add single or bulk license keys (newline-separated) into Supabase Vault
   */
  router.post('/vault/keys', requireAuth, async (req, res) => {
    const { guildId, productName, variantName, keys, keyValue, status, notes } = req.body || {};
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden. You do not have access to this store vault.' });
    }

    const store = storageService.getGuildStore(guildId);
    const rawList = [];
    if (keyValue) rawList.push(String(keyValue));
    if (Array.isArray(keys)) rawList.push(...keys.map(String));
    else if (typeof keys === 'string') {
      rawList.push(...keys.split(/\r?\n/).map(s => s.trim()).filter(Boolean));
    }

    if (rawList.length === 0) {
      return res.status(400).json({ error: 'Provide at least one license key.' });
    }

    try {
      const entries = rawList.map(k => ({
        guildId: guildId || 'default',
        storeId: store?.storeId || 'default',
        productName: (productName || 'General License').trim(),
        variantName: (variantName || '').trim(),
        keyValue: k,
        status: status || 'available',
        source: rawList.length > 1 ? 'bulk_import' : 'manual',
        notes: (notes || '').trim()
      }));

      const result = await supabaseVault.addKeys(entries);
      logEvent('vault', 'keys_added', `Added ${result.inserted} key(s) to Supabase Vault for ${store.storeName} by ${req.session.user.username}`);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * PATCH /api/vault/keys/:id
   */
  router.patch('/vault/keys/:id', requireAuth, async (req, res) => {
    const guildId = req.body?.guildId || req.query.guildId || null;
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const store = storageService.getGuildStore(guildId);
    try {
      const updated = await supabaseVault.updateKey(req.params.id, req.body || {}, store?.storeId || null);
      res.json({ success: true, key: updated });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * DELETE /api/vault/keys/:id
   */
  router.delete('/vault/keys/:id', requireAuth, async (req, res) => {
    const guildId = req.body?.guildId || req.query.guildId || null;
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const store = storageService.getGuildStore(guildId);
    try {
      await supabaseVault.deleteKey(req.params.id, store?.storeId || null);
      logEvent('vault', 'key_deleted', `Deleted key ${req.params.id} from Supabase Vault by ${req.session.user.username}`);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/vault/sync
   * Pull all orders & delivered license keys from Komerza API and save to Supabase Vault
   */
  router.post('/vault/sync', requireAuth, async (req, res) => {
    const guildId = req.body?.guildId || req.query.guildId || null;
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const store = storageService.getGuildStore(guildId);
    try {
      const result = await supabaseVault.syncStoreFromKomerza({
        guildId: guildId || 'default',
        storeId: store.storeId,
        apiKey: store.apiKey,
        storeName: store.storeName,
        storeUrl: store.storeUrl
      });
      logEvent('vault', 'komerza_sync', `Synced ${result.ordersSynced} orders & ${result.keysAdded} new keys to Supabase Vault for ${store.storeName}`);
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/vault/export?format=json|csv
   */
  router.get('/vault/export', requireAuth, async (req, res) => {
    const guildId = req.query.guildId || null;
    if (!canAccessGuildStore(req.session, guildId)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const store = storageService.getGuildStore(guildId);
    try {
      const exported = await supabaseVault.exportKeys({
        storeId: store?.storeId || undefined,
        format
      });
      res.setHeader('Content-Type', exported.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      res.send(exported.body);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // -------------------------------------------------------------
  // AUDIT & ACTIVITY LOGS
  // -------------------------------------------------------------

  /**
   * GET /api/audit-logs
   */
  router.get('/audit-logs', requireAuth, (req, res) => {
    const limit = parseInt(req.query.limit || '50', 10);
    const type = req.query.type || null;
    const logs = getAuditLogs(limit, type);
    res.json(logs);
  });

  // -------------------------------------------------------------
  // LIVE DISCORD USER STATUS API (Public JSON + Live SSE Stream)
  // Default Monitored User: 1097946900147212428
  // -------------------------------------------------------------

  if (!userStatusService.discordClient) {
    userStatusService.discordClient = discordClient;
  }

  /**
   * Helper to set CORS & no-cache headers for live JSON endpoints
   */
  function setLiveJsonHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }

  /**
   * GET /api/status/stream (and /api/user-status/stream)
   * Real-time Server-Sent Events (SSE) endpoint that pushes live JSON updates
   * whenever user 1097946900147212428's Discord status or activity changes
   */
  router.get(['/status/stream', '/user-status/stream', '/status/:userId/stream', '/user-status/:userId/stream'], async (req, res) => {
    const targetUserId = (req.params.userId || req.query.userId || config.MONITORED_USER_ID || '1097946900147212428').trim();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    userStatusService.addSSEClient(res, targetUserId);

    // Send initial live snapshot immediately
    try {
      const initialSnapshot = await userStatusService.getUserStatus(targetUserId, true);
      res.write(`data: ${JSON.stringify(initialSnapshot)}\n\n`);
    } catch (err) {
      res.write(`data: ${JSON.stringify({ success: false, error: err.message })}\n\n`);
    }

    // Keep connection alive with periodic heartbeat comments every 15s
    const keepAlive = setInterval(() => {
      try {
        res.write(`: heartbeat ${new Date().toISOString()}\n\n`);
      } catch (e) {
        clearInterval(keepAlive);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
    });
  });

  /**
   * GET /api/status (and /api/user-status, /api/status/:userId)
   * Returns live JSON status, presence, custom status, Spotify, and profile info
   * for Discord user 1097946900147212428 (or specified :userId)
   */
  router.get(['/status', '/user-status', '/status/:userId', '/user-status/:userId'], async (req, res) => {
    const targetUserId = (req.params.userId || req.query.userId || config.MONITORED_USER_ID || '1097946900147212428').trim();

    // If client explicitly requests SSE stream via ?stream=true or Accept header
    if (req.query.stream === 'true' || req.query.stream === '1' || (req.headers.accept && req.headers.accept.includes('text/event-stream'))) {
      return res.redirect(`/api/status/stream?userId=${encodeURIComponent(targetUserId)}`);
    }

    setLiveJsonHeaders(res);

    try {
      const snapshot = await userStatusService.getUserStatus(targetUserId, true);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(JSON.stringify(snapshot, null, 2));
    } catch (err) {
      res.status(500).json({
        success: false,
        monitoredUserId: targetUserId,
        error: err.message
      });
    }
  });

  return router;
}

module.exports = {
  createWebpanelRouter
};
