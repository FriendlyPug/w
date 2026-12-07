const fs = require('fs');
const path = require('path');
const config = require('../../config');

const DATA_DIR = path.join(__dirname, '../../data');
const DB_FILE = path.join(DATA_DIR, 'database.sqlite');
const JSON_FILE = path.join(DATA_DIR, 'storage.json');

// Ensure data folder exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

let db = null;
let useSqlite = false;

// Fallback in-memory cache if SQLite is unavailable
let fallbackCache = {
  claims: {},
  processedMessages: {},
  userOrders: {},
  liveStockMonitors: [],
  guildStores: {}
};

// Initialize SQLite database
try {
  let DatabaseSync;
  try {
    DatabaseSync = require('node:sqlite').DatabaseSync;
  } catch {
    // node:sqlite not present
  }

  if (DatabaseSync) {
    db = new DatabaseSync(DB_FILE);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');

    // Create tables
    db.exec(`
      CREATE TABLE IF NOT EXISTS live_stock_monitors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT DEFAULT '',
        channel_id TEXT NOT NULL,
        message_id TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS order_claims (
        order_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        username TEXT,
        email TEXT,
        claimed_at TEXT NOT NULL
      );
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS user_orders (
        user_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        PRIMARY KEY (user_id, order_id)
      );
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS processed_messages (
        message_id TEXT PRIMARY KEY,
        processed_at TEXT NOT NULL
      );
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS guild_stores (
        guild_id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        api_key TEXT DEFAULT '',
        store_url TEXT DEFAULT '',
        store_name TEXT DEFAULT '',
        customer_role_id TEXT DEFAULT '',
        support_role_id TEXT DEFAULT '',
        webhook_secret TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    useSqlite = true;
    console.log(`[Database] SQLite database initialized at ${DB_FILE}`);

    // Migrate any legacy JSON data into SQLite on startup
    migrateFromJson(db);
  } else {
    console.warn('[Database] node:sqlite is not supported in this Node runtime, falling back to JSON storage.');
    loadJsonFallback();
  }
} catch (err) {
  console.error('[Database] Failed to initialize SQLite database, using fallback:', err.message);
  useSqlite = false;
  loadJsonFallback();
}

/**
 * Migrates existing data from storage.json to SQLite if present
 */
function migrateFromJson(sqliteDb) {
  if (!fs.existsSync(JSON_FILE)) return;

  try {
    const raw = fs.readFileSync(JSON_FILE, 'utf8');
    const data = JSON.parse(raw);

    // Migrate liveStockMonitors
    if (Array.isArray(data.liveStockMonitors) && data.liveStockMonitors.length > 0) {
      const stmt = sqliteDb.prepare(`
        INSERT INTO live_stock_monitors (guild_id, channel_id, message_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(message_id) DO UPDATE SET updated_at = excluded.updated_at
      `);
      for (const m of data.liveStockMonitors) {
        if (m.channelId && m.messageId) {
          stmt.run(
            m.guildId || '',
            m.channelId,
            m.messageId,
            m.createdAt || new Date().toISOString(),
            m.updatedAt || new Date().toISOString()
          );
        }
      }
    }

    // Migrate claims
    if (data.claims && typeof data.claims === 'object') {
      const claimStmt = sqliteDb.prepare(`
        INSERT OR IGNORE INTO order_claims (order_id, user_id, username, email, claimed_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const [orderId, claim] of Object.entries(data.claims)) {
        claimStmt.run(
          orderId,
          claim.userId || '',
          claim.username || '',
          claim.email || '',
          claim.claimedAt || new Date().toISOString()
        );
      }
    }

    // Migrate userOrders
    if (data.userOrders && typeof data.userOrders === 'object') {
      const orderStmt = sqliteDb.prepare(`
        INSERT OR IGNORE INTO user_orders (user_id, order_id)
        VALUES (?, ?)
      `);
      for (const [userId, orders] of Object.entries(data.userOrders)) {
        if (Array.isArray(orders)) {
          for (const orderId of orders) {
            orderStmt.run(userId, orderId);
          }
        }
      }
    }

    // Migrate processedMessages
    if (data.processedMessages && typeof data.processedMessages === 'object') {
      const procStmt = sqliteDb.prepare(`
        INSERT OR IGNORE INTO processed_messages (message_id, processed_at)
        VALUES (?, ?)
      `);
      for (const [msgId, time] of Object.entries(data.processedMessages)) {
        procStmt.run(msgId, typeof time === 'string' ? time : new Date().toISOString());
      }
    }
  } catch (err) {
    console.error('[Database] Migration error from storage.json:', err.message);
  }
}

/**
 * Loads JSON fallback into memory
 */
function loadJsonFallback() {
  try {
    if (fs.existsSync(JSON_FILE)) {
      const raw = fs.readFileSync(JSON_FILE, 'utf8');
      fallbackCache = { ...fallbackCache, ...JSON.parse(raw) };
    }
  } catch (err) {
    console.error('[Database] Error loading fallback JSON:', err.message);
  }
}

/**
 * Syncs current data to JSON file as a readable snapshot/backup
 */
function syncBackup() {
  try {
    let snapshot = null;
    if (useSqlite && db) {
      const monitors = db.prepare('SELECT guild_id AS guildId, channel_id AS channelId, message_id AS messageId, created_at AS createdAt, updated_at AS updatedAt FROM live_stock_monitors').all();
      const claimsRows = db.prepare('SELECT order_id AS orderId, user_id AS userId, username, email, claimed_at AS claimedAt FROM order_claims').all();
      const ordersRows = db.prepare('SELECT user_id AS userId, order_id AS orderId FROM user_orders').all();
      const procRows = db.prepare('SELECT message_id AS messageId, processed_at AS processedAt FROM processed_messages').all();

      const claimsMap = {};
      for (const c of claimsRows) {
        claimsMap[c.orderId] = { userId: c.userId, username: c.username, email: c.email, claimedAt: c.claimedAt };
      }

      const userOrdersMap = {};
      for (const o of ordersRows) {
        if (!userOrdersMap[o.userId]) userOrdersMap[o.userId] = [];
        userOrdersMap[o.userId].push(o.orderId);
      }

      const procMap = {};
      for (const p of procRows) {
        procMap[p.messageId] = p.processedAt;
      }

      snapshot = {
        claims: claimsMap,
        processedMessages: procMap,
        userOrders: userOrdersMap,
        liveStockMonitors: monitors,
        lastBackup: new Date().toISOString()
      };
    } else {
      snapshot = fallbackCache;
    }

    fs.writeFileSync(JSON_FILE, JSON.stringify(snapshot, null, 2), 'utf8');
  } catch (err) {
    console.error('[Database] Error saving JSON backup:', err.message);
  }
}

// -------------------------------------------------------------
// Live Stock Monitors Database Operations
// -------------------------------------------------------------

/**
 * Get all monitored live stock messages
 */
function getLiveStockMonitors() {
  if (useSqlite && db) {
    try {
      const rows = db.prepare(`
        SELECT 
          guild_id AS guildId,
          channel_id AS channelId,
          message_id AS messageId,
          created_at AS createdAt,
          updated_at AS updatedAt
        FROM live_stock_monitors
        ORDER BY id ASC
      `).all();
      return rows;
    } catch (err) {
      console.error('[Database] Error reading live stock monitors:', err.message);
      return [];
    }
  }

  return fallbackCache.liveStockMonitors || [];
}

/**
 * Add or update a monitored live stock message
 */
function addLiveStockMonitor({ guildId, channelId, messageId }) {
  if (!channelId || !messageId) return;
  const now = new Date().toISOString();

  if (useSqlite && db) {
    try {
      const stmt = db.prepare(`
        INSERT INTO live_stock_monitors (guild_id, channel_id, message_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(message_id) DO UPDATE SET
          guild_id = excluded.guild_id,
          channel_id = excluded.channel_id,
          updated_at = excluded.updated_at
      `);
      stmt.run(guildId || '', channelId, messageId, now, now);
      syncBackup();
      return;
    } catch (err) {
      console.error('[Database] Error adding live stock monitor:', err.message);
    }
  }

  // Fallback
  const idx = fallbackCache.liveStockMonitors.findIndex(m => m.messageId === messageId);
  if (idx >= 0) {
    fallbackCache.liveStockMonitors[idx].updatedAt = now;
  } else {
    fallbackCache.liveStockMonitors.push({
      guildId: guildId || '',
      channelId,
      messageId,
      createdAt: now,
      updatedAt: now
    });
  }
  syncBackup();
}

/**
 * Remove a live stock message from monitoring
 */
function removeLiveStockMonitor(messageId) {
  if (!messageId) return;

  if (useSqlite && db) {
    try {
      const stmt = db.prepare('DELETE FROM live_stock_monitors WHERE message_id = ?');
      stmt.run(messageId);
      syncBackup();
      return;
    } catch (err) {
      console.error('[Database] Error deleting live stock monitor:', err.message);
    }
  }

  // Fallback
  fallbackCache.liveStockMonitors = fallbackCache.liveStockMonitors.filter(m => m.messageId !== messageId);
  syncBackup();
}

/**
 * Update the last refresh timestamp for a live stock message
 */
function updateLiveStockMonitorTimestamp(messageId) {
  if (!messageId) return;
  const now = new Date().toISOString();

  if (useSqlite && db) {
    try {
      const stmt = db.prepare('UPDATE live_stock_monitors SET updated_at = ? WHERE message_id = ?');
      stmt.run(now, messageId);
      syncBackup();
      return;
    } catch (err) {
      console.error('[Database] Error updating timestamp:', err.message);
    }
  }

  // Fallback
  const item = fallbackCache.liveStockMonitors.find(m => m.messageId === messageId);
  if (item) {
    item.updatedAt = now;
    syncBackup();
  }
}

// -------------------------------------------------------------
// Order Claims & Webhook Idempotency Operations
// -------------------------------------------------------------

/**
 * Checks if an order was already claimed for role assignment.
 */
function isOrderClaimed(orderId) {
  if (!orderId) return false;

  if (useSqlite && db) {
    try {
      const row = db.prepare('SELECT 1 FROM order_claims WHERE order_id = ? LIMIT 1').get(orderId);
      return !!row;
    } catch (err) {
      console.error('[Database] Error checking claim:', err.message);
    }
  }

  return !!fallbackCache.claims[orderId];
}

/**
 * Gets details of a claimed order.
 */
function getClaim(orderId) {
  if (!orderId) return null;

  if (useSqlite && db) {
    try {
      const row = db.prepare(`
        SELECT user_id AS userId, username, email, claimed_at AS claimedAt
        FROM order_claims
        WHERE order_id = ?
        LIMIT 1
      `).get(orderId);
      return row || null;
    } catch (err) {
      console.error('[Database] Error getting claim:', err.message);
      return null;
    }
  }

  return fallbackCache.claims[orderId] || null;
}

/**
 * Records an order claim.
 */
function recordClaim(orderId, userId, username, email) {
  if (!orderId || !userId) return;
  const now = new Date().toISOString();

  if (useSqlite && db) {
    try {
      db.prepare(`
        INSERT OR REPLACE INTO order_claims (order_id, user_id, username, email, claimed_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(orderId, userId, username || '', email || '', now);

      db.prepare(`
        INSERT OR IGNORE INTO user_orders (user_id, order_id)
        VALUES (?, ?)
      `).run(userId, orderId);

      syncBackup();
      return;
    } catch (err) {
      console.error('[Database] Error recording claim:', err.message);
    }
  }

  // Fallback
  fallbackCache.claims[orderId] = { userId, username, email, claimedAt: now };
  if (!fallbackCache.userOrders[userId]) fallbackCache.userOrders[userId] = [];
  if (!fallbackCache.userOrders[userId].includes(orderId)) {
    fallbackCache.userOrders[userId].push(orderId);
  }
  syncBackup();
}

/**
 * Checks if a webhook messageId has already been processed (idempotency).
 */
function hasProcessedMessage(messageId) {
  if (!messageId) return false;

  if (useSqlite && db) {
    try {
      const row = db.prepare('SELECT 1 FROM processed_messages WHERE message_id = ? LIMIT 1').get(messageId);
      return !!row;
    } catch (err) {
      console.error('[Database] Error checking messageId:', err.message);
    }
  }

  return !!fallbackCache.processedMessages[messageId];
}

/**
 * Marks a webhook messageId as processed.
 */
function markMessageProcessed(messageId) {
  if (!messageId) return;
  const now = new Date().toISOString();

  if (useSqlite && db) {
    try {
      db.prepare(`
        INSERT OR IGNORE INTO processed_messages (message_id, processed_at)
        VALUES (?, ?)
      `).run(messageId, now);
      syncBackup();
      return;
    } catch (err) {
      console.error('[Database] Error marking message processed:', err.message);
    }
  }

  fallbackCache.processedMessages[messageId] = now;
  syncBackup();
}

/**
 * Retrieves all order claims from storage (sorted newest first).
 * @returns {Array<{orderId: string, userId: string, username: string, email: string, claimedAt: string}>}
 */
function getAllClaims() {
  if (useSqlite && db) {
    try {
      const rows = db.prepare(`
        SELECT order_id AS orderId, user_id AS userId, username, email, claimed_at AS claimedAt
        FROM order_claims
        ORDER BY claimed_at DESC
      `).all();
      return rows || [];
    } catch (err) {
      console.error('[Database] Error fetching all claims:', err.message);
      return [];
    }
  }

  return Object.entries(fallbackCache.claims || {}).map(([orderId, claim]) => ({
    orderId,
    userId: claim.userId,
    username: claim.username || '',
    email: claim.email || '',
    claimedAt: claim.claimedAt || ''
  })).sort((a, b) => new Date(b.claimedAt) - new Date(a.claimedAt));
}

/**
 * Removes an order claim from storage.
 */
function removeClaim(orderId) {
  if (!orderId) return;

  if (useSqlite && db) {
    try {
      db.prepare('DELETE FROM order_claims WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM user_orders WHERE order_id = ?').run(orderId);
      syncBackup();
      return true;
    } catch (err) {
      console.error('[Database] Error removing claim:', err.message);
      return false;
    }
  }

  delete fallbackCache.claims[orderId];
  syncBackup();
  return true;
}

/**
 * Returns summary counts of stored data.
 */
function getDatabaseStats() {
  let claimsCount = 0;
  let processedCount = 0;
  let monitorsCount = 0;

  if (useSqlite && db) {
    try {
      const rowClaims = db.prepare('SELECT COUNT(*) AS c FROM order_claims').get();
      claimsCount = rowClaims?.c || 0;
      const rowProc = db.prepare('SELECT COUNT(*) AS c FROM processed_messages').get();
      processedCount = rowProc?.c || 0;
      const rowMon = db.prepare('SELECT COUNT(*) AS c FROM live_stock_monitors').get();
      monitorsCount = rowMon?.c || 0;
    } catch (err) {
      console.error('[Database] Error getting database stats:', err.message);
    }
  } else {
    claimsCount = Object.keys(fallbackCache.claims || {}).length;
    processedCount = Object.keys(fallbackCache.processedMessages || {}).length;
    monitorsCount = (fallbackCache.liveStockMonitors || []).length;
  }

  return {
    engine: useSqlite ? 'SQLite' : 'JSON/In-Memory Fallback',
    claimsCount,
    processedCount,
    monitorsCount
  };
}

/**
 * Retrieves the Komerza store configuration for a specific Discord guild.
 * If the guild has not configured a custom store, it falls back to the master Elira Keys store.
 * @param {string} [guildId] Discord Guild ID
 * @returns {object} Store configuration
 */
function getGuildStore(guildId) {
  const fallback = {
    guildId: guildId || null,
    storeId: config.KOMERZA_STORE_ID,
    apiKey: config.KOMERZA_API_KEY,
    storeUrl: config.KOMERZA_STORE_URL || 'https://elirakeys.xyz',
    storeName: 'elirakeys.xyz (Flagship)',
    customerRoleId: config.CUSTOMER_ROLE_ID,
    supportRoleId: config.SUPPORT_ROLE_ID,
    webhookSecret: config.KOMERZA_WEBHOOK_SECRET,
    isCustom: false
  };

  if (!guildId) return fallback;

  if (useSqlite && db) {
    try {
      const row = db.prepare(`
        SELECT guild_id, store_id, api_key, store_url, store_name, customer_role_id, support_role_id, webhook_secret
        FROM guild_stores
        WHERE guild_id = ?
        LIMIT 1
      `).get(guildId);

      if (row) {
        return {
          guildId,
          storeId: row.store_id || config.KOMERZA_STORE_ID,
          apiKey: row.api_key || config.KOMERZA_API_KEY,
          storeUrl: row.store_url || config.KOMERZA_STORE_URL || 'https://elirakeys.xyz',
          storeName: row.store_name || 'Komerza Store',
          customerRoleId: row.customer_role_id || config.CUSTOMER_ROLE_ID,
          supportRoleId: row.support_role_id || config.SUPPORT_ROLE_ID,
          webhookSecret: row.webhook_secret || config.KOMERZA_WEBHOOK_SECRET,
          isCustom: true
        };
      }
    } catch (err) {
      console.error('[Database] Error fetching guild store:', err.message);
    }
  }

  const cached = fallbackCache.guildStores?.[guildId];
  if (cached) {
    return {
      guildId,
      storeId: cached.storeId || config.KOMERZA_STORE_ID,
      apiKey: cached.apiKey || config.KOMERZA_API_KEY,
      storeUrl: cached.storeUrl || config.KOMERZA_STORE_URL || 'https://elirakeys.xyz',
      storeName: cached.storeName || 'Komerza Store',
      customerRoleId: cached.customerRoleId || config.CUSTOMER_ROLE_ID,
      supportRoleId: cached.supportRoleId || config.SUPPORT_ROLE_ID,
      webhookSecret: cached.webhookSecret || config.KOMERZA_WEBHOOK_SECRET,
      isCustom: true
    };
  }

  return fallback;
}

/**
 * Configure or update a custom Komerza store for a Discord guild.
 * @param {string} guildId
 * @param {object} storeData
 */
function setGuildStore(guildId, storeData = {}) {
  if (!guildId || !storeData.storeId) return false;
  const now = new Date().toISOString();

  const storeId = storeData.storeId.trim();
  const apiKey = (storeData.apiKey || '').trim();
  const storeUrl = (storeData.storeUrl || '').trim();
  const storeName = (storeData.storeName || '').trim();
  const customerRoleId = (storeData.customerRoleId || '').trim();
  const supportRoleId = (storeData.supportRoleId || '').trim();
  const webhookSecret = (storeData.webhookSecret || '').trim();

  if (useSqlite && db) {
    try {
      db.prepare(`
        INSERT INTO guild_stores (guild_id, store_id, api_key, store_url, store_name, customer_role_id, support_role_id, webhook_secret, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET
          store_id = excluded.store_id,
          api_key = CASE WHEN excluded.api_key != '' THEN excluded.api_key ELSE guild_stores.api_key END,
          store_url = CASE WHEN excluded.store_url != '' THEN excluded.store_url ELSE guild_stores.store_url END,
          store_name = CASE WHEN excluded.store_name != '' THEN excluded.store_name ELSE guild_stores.store_name END,
          customer_role_id = CASE WHEN excluded.customer_role_id != '' THEN excluded.customer_role_id ELSE guild_stores.customer_role_id END,
          support_role_id = CASE WHEN excluded.support_role_id != '' THEN excluded.support_role_id ELSE guild_stores.support_role_id END,
          webhook_secret = CASE WHEN excluded.webhook_secret != '' THEN excluded.webhook_secret ELSE guild_stores.webhook_secret END,
          updated_at = excluded.updated_at
      `).run(guildId, storeId, apiKey, storeUrl, storeName, customerRoleId, supportRoleId, webhookSecret, now, now);

      syncBackup();
      return true;
    } catch (err) {
      console.error('[Database] Error setting guild store:', err.message);
      return false;
    }
  }

  if (!fallbackCache.guildStores) fallbackCache.guildStores = {};
  fallbackCache.guildStores[guildId] = {
    guildId,
    storeId,
    apiKey,
    storeUrl,
    storeName,
    customerRoleId,
    supportRoleId,
    webhookSecret,
    updatedAt: now
  };
  syncBackup();
  return true;
}

/**
 * Remove custom store configuration for a guild, resetting it back to default Elira store.
 */
function deleteGuildStore(guildId) {
  if (!guildId) return false;

  if (useSqlite && db) {
    try {
      db.prepare('DELETE FROM guild_stores WHERE guild_id = ?').run(guildId);
      syncBackup();
      return true;
    } catch (err) {
      console.error('[Database] Error deleting guild store:', err.message);
      return false;
    }
  }

  if (fallbackCache.guildStores) {
    delete fallbackCache.guildStores[guildId];
    syncBackup();
  }
  return true;
}

/**
 * Retrieve all registered custom guild stores.
 */
function getAllGuildStores() {
  if (useSqlite && db) {
    try {
      const rows = db.prepare(`
        SELECT guild_id AS guildId, store_id AS storeId, store_url AS storeUrl, store_name AS storeName,
               customer_role_id AS customerRoleId, support_role_id AS supportRoleId, created_at AS createdAt, updated_at AS updatedAt
        FROM guild_stores
        ORDER BY updated_at DESC
      `).all();
      return rows || [];
    } catch (err) {
      console.error('[Database] Error getting all guild stores:', err.message);
      return [];
    }
  }

  return Object.values(fallbackCache.guildStores || {});
}

module.exports = {
  isOrderClaimed,
  getClaim,
  getAllClaims,
  removeClaim,
  recordClaim,
  hasProcessedMessage,
  markMessageProcessed,
  getLiveStockMonitors,
  addLiveStockMonitor,
  removeLiveStockMonitor,
  updateLiveStockMonitorTimestamp,
  getDatabaseStats,
  getGuildStore,
  setGuildStore,
  deleteGuildStore,
  getAllGuildStores,
  syncBackup
};
