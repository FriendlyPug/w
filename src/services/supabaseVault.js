const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const config = require('../../config');
const komerzaClient = require('../api/komerzaClient');

class SupabaseVaultService {
  constructor() {
    this.client = null;
    this.initialized = false;
    this.lastSyncAt = null;
    this.init();
  }

  init() {
    const url = (config.SUPABASE_URL || '').trim();
    const key = (config.SUPABASE_SERVICE_ROLE_KEY || config.SUPABASE_ANON_KEY || '').trim();

    if (!url || !key) {
      this.client = null;
      this.initialized = false;
      return;
    }

    try {
      this.client = createClient(url, key, {
        auth: {
          autoRefreshToken: false,
          persistSession: false
        }
      });
      this.initialized = true;
      console.log('[Supabase Vault] Connected to Supabase License Key Vault.');
    } catch (err) {
      this.client = null;
      this.initialized = false;
      console.error('[Supabase Vault] Initialization failed:', err.message);
    }
  }

  isConfigured() {
    return Boolean(this.initialized && this.client);
  }

  hashKey(keyValue) {
    return crypto
      .createHash('sha256')
      .update(String(keyValue || '').trim())
      .digest('hex');
  }

  ensureClient() {
    if (!this.isConfigured()) {
      throw new Error(
        'Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env and run supabase/schema.sql.'
      );
    }
    return this.client;
  }

  /**
   * Check connection health and retrieve counts for the dashboard
   */
  async getStatus(storeId = null) {
    if (!this.isConfigured()) {
      return {
        connected: false,
        configured: false,
        message: 'Add SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY in .env and run supabase/schema.sql',
        stats: { totalKeys: 0, availableKeys: 0, deliveredKeys: 0, revokedKeys: 0, ordersBackedUp: 0 },
        lastSyncAt: this.lastSyncAt
      };
    }

    try {
      const sb = this.client;

      const buildCount = (table, filterFn) => {
        let q = sb.from(table).select('*', { count: 'exact', head: true });
        if (storeId) q = q.eq('store_id', storeId);
        if (filterFn) q = filterFn(q);
        return q;
      };

      const [totalRes, availRes, delivRes, revRes, ordersRes] = await Promise.all([
        buildCount('license_keys'),
        buildCount('license_keys', q => q.eq('status', 'available')),
        buildCount('license_keys', q => q.eq('status', 'delivered')),
        buildCount('license_keys', q => q.eq('status', 'revoked')),
        buildCount('orders_backup')
      ]);

      if (totalRes.error) {
        return {
          connected: false,
          configured: true,
          error: totalRes.error.message,
          message: 'Supabase reachable, but tables may be missing. Run supabase/schema.sql in SQL Editor.',
          stats: { totalKeys: 0, availableKeys: 0, deliveredKeys: 0, revokedKeys: 0, ordersBackedUp: 0 },
          lastSyncAt: this.lastSyncAt
        };
      }

      return {
        connected: true,
        configured: true,
        usingServiceRole: Boolean(config.SUPABASE_SERVICE_ROLE_KEY),
        stats: {
          totalKeys: totalRes.count || 0,
          availableKeys: availRes.count || 0,
          deliveredKeys: delivRes.count || 0,
          revokedKeys: revRes.count || 0,
          ordersBackedUp: ordersRes.count || 0
        },
        lastSyncAt: this.lastSyncAt
      };
    } catch (err) {
      return {
        connected: false,
        configured: true,
        error: err.message,
        stats: { totalKeys: 0, availableKeys: 0, deliveredKeys: 0, revokedKeys: 0, ordersBackedUp: 0 },
        lastSyncAt: this.lastSyncAt
      };
    }
  }

  /**
   * Register/update a hosted Komerza store in Supabase
   */
  async upsertStore({ guildId, storeId, storeName, storeUrl, ownerDiscordId = '' }) {
    if (!this.isConfigured() || !guildId || !storeId) return null;
    try {
      const { data, error } = await this.client
        .from('vault_stores')
        .upsert(
          {
            guild_id: String(guildId),
            store_id: String(storeId),
            store_name: storeName || 'Komerza Store',
            store_url: storeUrl || '',
            owner_discord_id: ownerDiscordId || ''
          },
          { onConflict: 'guild_id' }
        )
        .select()
        .single();

      if (error) {
        console.warn('[Supabase Vault] upsertStore warning:', error.message);
        return null;
      }
      return data;
    } catch (err) {
      console.warn('[Supabase Vault] upsertStore error:', err.message);
      return null;
    }
  }

