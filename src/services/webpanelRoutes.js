const express = require('express');
const crypto = require('crypto');
const config = require('../../config');
const { isOwner, hasSupportRole } = require('../utils/permissions');
const komerzaClient = require('../api/komerzaClient');
const storageService = require('./storageService');
const uptimeService = require('./uptimeService');
const stockService = require('./stockService');
const userStatusService = require('./userStatusService');
const { logEvent, getAuditLogs } = require('./auditService');
const { EmbedBuilder, ActivityType } = require('discord.js');

// In-memory active webpanel sessions (token -> session)
const sessions = new Map();

// Clean expired sessions periodically (every 1 hour)
setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions.entries()) {
    if (session.expiresAt && session.expiresAt < now) {
      sessions.delete(token);
    }
  }
}, 3600000).unref();

/**
 * Creates Express Router for Web Panel APIs and Discord OAuth2
 * @param {import('discord.js').Client} discordClient
 */
function createWebpanelRouter(discordClient) {
  const router = express.Router();

  // Helper to extract session from Authorization header, Cookie, or query param
  function getSession(req) {
    let token = null;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7).trim();
    }

    if (!token && req.headers.cookie) {
      const match = req.headers.cookie.match(/komerza_session=([^;]+)/);
      if (match) token = decodeURIComponent(match[1]);
    }

    if (!token && req.query.token) {
      token = req.query.token;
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

  // Middleware: Require authentication (Owner or Support)
  function requireAuth(req, res, next) {
    const session = getSession(req);
    if (!session) {
      return res.status(401).json({ error: 'Unauthorized. Please login with Discord.', code: 'UNAUTHORIZED' });
    }
    req.session = session;
    next();
  }

  // Middleware: Require Owner permissions specifically
  function requireOwner(req, res, next) {
    const session = getSession(req);
    if (!session) {
      return res.status(401).json({ error: 'Unauthorized. Please login with Discord.', code: 'UNAUTHORIZED' });
    }
    if (session.user.role !== 'owner') {
      return res.status(403).json({ error: 'Forbidden. Owner permissions required for this action.', code: 'FORBIDDEN_OWNER_REQUIRED' });
    }
    req.session = session;
    next();
  }

  // -------------------------------------------------------------
  // AUTHENTICATION ROUTES (Discord OAuth2 & Role Checks)
  // -------------------------------------------------------------

  /**
   * GET /api/auth/config
   * Public info needed by the frontend login page
   */
  router.get('/auth/config', (req, res) => {
    const callbackUrl = `${config.PANEL_URL.replace(/\/$/, '')}/api/auth/callback`;
    const hasSecret = Boolean(config.CLIENT_SECRET && config.CLIENT_SECRET.trim().length > 5);
    const discordLoginUrl = config.CLIENT_ID
      ? `https://discord.com/oauth2/authorize?client_id=${config.CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent(callbackUrl)}&scope=identify%20guilds`
      : null;

    res.json({
      clientId: config.CLIENT_ID || null,
      panelUrl: config.PANEL_URL,
      callbackUrl,
      hasSecret,
      discordLoginUrl,
      ownerId: config.OWNER_ID,
      supportRoleId: config.SUPPORT_ROLE_ID,
      storeName: 'elirakeys.xyz',
      developer: config.DEVELOPER_NAME || 'raeno'
    });
  });

  /**
   * GET /api/auth/login
   * Redirects user to Discord's OAuth2 authorization screen
   */
  router.get('/auth/login', (req, res) => {
    const callbackUrl = `${config.PANEL_URL.replace(/\/$/, '')}/api/auth/callback`;

    if (!config.CLIENT_ID) {
      return res.status(500).send('Discord CLIENT_ID is not configured in .env');
    }

    const discordUrl = `https://discord.com/oauth2/authorize?client_id=${config.CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent(callbackUrl)}&scope=identify%20guilds`;
    res.redirect(discordUrl);
  });

  /**
   * GET /api/auth/callback
   * Discord OAuth2 exchange + strict Owner/Support role gate
   */
  router.get('/auth/callback', async (req, res) => {
    const { code, error } = req.query;

    if (error) {
      return res.redirect(`/login.html?error=${encodeURIComponent(error)}`);
    }

    if (!code) {
      return res.redirect('/login.html?error=missing_code');
    }

    if (!config.CLIENT_SECRET) {
      return res.redirect('/login.html?error=no_client_secret');
    }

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

      // 2. Fetch authenticated user profile from Discord
      const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`
        }
      });

      if (!userResponse.ok) {
        return res.redirect('/login.html?error=failed_to_fetch_user');
      }

      const discordUser = await userResponse.json();
      const userId = discordUser.id;

      // 3. Strict Permission Verification: Only allow Owner and Support!
      let isOwnerUser = false;
      let isSupportUser = false;

      // Check if user is Bot Owner (configured OWNER_ID)
      if (userId === config.OWNER_ID) {
        isOwnerUser = true;
      }

      // Check guild ownership and Support role in connected Discord servers
      for (const guild of discordClient.guilds.cache.values()) {
        if (guild.ownerId === userId) {
          isOwnerUser = true;
        }

        try {
          const member = await guild.members.fetch(userId).catch(() => null);
          if (member && hasSupportRole(member)) {
            isSupportUser = true;
          }
        } catch (mErr) {
          // Member fetch error
        }
      }

      // Check if user is allowed
      if (!isOwnerUser && !isSupportUser) {
        logEvent('auth', 'access_denied', `Denied login attempt by ${discordUser.username} (${userId}): Not Owner and lacks Support Role`, {
          userId,
          username: discordUser.username
        });

        const encodedUser = encodeURIComponent(discordUser.username);
        return res.redirect(`/login.html?error=access_denied&user=${encodedUser}&id=${userId}`);
      }

      // 4. Create authorized session
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const role = isOwnerUser ? 'owner' : 'support';
      const roleLabel = isOwnerUser ? 'Bot Owner' : 'Support Staff';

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
          roleLabel
        },
        createdAt: Date.now(),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000 // 24 hours
      };

      sessions.set(sessionToken, sessionObj);

      logEvent('auth', 'login_success', `User ${discordUser.username} (${roleLabel}) successfully signed in`, {
        userId,
        role
      });

      // Set cookie and redirect to dashboard with token in URL
      res.cookie('komerza_session', sessionToken, {
        maxAge: 24 * 60 * 60 * 1000,
        httpOnly: false,
        sameSite: 'lax'
      });

      return res.redirect(`/?token=${sessionToken}`);
    } catch (err) {
      console.error('[Webpanel Auth] Error during callback processing:', err);
      return res.redirect(`/login.html?error=auth_exception&details=${encodeURIComponent(err.message)}`);
    }
  });

  /**
   * POST /api/auth/quick-login
   * Developer / Owner emergency or instant test login.
   * Checks if provided ID matches Bot Owner ID or configured passkey.
   */
  router.post('/auth/quick-login', async (req, res) => {
    const { passkey, userId } = req.body || {};

    const targetId = (userId || '').trim();
    const targetKey = (passkey || '').trim();

    const isMatchOwnerId = targetId === config.OWNER_ID || targetKey === config.OWNER_ID;
    const isMatchDevKey = config.DEV_LOGIN_KEY && targetKey === config.DEV_LOGIN_KEY;

    if (!isMatchOwnerId && !isMatchDevKey) {
      // Check if targetId belongs to a support member
      let isSupportMember = false;
      let targetUserObj = null;

      if (targetId && /^\d{17,20}$/.test(targetId)) {
        for (const guild of discordClient.guilds.cache.values()) {
          try {
            const member = await guild.members.fetch(targetId).catch(() => null);
            if (member && hasSupportRole(member)) {
              isSupportMember = true;
              targetUserObj = member.user;
              break;
            }
          } catch {}
        }
      }

      if (!isSupportMember) {
        logEvent('auth', 'quick_login_denied', `Failed quick login attempt for ID: ${targetId || 'N/A'}`);
        return res.status(403).json({
          success: false,
          error: 'Access Denied: The specified ID does not match the Bot Owner ID or Support Role credentials.'
        });
      }

      // Authenticate as Support
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const sessionObj = {
        token: sessionToken,
        user: {
          id: targetUserObj.id,
          username: targetUserObj.username,
          globalName: targetUserObj.globalName || targetUserObj.username,
          avatar: targetUserObj.avatar,
          avatarUrl: targetUserObj.displayAvatarURL ? targetUserObj.displayAvatarURL({ size: 128 }) : '',
          role: 'support',
          roleLabel: 'Support Staff'
        },
        createdAt: Date.now(),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000
      };

      sessions.set(sessionToken, sessionObj);
      logEvent('auth', 'quick_login_success', `Support Staff ${targetUserObj.username} signed in via staff key`);

      return res.json({
        success: true,
        token: sessionToken,
        user: sessionObj.user
      });
    }

    // Authenticate as Owner
    let ownerUser = null;
    try {
      ownerUser = await discordClient.users.fetch(config.OWNER_ID).catch(() => null);
    } catch {}

    const sessionToken = crypto.randomBytes(32).toString('hex');
    const sessionObj = {
      token: sessionToken,
      user: {
        id: config.OWNER_ID,
        username: ownerUser ? ownerUser.username : (config.DEVELOPER_NAME || 'Owner'),
        globalName: ownerUser ? (ownerUser.globalName || ownerUser.username) : 'Bot Owner',
        avatar: ownerUser?.avatar || null,
        avatarUrl: ownerUser?.displayAvatarURL ? ownerUser.displayAvatarURL({ size: 128 }) : 'https://cdn.discordapp.com/embed/avatars/0.png',
        role: 'owner',
        roleLabel: 'Bot Owner (Root)'
      },
      createdAt: Date.now(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000
    };

    sessions.set(sessionToken, sessionObj);

    logEvent('auth', 'quick_login_success', `Bot Owner (${sessionObj.user.username}) authenticated via Root Key`);

    return res.json({
      success: true,
      token: sessionToken,
      user: sessionObj.user
    });
  });

  /**
   * GET /api/auth/me
   * Returns current authenticated user and role details
   */
  router.get('/auth/me', requireAuth, (req, res) => {
    res.json({
      authenticated: true,
      user: req.session.user,
      permissions: {
        isOwner: req.session.user.role === 'owner',
        isSupport: true,
        canDeliver: true,
        canRefund: req.session.user.role === 'owner',
        canAssignRoles: req.session.user.role === 'owner',
        canSyncCommands: true,
        canSendEmbeds: true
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
   * Lists all connected stores (Elira Flagship default + any server custom stores)
   */
  router.get('/stores', requireAuth, (req, res) => {
    const defaultStore = {
      id: 'default',
      guildId: null,
      name: 'elirakeys.xyz (Flagship Default)',
      storeName: 'elirakeys.xyz',
      storeId: config.KOMERZA_STORE_ID,
      storeUrl: config.KOMERZA_STORE_URL || 'https://elirakeys.xyz',
      isDefault: true
    };

    const guildStores = storageService.getAllGuildStores();
    const formattedGuildStores = guildStores.map(gs => {
      const guild = discordClient.guilds.cache.get(gs.guildId);
      const guildName = guild ? guild.name : `Server ${gs.guildId}`;
      return {
        id: gs.guildId,
        guildId: gs.guildId,
        name: `${guildName} (${gs.storeName || 'Custom Store'})`,
        storeName: gs.storeName || 'Custom Store',
        storeId: gs.storeId,
        storeUrl: gs.storeUrl || 'https://elirakeys.xyz',
        customerRoleId: gs.customerRoleId,
        supportRoleId: gs.supportRoleId,
        isDefault: false
      };
    });

    res.json([defaultStore, ...formattedGuildStores]);
  });

  /**
   * GET /api/store/config
   * Get store settings for a specific guild
   */
  router.get('/store/config', requireAuth, (req, res) => {
    const guildId = req.query.guildId;
    const store = storageService.getGuildStore(guildId);
    res.json(store);
  });

  /**
   * POST /api/store/config
   * Save/update store settings for a specific guild
   */
  router.post('/store/config', requireAuth, (req, res) => {
    const { guildId, storeId, apiKey, storeUrl, storeName, customerRoleId, supportRoleId, webhookSecret } = req.body || {};

    if (!guildId) {
      return res.status(400).json({ error: 'guildId is required to configure a server store.' });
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

    logEvent('bot', 'store_configured', `Configured store ${storeName || storeId} for server ${guildId} by ${req.session.user.username}`);

    const updated = storageService.getGuildStore(guildId);
    res.json({
      success: true,
      message: `Store ${updated.storeName} configured successfully!`,
      store: updated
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

    storageService.deleteGuildStore(guildId);
    logEvent('bot', 'store_reset', `Reset store for server ${guildId} to default Elira store by ${req.session.user.username}`);

    res.json({
      success: true,
      message: 'Store configuration reset to default elirakeys.xyz flagship store.'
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
