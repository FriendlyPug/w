const express = require('express');
const crypto = require('crypto');
const path = require('path');
const config = require('../../config');
const { createWebhookEmbed } = require('../utils/embeds');
const storageService = require('./storageService');
const { hasProcessedMessage, markMessageProcessed } = storageService;
const supabaseVault = require('./supabaseVault');
const uptimeService = require('./uptimeService');
const stockService = require('./stockService');
const userStatusService = require('./userStatusService');
const { createWebpanelRouter } = require('./webpanelRoutes');
const { logEvent } = require('./auditService');

/**
 * Initializes and starts the Komerza Webhook Server and Web Panel
 * @param {import('discord.js').Client} discordClient
 */
function startWebhookServer(discordClient) {
  if (!config.ENABLE_WEBHOOK_SERVER) {
    console.log('[Webhook Server] Disabled by configuration.');
    return null;
  }

  const app = express();

  // Store raw body for HMAC-SHA256 signature verification
  app.use(
    express.json({
      verify: (req, res, buf) => {
        req.rawBody = buf;
      }
    })
  );
  app.use(express.urlencoded({ extended: true }));

  // Mount Webpanel REST APIs & Discord OAuth2
  app.use('/api', createWebpanelRouter(discordClient));

  // Serve static files for the HTML/JS Web Panel
  const publicDir = path.join(__dirname, '../../public');
  app.use(express.static(publicDir));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

  // Komerza Webhook Listener Endpoint (Supports global /webhook and guild-specific /webhook/:guildId)
  app.post(['/webhook', '/webhook/:guildId'], async (req, res) => {
    const signature = req.headers['x-signature'];
    const rawBody = req.rawBody;
    const guildId = req.params.guildId || req.query.guildId;
    const guildStore = guildId ? storageService.getGuildStore(guildId) : null;
    const secret = guildStore?.webhookSecret || config.KOMERZA_WEBHOOK_SECRET;

    // Verify HMAC-SHA256 signature if secret is configured
    if (secret) {
      if (!signature || !rawBody) {
        console.warn('[Webhook] Missing signature or empty body.');
        return res.status(401).json({ error: 'Missing signature' });
      }

      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(rawBody);
      const expectedSignature = hmac.digest('hex');

      try {
        const sigBuffer = Buffer.from(signature, 'hex');
        const expectedBuffer = Buffer.from(expectedSignature, 'hex');

        if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
          console.warn('[Webhook] Invalid signature received.');
          return res.status(401).json({ error: 'Invalid signature' });
        }
      } catch (e) {
        console.warn('[Webhook] Error verifying signature:', e.message);
        return res.status(401).json({ error: 'Signature verification failure' });
      }
    }

    // Acknowledge 200 OK immediately as required by Komerza webhook best practices
    res.status(200).json({ received: true });

    // Process event asynchronously
    const { event, messageId, data } = req.body || {};

    if (!event) {
      console.warn('[Webhook] Received webhook with no event specified.');
      return;
    }

    // Idempotency check: prevent duplicate deliveries
    if (messageId && hasProcessedMessage(messageId)) {
      console.log(`[Webhook] Duplicate message ID ignored: ${messageId}`);
      return;
    }
    if (messageId) {
      markMessageProcessed(messageId);
    }

    console.log(`[Webhook] Processing event: ${event} for order: ${data?.id || 'N/A'}`);

    try {
      await handleWebhookEvent(discordClient, event, data, guildId);
    } catch (err) {
      console.error(`[Webhook] Error handling event ${event}:`, err);
    }
  });

  // UptimeRobot Webhook Endpoint (Alert Contact)
  app.all(['/uptimerobot-webhook', '/webhook/uptimerobot'], async (req, res) => {
    const payload = { ...req.query, ...req.body };
    console.log('[Webhook Server] Received UptimeRobot notification:', payload);

    try {
      await uptimeService.handleUptimeRobotWebhook(discordClient, payload);
      logEvent('webhook', 'uptimerobot', 'Received and processed UptimeRobot alert');
      res.status(200).json({ success: true, message: 'UptimeRobot webhook processed' });
    } catch (err) {
      console.error('[Webhook Server] Failed to handle UptimeRobot webhook:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Root-level convenience endpoints for Live Discord User Status JSON & Stream
  app.get('/status/stream', (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(`/api/status/stream${qs}`);
  });

  app.get(['/status', '/status/:userId'], async (req, res) => {
    const targetUserId = (req.params.userId || req.query.userId || config.MONITORED_USER_ID || '1097946900147212428').trim();
    if (req.query.stream === 'true' || req.query.stream === '1' || (req.headers.accept && req.headers.accept.includes('text/event-stream'))) {
      return res.redirect(`/api/status/stream?userId=${encodeURIComponent(targetUserId)}`);
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    try {
      const snapshot = await userStatusService.getUserStatus(targetUserId, true);
      res.send(JSON.stringify(snapshot, null, 2));
    } catch (err) {
      res.status(500).json({ success: false, monitoredUserId: targetUserId, error: err.message });
    }
  });

  // Fallback route for Single Page Application
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/webhook') || req.path.startsWith('/status')) {
      return next();
    }
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  const server = app.listen(config.WEBHOOK_PORT, () => {
    console.log(`=============================================`);
    console.log(`🌐 [Web Panel & Webhook Server] Listening on port ${config.WEBHOOK_PORT}`);
    console.log(`📊 - Web Panel Dashboard: http://localhost:${config.WEBHOOK_PORT}`);
    console.log(`🟢 - Live User Status JSON: http://localhost:${config.WEBHOOK_PORT}/api/status`);
    console.log(`⚡ - Live User Status Stream (SSE): http://localhost:${config.WEBHOOK_PORT}/api/status/stream`);
    console.log(`🔑 - Discord OAuth2 Callback: http://localhost:${config.WEBHOOK_PORT}/api/auth/callback`);
    console.log(`📦 - Store Order Webhooks: http://localhost:${config.WEBHOOK_PORT}/webhook`);
    console.log(`=============================================`);
  });

  return server;
}

/**
 * Handle order events: deliver role 1244316010107109446 or revoke on refund
 */
async function handleWebhookEvent(discordClient, event, data, explicitGuildId = null) {
  const incomingStoreId = data?.storeId || data?.store_id || data?.store?.id;
  let guildStore = explicitGuildId ? storageService.getGuildStore(explicitGuildId) : null;

  if (!guildStore && incomingStoreId) {
    const allStores = storageService.getAllGuildStores();
    const matched = allStores.find(s => s.storeId === incomingStoreId);
    if (matched) {
      guildStore = storageService.getGuildStore(matched.guildId);
    }
  }

  const storeName = guildStore?.storeName || 'elirakeys.xyz';
  logEvent('webhook', event, `Processed store webhook event ${event} for order ${data?.id || 'N/A'} (${storeName})`);

  // 1. Post notification to the configured channel
  if (config.WEBHOOK_CHANNEL_ID) {
    try {
      const channel = await discordClient.channels.fetch(config.WEBHOOK_CHANNEL_ID).catch(() => null);
      if (channel && channel.isTextBased()) {
        const embed = createWebhookEmbed(event, data);
        await channel.send({ embeds: [embed] });
      }
    } catch (err) {
      console.error('[Webhook] Failed to send embed to notification channel:', err.message);
    }
  }

  // 2. Automated Customer Role Management
  const targetDiscordUserId = data?.discordUserId || data?.discordId || data?.customer?.discordId;
  const roleId = guildStore?.customerRoleId || config.CUSTOMER_ROLE_ID;

  if (targetDiscordUserId && roleId) {
    // If specific guild is targeted, update in that guild first
    const targetGuilds = (guildStore?.guildId && discordClient.guilds.cache.has(guildStore.guildId))
      ? [discordClient.guilds.cache.get(guildStore.guildId)]
      : Array.from(discordClient.guilds.cache.values());

    for (const guild of targetGuilds) {
      try {
        const member = await guild.members.fetch(targetDiscordUserId).catch(() => null);
        if (!member) continue;

        const role = guild.roles.cache.get(roleId);
        if (!role) {
          console.warn(`[Webhook] Role ${roleId} not found in guild ${guild.name} (${guild.id})`);
          continue;
        }

        if (event === 'order.completed') {
          if (!member.roles.cache.has(roleId)) {
            await member.roles.add(role, `${storeName} order completed: ${data?.id}`);
            console.log(`[Webhook] Assigned role ${role.name} (${roleId}) to ${member.user.tag}`);
          }
        } else if (event === 'order.refunded' || event === 'order.cancelled') {
          if (member.roles.cache.has(roleId)) {
            await member.roles.remove(role, `${storeName} order refunded/cancelled: ${data?.id}`);
            console.log(`[Webhook] Revoked role ${role.name} (${roleId}) from ${member.user.tag}`);
          }
        }
      } catch (roleErr) {
        console.error(`[Webhook] Failed updating role in guild ${guild.name}:`, roleErr.message);
      }
    }
  }

  // 3. Disaster Recovery: Auto-backup order & delivered license keys into Supabase Vault
  if (supabaseVault.isConfigured() && data) {
    try {
      supabaseVault.backupOrder(data, {
        guildId: guildStore?.guildId || 'default',
        storeId: guildStore?.storeId || config.KOMERZA_STORE_ID || 'default',
        source: 'webhook'
      }).then(res => {
        if (res.keysAdded > 0) {
          console.log(`[Supabase Vault] Backed up ${res.keysAdded} license key(s) from webhook event ${event}`);
        }
      }).catch(vaultErr => {
        console.warn('[Supabase Vault] Webhook backup error:', vaultErr.message);
      });
    } catch (err) {
      console.warn('[Supabase Vault] Failed to invoke webhook backup:', err.message);
    }
  }

  // 4. Live Stock Monitor: Update all active live stock displays immediately
  try {
    stockService.updateAllLiveMessages(discordClient).catch(stockErr => {
      console.error('[Webhook] Error triggering live stock update:', stockErr.message);
    });
  } catch (err) {
    console.error('[Webhook] Failed to invoke stock update:', err.message);
  }
}

module.exports = {
  startWebhookServer
};