  /**
   * Add one or many license keys to Supabase Vault (deduplicated per store)
   */
  async addKeys(entries = []) {
    const sb = this.ensureClient();
    const cleaned = entries
      .map(e => {
        const keyValue = String(e.keyValue || e.key_value || '').trim();
        const storeId = String(e.storeId || e.store_id || config.KOMERZA_STORE_ID || 'default').trim();
        if (!keyValue || !storeId) return null;
        return {
          guild_id: String(e.guildId || e.guild_id || 'default'),
          store_id: storeId,
          product_id: String(e.productId || e.product_id || ''),
          product_name: String(e.productName || e.product_name || 'Unknown Product').slice(0, 200),
          variant_name: String(e.variantName || e.variant_name || '').slice(0, 200),
          key_value: keyValue,
          key_hash: this.hashKey(keyValue),
          status: ['available', 'delivered', 'revoked', 'archived'].includes(e.status) ? e.status : 'available',
          source: ['manual', 'bulk_import', 'komerza_sync', 'webhook'].includes(e.source) ? e.source : 'manual',
          order_id: String(e.orderId || e.order_id || ''),
          customer_email: String(e.customerEmail || e.customer_email || ''),
          notes: String(e.notes || '').slice(0, 500)
        };
      })
      .filter(Boolean);

    if (cleaned.length === 0) {
      return { inserted: 0, total: 0, keys: [] };
    }

    // Deduplicate within the incoming batch
    const uniqueMap = new Map();
    for (const row of cleaned) {
      uniqueMap.set(`${row.store_id}:${row.key_hash}`, row);
    }
    const batch = Array.from(uniqueMap.values());

    // Insert in chunks of 200
    let inserted = 0;
    const savedRows = [];
    for (let i = 0; i < batch.length; i += 200) {
      const chunk = batch.slice(i, i + 200);
      const { data, error } = await sb
        .from('license_keys')
        .upsert(chunk, { onConflict: 'store_id,key_hash', ignoreDuplicates: true })
        .select();

      if (error) {
        throw new Error(`Supabase insert failed: ${error.message}`);
      }
      if (Array.isArray(data)) {
        inserted += data.length;
        savedRows.push(...data);
      }
    }

    return {
      inserted,
      duplicatesSkipped: batch.length - inserted,
      total: batch.length,
      keys: savedRows
    };
  }

  /**
   * List license keys with optional filtering & search
   */
  async listKeys({ storeId, guildId, status, search, product, limit = 100, offset = 0 } = {}) {
    const sb = this.ensureClient();
    let query = sb
      .from('license_keys')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + Math.min(Number(limit) || 100, 500) - 1);

    if (storeId) query = query.eq('store_id', storeId);
    if (guildId) query = query.eq('guild_id', guildId);
    if (status && status !== 'all') query = query.eq('status', status);
    if (product) query = query.ilike('product_name', `%${product}%`);
    if (search) {
      const safe = String(search).replace(/[%,()]/g, '').trim();
      if (safe) {
        query = query.or(
          `product_name.ilike.%${safe}%,variant_name.ilike.%${safe}%,order_id.ilike.%${safe}%,customer_email.ilike.%${safe}%,notes.ilike.%${safe}%,key_value.ilike.%${safe}%`
        );
      }
    }

    const { data, error, count } = await query;
    if (error) {
      throw new Error(`Supabase query failed: ${error.message}`);
    }

