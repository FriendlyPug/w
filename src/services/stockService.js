const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const komerzaClient = require('../api/komerzaClient');
const storageService = require('./storageService');
const { createStockHeaderEmbed, createStockProductEmbed, createErrorEmbed } = require('../utils/embeds');
const config = require('../../config');

let monitorInterval = null;
let isUpdating = false;

/**
 * Generates the live stock Discord message payload (header embed + product cards + buttons)
 * @param {string} [guildId]
 */
async function generateStockPayload(guildId = null) {
  const store = storageService.getGuildStore(guildId);
  const storeUrl = store.storeUrl || config.KOMERZA_STORE_URL || 'https://elirakeys.xyz';

  try {
    const res = await komerzaClient.getProducts(store.storeId, store.apiKey);

    if (!res.success || !res.data) {
      console.warn('[Stock Service] Failed to retrieve products from Komerza:', res.error);
      const fallbackEmbed = createErrorEmbed(
        'Stock Feed Sync',
        `Unable to reach store inventory at this moment. You can browse products directly on **[${store.storeName}](${storeUrl})**.`
      );
      return { embeds: [fallbackEmbed], components: [] };
    }

    let products = [];
    if (Array.isArray(res.data)) {
      products = res.data;
    } else if (Array.isArray(res.data.data)) {
      products = res.data.data;
    } else if (Array.isArray(res.data.items)) {
      products = res.data.items;
    } else if (Array.isArray(res.data.products)) {
      products = res.data.products;
    }

    // Filter out unlisted products if visibility === 1 (hidden)
    const displayProducts = products.filter(p => p.visibility !== 1);

    if (displayProducts.length === 0) {
      const emptyHeader = createStockHeaderEmbed(0, Date.now());
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel(`Visit ${store.storeName}`)
          .setStyle(ButtonStyle.Link)
          .setURL(storeUrl)
          .setEmoji('🛍️'),
        new ButtonBuilder()
          .setCustomId('stock_live_refresh')
          .setLabel('Refresh Stock')
          .setStyle(ButtonStyle.Secondary)
          .setEmoji('🔄')
      );
      return { embeds: [emptyHeader], components: [row] };
    }

    // Discord supports up to 10 embeds per message.
    // We use 1 header embed + up to 9 clean product card embeds with their images!
    const headerEmbed = createStockHeaderEmbed(displayProducts.length, Date.now());
    const productEmbeds = displayProducts
      .slice(0, 9)
      .map(p => createStockProductEmbed(p, storeUrl));

    const allEmbeds = [headerEmbed, ...productEmbeds];

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Visit elirakeys.xyz')
        .setStyle(ButtonStyle.Link)
        .setURL(storeUrl)
        .setEmoji('🛍️'),
      new ButtonBuilder()
        .setCustomId('stock_live_refresh')
        .setLabel('Refresh Stock')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('🔄')
    );

    return {
      embeds: allEmbeds,
      components: [row]
    };
  } catch (err) {
    console.error('[Stock Service] Error generating payload:', err);
    return {
      embeds: [createErrorEmbed('Live Stock Sync Error', err.message)],
      components: []
    };
  }
}

/**
 * Update all registered live stock messages across all Discord guilds/channels
 */
async function updateAllLiveMessages(discordClient) {
  if (isUpdating) return;
  isUpdating = true;

  try {
    const monitors = storageService.getLiveStockMonitors();
    if (!monitors || monitors.length === 0) {
      return;
    }

    for (const monitor of monitors) {
      try {
        const channel = await discordClient.channels.fetch(monitor.channelId).catch(() => null);
        if (!channel || !channel.isTextBased()) {
          console.warn(`[Stock Service] Channel ${monitor.channelId} not found or inaccessible. Removing monitor.`);
          storageService.removeLiveStockMonitor(monitor.messageId);
          continue;
        }

        const msg = await channel.messages.fetch(monitor.messageId).catch(() => null);
        if (!msg) {
          console.warn(`[Stock Service] Message ${monitor.messageId} was deleted in channel ${monitor.channelId}. Removing monitor.`);
          storageService.removeLiveStockMonitor(monitor.messageId);
          continue;
        }

        const targetGuildId = monitor.guildId || monitor.guild_id || channel.guildId || null;
        const payload = await generateStockPayload(targetGuildId);
        if (payload && payload.embeds && payload.embeds.length > 0) {
          await msg.edit(payload);
          storageService.updateLiveStockMonitorTimestamp(monitor.messageId);
        }
      } catch (itemErr) {
        // Unknown Message error code in Discord is 10008
        if (itemErr.code === 10008 || itemErr.code === 10003) {
          console.warn(`[Stock Service] Message/Channel no longer exists (${itemErr.code}). Cleaning up.`);
          storageService.removeLiveStockMonitor(monitor.messageId);
        } else {
          console.error(`[Stock Service] Error updating message ${monitor.messageId}:`, itemErr.message);
        }
      }
    }
  } catch (err) {
    console.error('[Stock Service] Error updating live stock messages:', err);
  } finally {
    isUpdating = false;
  }
}

/**
 * Manually update a single live stock message (e.g. on button interaction)
 */
async function updateSingleMessage(discordClient, channelId, messageId, guildId = null) {
  try {
    const channel = await discordClient.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return false;

    const msg = await channel.messages.fetch(messageId).catch(() => null);
    if (!msg) {
      storageService.removeLiveStockMonitor(messageId);
      return false;
    }

    const payload = await generateStockPayload(guildId || channel.guildId);
    await msg.edit(payload);
    storageService.updateLiveStockMonitorTimestamp(messageId);
    return true;
  } catch (err) {
    console.error(`[Stock Service] Failed to update single message ${messageId}:`, err.message);
    return false;
  }
}

/**
 * Start the live stock monitor service background interval
 */
function start(discordClient, intervalSeconds = 60) {
  if (monitorInterval) {
    clearInterval(monitorInterval);
  }

  // Initial sync after a short delay once client is ready
  setTimeout(() => {
    updateAllLiveMessages(discordClient).catch(err => {
      console.error('[Stock Service] Initial sync failed:', err.message);
    });
  }, 4000);

  // Set recurring interval
  monitorInterval = setInterval(() => {
    updateAllLiveMessages(discordClient).catch(err => {
      console.error('[Stock Service] Background interval update failed:', err.message);
    });
  }, Math.max(intervalSeconds, 30) * 1000);

  console.log(`[Stock Service] Live stock monitoring started (interval: ${intervalSeconds}s).`);
}

/**
 * Stop the background interval
 */
function stop() {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
    console.log('[Stock Service] Live stock monitoring stopped.');
  }
}

module.exports = {
  generateStockPayload,
  updateAllLiveMessages,
  updateSingleMessage,
  start,
  stop
};