    return {
      keys: data || [],
      total: count || 0
    };
  }

  async updateKey(id, updates = {}, storeId = null) {
    const sb = this.ensureClient();
    const allowed = {};
    if (updates.status && ['available', 'delivered', 'revoked', 'archived'].includes(updates.status)) {
      allowed.status = updates.status;
    }
    if (updates.notes !== undefined) allowed.notes = String(updates.notes).slice(0, 500);
    if (updates.productName !== undefined) allowed.product_name = String(updates.productName).slice(0, 200);
    if (updates.variantName !== undefined) allowed.variant_name = String(updates.variantName).slice(0, 200);

    let query = sb.from('license_keys').update(allowed).eq('id', id);
    if (storeId) query = query.eq('store_id', storeId);

    const { data, error } = await query.select().single();
    if (error) throw new Error(error.message);
    return data;
  }

  async deleteKey(id, storeId = null) {
    const sb = this.ensureClient();
    let query = sb.from('license_keys').delete().eq('id', id);
    if (storeId) query = query.eq('store_id', storeId);

    const { error } = await query;
    if (error) throw new Error(error.message);
    return true;
  }

  /**
   * Back up a single Komerza order + extract any delivered license keys into Supabase
   */
  async backupOrder(orderData, { guildId = 'default', storeId, source = 'webhook' } = {}) {
    if (!this.isConfigured() || !orderData) return { backedUp: false, keysAdded: 0 };

    const order = orderData.order || orderData;
    const orderId = order.id || order.orderId || order._id;
    const resolvedStoreId = String(storeId || order.storeId || order.store_id || config.KOMERZA_STORE_ID || 'default');
    if (!orderId) return { backedUp: false, keysAdded: 0 };

    const sb = this.client;
    const customerEmail = order.customer?.emailAddress || order.customer?.email || order.customerEmail || order.email || '';
    const rawDate = order.dateCreated || order.createdAt || order.date || null;
    const parsedDate = rawDate && !isNaN(new Date(rawDate).getTime()) ? new Date(rawDate).toISOString() : null;
    const items = Array.isArray(order.items) ? order.items : [];
    const primaryItem = items[0] || {};
    const productName = primaryItem.productName || primaryItem.name || 'Komerza Product';
    const variantName = primaryItem.variantName || primaryItem.variant || '';

    // 1. Save full order snapshot in orders_backup
    try {
      await sb.from('orders_backup').upsert(
        {
          order_id: String(orderId),
          guild_id: String(guildId || 'default'),
          store_id: resolvedStoreId,
          status: String(order.status || order.orderStatus || 'Unknown'),
          amount: Number(order.amountPaid ?? order.amount ?? order.totalAmount ?? order.total ?? 0) || 0,
          currency: String(order.currencyCode || order.currency || 'USD').toUpperCase(),
          customer_email: customerEmail,
          discord_user_id: String(order.discordUserId || order.discordId || ''),
          items_json: items,
          raw_json: order,
          order_date: parsedDate,
          synced_at: new Date().toISOString()
        },
        { onConflict: 'order_id' }
      );
    } catch (err) {
      console.warn('[Supabase Vault] Order backup error:', err.message);
    }

    // 2. Extract any delivered license keys from deliveredItems
    const deliveredItems = Array.isArray(order.deliveredItems) ? order.deliveredItems : [];
    const keysToStore = [];

    for (const d of deliveredItems) {
      const content = d.content || d.textContent || d.code || d.licenseKey || '';
      const trimmed = String(content).trim();
      if (!trimmed) continue;

      keysToStore.push({
        guildId,
        storeId: resolvedStoreId,
        productId: d.productId || primaryItem.productId || '',
        productName: d.productName || productName,
        variantName: d.variantName || variantName,
        keyValue: trimmed,
        status: String(order.status || '').toLowerCase().includes('refund') ? 'revoked' : 'delivered',
        source,
        orderId: String(orderId),
        customerEmail,
        notes: d.type ? `Type: ${d.type}` : ''
      });
    }

    let keysAdded = 0;
    if (keysToStore.length > 0) {
      try {
        const res = await this.addKeys(keysToStore);
        keysAdded = res.inserted;
      } catch (err) {
        console.warn('[Supabase Vault] Key extract backup error:', err.message);
      }
    }

    return { backedUp: true, keysAdded };
  }

  /**
   * Pull orders & delivered license keys from Komerza API and mirror them into Supabase Vault
   */
  async syncStoreFromKomerza({ guildId = 'default', storeId, apiKey, storeName, storeUrl }) {
    this.ensureClient();
    const resolvedStoreId = String(storeId || config.KOMERZA_STORE_ID || '').trim();
    if (!resolvedStoreId) {
      throw new Error('Missing Komerza Store ID for sync.');
    }

    await this.upsertStore({ guildId, storeId: resolvedStoreId, storeName, storeUrl });

    const ordersRes = await komerzaClient.getOrders(resolvedStoreId, {}, apiKey);
    if (!ordersRes.success) {
      throw new Error(ordersRes.error || 'Failed to fetch orders from Komerza API.');
    }

    let orders = [];
    if (Array.isArray(ordersRes.data)) orders = ordersRes.data;
    else if (Array.isArray(ordersRes.data?.data)) orders = ordersRes.data.data;
    else if (Array.isArray(ordersRes.data?.orders)) orders = ordersRes.data.orders;

    let ordersSynced = 0;
    let keysAdded = 0;

    for (const summary of orders.slice(0, 200)) {
      const orderId = summary.id || summary.orderId || summary._id;
      let fullOrder = summary;

      // If deliveredItems aren't present on the list response, fetch full order details
      if (!Array.isArray(summary.deliveredItems) && orderId) {
        try {
          const detailRes = await komerzaClient.getOrder(orderId, resolvedStoreId, apiKey);
          if (detailRes.success && detailRes.data) {
            fullOrder = detailRes.data;
          }
        } catch {}
      }

      const result = await this.backupOrder(fullOrder, {
        guildId,
        storeId: resolvedStoreId,
        source: 'komerza_sync'
      });

      if (result.backedUp) ordersSynced++;
      keysAdded += result.keysAdded;
    }

    this.lastSyncAt = new Date().toISOString();
    return {
      success: true,
      ordersFound: orders.length,
      ordersSynced,
      keysAdded,
      lastSyncAt: this.lastSyncAt
    };
  }

  /**
   * Export vault keys as JSON or CSV for disaster recovery
   */
  async exportKeys({ storeId, guildId, format = 'json' } = {}) {
    const { keys } = await this.listKeys({ storeId, guildId, limit: 500 });

    if (format === 'csv') {
      const header = ['id', 'store_id', 'guild_id', 'product_name', 'variant_name', 'key_value', 'status', 'source', 'order_id', 'customer_email', 'notes', 'created_at'];
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const rows = keys.map(k => header.map(h => esc(k[h])).join(','));
      return {
        contentType: 'text/csv; charset=utf-8',
        filename: `keyvault-backup-${Date.now()}.csv`,
        body: [header.join(','), ...rows].join('\n')
      };
    }

    return {
      contentType: 'application/json; charset=utf-8',
      filename: `keyvault-backup-${Date.now()}.json`,
      body: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          storeId: storeId || 'all',
          count: keys.length,
          keys
        },
        null,
        2
      )
    };
  }
}

module.exports = new SupabaseVaultService();
