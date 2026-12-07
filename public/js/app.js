/**
 * Main Webpanel Application Client Logic
 * Handles interactive tabs, live polling, modals, embed builder, and API requests.
 */

class KomerzaApp {
  constructor() {
    this.currentTab = 'tab-overview';
    this.selectedGuildId = '';
    this.channels = [];
    this.products = [];
    this.monitors = [];
    this.claims = [];
    this.guilds = [];
    this.stores = [];
    this.pollInterval = null;
    this.activeOrder = null;

    this.init();
  }

  async init() {
    this.bindNavigation();
    this.bindHeaderActions();
    this.bindStoreSwitcher();
    this.bindStoreSetupForm();
    this.bindOrderSearch();
    this.bindEmbedComposer();
    this.bindPresenceForm();
    this.bindRoleActions();
    this.bindClaimsSearch();

    // Initial loads
    await this.loadStoresList();
    await this.fetchStats();
    await this.loadChannels();
    await this.loadOverviewLogs();
    await this.loadConfig();

    // Periodic live status polling (every 10 seconds)
    this.pollInterval = setInterval(() => {
      this.fetchStats();
    }, 10000);
  }

  // -------------------------------------------------------------
  // NAVIGATION & TAB SWITCHING
  // -------------------------------------------------------------
  bindNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach((item) => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        const targetTab = item.getAttribute('data-tab');
        if (!targetTab) return;

        navItems.forEach((i) => i.classList.remove('active'));
        item.classList.add('active');

        document.querySelectorAll('.tab-content').forEach((tab) => {
          tab.classList.remove('active');
        });

        const activeSection = document.getElementById(targetTab);
        if (activeSection) {
          activeSection.classList.add('active');
        }

        const titleText = item.querySelector('span:last-child')?.textContent || 'Dashboard';
        const titleEl = document.getElementById('current-view-title');
        if (titleEl) titleEl.textContent = titleText;

        this.currentTab = targetTab;
        this.onTabActivated(targetTab);
      });
    });
  }

  onTabActivated(tabId) {
    if (tabId === 'tab-orders') {
      this.loadRecentOrders();
    } else if (tabId === 'tab-claims') {
      this.loadClaims();
    } else if (tabId === 'tab-products') {
      this.loadProducts();
      this.loadLiveStockMonitors();
    } else if (tabId === 'tab-roles') {
      this.loadStaffMembers();
    } else if (tabId === 'tab-uptime') {
      this.probeWebsite();
    } else if (tabId === 'tab-logs') {
      this.loadAuditLogs();
    } else if (tabId === 'tab-store-setup') {
      this.loadStoreSetup();
    }
  }

  bindHeaderActions() {
    const quickStockBtn = document.getElementById('quick-stock-sync-btn');
    if (quickStockBtn) {
      quickStockBtn.addEventListener('click', () => this.syncAllStockMonitors());
    }

    const quickCmdBtn = document.getElementById('quick-cmd-sync-btn');
    if (quickCmdBtn) {
      quickCmdBtn.addEventListener('click', () => this.syncCommands(true));
    }
  }

  // -------------------------------------------------------------
  // MULTI-TENANT STORE SWITCHER & SETUP
  // -------------------------------------------------------------
  bindStoreSwitcher() {
    const select = document.getElementById('active-store-select');
    if (select) {
      select.addEventListener('change', () => {
        this.selectedGuildId = select.value;
        const selectedText = select.options[select.selectedIndex]?.text || 'Default';
        this.showToast(`Switched active store context to: ${selectedText}`, 'info');

        // Refresh currently active tab
        this.onTabActivated(this.currentTab);
      });
    }
  }

  async loadStoresList() {
    try {
      const res = await window.authFetch('/api/stores');
      if (!res.ok) return;
      const stores = await res.json();
      this.stores = Array.isArray(stores) ? stores : [];

      const select = document.getElementById('active-store-select');
      if (select) {
        const curVal = this.selectedGuildId;
        select.innerHTML = this.stores.map((s) => {
          const val = s.guildId || '';
          return `<option value="${escapeHtml(val)}" ${val === curVal ? 'selected' : ''}>${escapeHtml(s.name)}</option>`;
        }).join('');
      }
    } catch (err) {
      console.warn('Failed to load stores list:', err);
    }
  }

  bindStoreSetupForm() {
    const guildSelect = document.getElementById('setup-guild-select');
    if (guildSelect) {
      guildSelect.addEventListener('change', () => {
        const gId = guildSelect.value;
        if (gId) {
          this.loadGuildStoreConfig(gId);
        }
      });
    }

    const testBtn = document.getElementById('btn-test-store');
    if (testBtn) {
      testBtn.addEventListener('click', () => this.testStoreConnection());
    }

    const saveBtn = document.getElementById('btn-save-store');
    if (saveBtn) {
      saveBtn.addEventListener('click', () => this.saveStoreConnection());
    }

    const resetBtn = document.getElementById('btn-reset-store');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => this.resetStoreConnection());
    }
  }

  async loadStoreSetup() {
    try {
      const res = await window.authFetch('/api/guilds');
      if (res.ok) {
        this.guilds = await res.json();
        const guildSelect = document.getElementById('setup-guild-select');
        if (guildSelect) {
          if (!Array.isArray(this.guilds) || this.guilds.length === 0) {
            guildSelect.innerHTML = '<option value="">No servers found in bot cache</option>';
          } else {
            guildSelect.innerHTML = '<option value="">Select a Discord server to configure...</option>' +
              this.guilds.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)} (${g.id})</option>`).join('');

            if (this.selectedGuildId) {
              guildSelect.value = this.selectedGuildId;
              this.loadGuildStoreConfig(this.selectedGuildId);
            } else if (this.guilds.length > 0) {
              guildSelect.value = this.guilds[0].id;
              this.loadGuildStoreConfig(this.guilds[0].id);
            }
          }
        }
      }
    } catch (err) {
      console.warn('Failed to load guilds for store setup:', err);
    }
  }

  async loadGuildStoreConfig(guildId) {
    if (!guildId) return;
    try {
      const res = await window.authFetch(`/api/store/config?guildId=${encodeURIComponent(guildId)}`);
      if (!res.ok) return;
      const store = await res.json();

      const storeIdInput = document.getElementById('setup-store-id');
      if (storeIdInput) storeIdInput.value = store.storeId || '';

      const apiKeyInput = document.getElementById('setup-api-key');
      if (apiKeyInput) apiKeyInput.value = store.apiKey || '';

      const nameInput = document.getElementById('setup-store-name');
      if (nameInput) nameInput.value = store.storeName || '';

      const urlInput = document.getElementById('setup-store-url');
      if (urlInput) urlInput.value = store.storeUrl || 'https://elirakeys.xyz';

      const roleInput = document.getElementById('setup-customer-role');
      if (roleInput) roleInput.value = store.customerRoleId || '';

      const secInput = document.getElementById('setup-webhook-secret');
      if (secInput) secInput.value = store.webhookSecret || '';

      const webhookBox = document.getElementById('webhook-example-url');
      if (webhookBox) {
        webhookBox.textContent = `${window.location.origin}/webhook/${guildId}`;
      }
    } catch (err) {
      console.warn('Failed to load store config for guild:', err);
    }
  }

  async testStoreConnection() {
    const storeId = document.getElementById('setup-store-id')?.value.trim();
    const apiKey = document.getElementById('setup-api-key')?.value.trim();

    if (!storeId) {
      this.showToast('Please enter a Komerza Store ID to test.', 'error');
      return;
    }

    const testBtn = document.getElementById('btn-test-store');
    if (testBtn) {
      testBtn.disabled = true;
      testBtn.textContent = 'Testing API...';
    }

    const resultBox = document.getElementById('store-test-result-box');
    try {
      const res = await window.authFetch('/api/store/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storeId, apiKey })
      });
      const data = await res.json();

      if (resultBox) {
        resultBox.style.display = 'flex';
        if (data.success) {
          resultBox.className = 'store-status-card connected';
          document.getElementById('store-test-icon').textContent = '✅';
          document.getElementById('store-test-title').textContent = `Connected: ${data.storeName}`;
          document.getElementById('store-test-desc').textContent = `Live Komerza API verified. Mode: ${data.authenticated ? 'Authenticated API Key' : 'Public Storefront'}.`;
          document.getElementById('store-test-name').textContent = data.storeName;
          document.getElementById('store-test-count').textContent = data.productsCount;
          document.getElementById('store-test-ping').textContent = `${data.latencyMs}ms`;
          this.showToast(`Komerza connection verified! (${data.productsCount} products, ${data.latencyMs}ms)`, 'success');
        } else {
          resultBox.className = 'store-status-card error';
          document.getElementById('store-test-icon').textContent = '⚠️';
          document.getElementById('store-test-title').textContent = 'Connection Issue';
          document.getElementById('store-test-desc').textContent = data.error || 'Could not verify store credentials with Komerza API.';
          this.showToast(`Connection failed: ${data.error}`, 'error');
        }
      }
    } catch (err) {
      this.showToast(`Test error: ${err.message}`, 'error');
    } finally {
      if (testBtn) {
        testBtn.disabled = false;
        testBtn.textContent = '🔌 Test Connection';
      }
    }
  }

  async saveStoreConnection() {
    const guildSelect = document.getElementById('setup-guild-select');
    const guildId = guildSelect?.value;
    const storeId = document.getElementById('setup-store-id')?.value.trim();
    const apiKey = document.getElementById('setup-api-key')?.value.trim();
    const storeName = document.getElementById('setup-store-name')?.value.trim();
    const storeUrl = document.getElementById('setup-store-url')?.value.trim();
    const customerRoleId = document.getElementById('setup-customer-role')?.value.trim();
    const webhookSecret = document.getElementById('setup-webhook-secret')?.value.trim();

    if (!guildId) {
      this.showToast('Please select a target Discord server.', 'error');
      return;
    }

    if (!storeId) {
      this.showToast('Komerza Store ID is required.', 'error');
      return;
    }

    const saveBtn = document.getElementById('btn-save-store');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
    }

    try {
      const res = await window.authFetch('/api/store/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guildId,
          storeId,
          apiKey,
          storeName: storeName || 'Komerza Store',
          storeUrl: storeUrl || 'https://elirakeys.xyz',
          customerRoleId,
          webhookSecret
        })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(`Store settings saved for ${data.store?.storeName || 'Server'}!`, 'success');
        await this.loadStoresList();
        this.selectedGuildId = guildId;
        const storeSelect = document.getElementById('active-store-select');
        if (storeSelect) storeSelect.value = guildId;
      } else {
        this.showToast(`Save failed: ${data.error}`, 'error');
      }
    } catch (err) {
      this.showToast(`Save error: ${err.message}`, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Save Store Connection';
      }
    }
  }

  async resetStoreConnection() {
    const guildSelect = document.getElementById('setup-guild-select');
    const guildId = guildSelect?.value;

    if (!guildId) {
      this.showToast('Please select a target Discord server.', 'error');
      return;
    }

    if (!confirm('Reset this server to use the default elirakeys.xyz flagship store?')) return;

    try {
      const res = await window.authFetch('/api/store/config', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guildId })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast('Store reset to default elirakeys.xyz flagship store', 'success');
        await this.loadStoresList();
        await this.loadGuildStoreConfig(guildId);
      } else {
        this.showToast(`Reset failed: ${data.error}`, 'error');
      }
    } catch (err) {
      this.showToast(`Reset error: ${err.message}`, 'error');
    }
  }

  // -------------------------------------------------------------
  // STATS & POLLING
  // -------------------------------------------------------------
  async fetchStats() {
    try {
      const res = await window.authFetch('/api/stats');
      if (!res.ok) return;
      const data = await res.json();

      // Update KPI cards
      const pingEl = document.getElementById('stat-ping');
      if (pingEl) pingEl.textContent = `${data.bot.wsPingMs} ms`;

      const uptimeEl = document.getElementById('stat-uptime');
      if (uptimeEl) uptimeEl.textContent = this.formatDuration(data.bot.uptimeSeconds);

      const claimsEl = document.getElementById('stat-claims');
      if (claimsEl) claimsEl.textContent = data.database.claimsCount || 0;

      const monitorsEl = document.getElementById('stat-monitors');
      if (monitorsEl) monitorsEl.textContent = data.liveMonitorsCount || 0;

      // Update sidebar badge
      const badgeClaims = document.getElementById('badge-claims-count');
      if (badgeClaims) badgeClaims.textContent = data.database.claimsCount || 0;

      // Update Header live indicator
      const headerStatus = document.getElementById('header-bot-status');
      if (headerStatus) {
        headerStatus.innerHTML = `Bot Online &bull; Ping: <strong>${data.bot.wsPingMs}ms</strong>`;
      }

      // Update Environment table
      const ramEl = document.getElementById('overview-ram');
      if (ramEl) ramEl.textContent = `${data.bot.memoryRssMb} MB RSS (${data.bot.memoryHeapMb} MB Heap)`;

      const guildsCountEl = document.getElementById('overview-guilds-count');
      if (guildsCountEl) guildsCountEl.textContent = `${data.bot.guildsCount} Servers`;

      const membersCountEl = document.getElementById('overview-members-count');
      if (membersCountEl) membersCountEl.textContent = `${data.bot.usersCount} Members`;

      const dbEngineEl = document.getElementById('overview-db-engine');
      if (dbEngineEl) dbEngineEl.textContent = data.database.engine;

      const webStatusEl = document.getElementById('overview-web-status');
      if (webStatusEl) {
        if (data.uptime.state === 'down') {
          webStatusEl.className = 'badge badge-danger';
          webStatusEl.textContent = 'Offline';
        } else {
          webStatusEl.className = 'badge badge-success';
          webStatusEl.textContent = data.uptime.lastStatus || 'Active';
        }
      }

      const cmdBadge = document.getElementById('commands-count-badge');
      if (cmdBadge) cmdBadge.textContent = `${data.bot.commandsCount} Commands Loaded`;
    } catch (err) {
      console.warn('Failed to fetch stats:', err);
    }
  }

  // -------------------------------------------------------------
  // STORE & ORDERS
  // -------------------------------------------------------------
  bindOrderSearch() {
    const searchForm = document.getElementById('order-search-form');
    if (searchForm) {
      searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const query = document.getElementById('order-search-input').value.trim();
        if (!query) return;

        const btn = document.getElementById('order-search-btn');
        btn.disabled = true;
        btn.textContent = 'Searching...';

        try {
          const res = await window.authFetch(`/api/store/orders?query=${encodeURIComponent(query)}`);
          const data = await res.json();

          if (data.success && data.orders && data.orders.length > 0) {
            this.displaySingleOrder(data.orders[0]);
            this.showToast(`Found order #${data.orders[0].id.substring(0, 8)}`, 'success');
          } else {
            // Try fetching by exact order ID
            const singleRes = await window.authFetch(`/api/store/order/${encodeURIComponent(query)}`);
            const singleData = await singleRes.json();
            if (singleData.success && singleData.data) {
              this.displaySingleOrder(singleData.data);
              this.showToast('Order retrieved successfully', 'success');
            } else {
              this.showToast('No orders found matching this query.', 'error');
            }
          }
        } catch (err) {
          this.showToast(`Search error: ${err.message}`, 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Search Order';
        }
      });
    }

    // Deliver action
    const deliverBtn = document.getElementById('order-action-deliver');
    if (deliverBtn) {
      deliverBtn.addEventListener('click', async () => {
        if (!this.activeOrder) return;
        if (!confirm(`Force deliver order #${this.activeOrder.id}?`)) return;

        deliverBtn.disabled = true;
        deliverBtn.textContent = 'Delivering...';

        try {
          const res = await window.authFetch(`/api/store/order/${this.activeOrder.id}/deliver`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guildId: this.selectedGuildId })
          });
          const data = await res.json();
          if (data.success) {
            this.showToast(`Order #${this.activeOrder.id.substring(0, 8)} marked as delivered!`, 'success');
            this.loadRecentOrders();
          } else {
            this.showToast(`Delivery failed: ${data.error}`, 'error');
          }
        } catch (err) {
          this.showToast(`Delivery error: ${err.message}`, 'error');
        } finally {
          deliverBtn.disabled = false;
          deliverBtn.textContent = '🚀 Force Deliver Order';
        }
      });
    }

    // Refund action (Owner only)
    const refundBtn = document.getElementById('order-action-refund');
    if (refundBtn) {
      refundBtn.addEventListener('click', async () => {
        if (!this.activeOrder) return;
        if (!confirm(`CRITICAL: Are you sure you want to refund order #${this.activeOrder.id}? This will reverse the payment.`)) return;

        refundBtn.disabled = true;
        refundBtn.textContent = 'Refunding...';

        try {
          const res = await window.authFetch(`/api/store/order/${this.activeOrder.id}/refund`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guildId: this.selectedGuildId })
          });
          const data = await res.json();
          if (data.success) {
            this.showToast(`Order #${this.activeOrder.id.substring(0, 8)} refunded successfully!`, 'success');
            this.loadRecentOrders();
          } else {
            this.showToast(`Refund error: ${data.error}`, 'error');
          }
        } catch (err) {
          this.showToast(`Refund failed: ${err.message}`, 'error');
        } finally {
          refundBtn.disabled = false;
          refundBtn.textContent = '⚠️ Refund Order (Owner Only)';
        }
      });
    }

    // Grant Role action for order
    const grantRoleBtn = document.getElementById('order-action-grant-role');
    if (grantRoleBtn) {
      grantRoleBtn.addEventListener('click', () => {
        if (!this.activeOrder) return;
        const discordId = this.activeOrder.discordUserId || this.activeOrder.discordId || this.activeOrder.customer?.discordId;
        const userIdInput = prompt('Enter Discord User ID to grant Customer Role to:', discordId || '');
        if (userIdInput) {
          this.grantRole(userIdInput.trim(), 'customer');
        }
      });
    }
  }

  displaySingleOrder(order) {
    this.activeOrder = order;
    const card = document.getElementById('order-lookup-result');
    if (!card) return;

    card.style.display = 'block';
    document.getElementById('order-card-id').textContent = `Order #${order.id}`;
    const email = order.customerEmail || order.email || order.customer?.email || 'No email provided';
    document.getElementById('order-card-email').textContent = email;

    const statusEl = document.getElementById('order-card-status');
    const status = (order.status || 'completed').toLowerCase();
    statusEl.textContent = status.toUpperCase();

    if (status === 'completed' || status === 'delivered') {
      statusEl.className = 'badge badge-success';
    } else if (status === 'refunded' || status === 'cancelled') {
      statusEl.className = 'badge badge-danger';
    } else {
      statusEl.className = 'badge badge-warning';
    }

    const price = order.amount !== undefined ? order.amount : (order.total !== undefined ? order.total : (order.price || '0.00'));
    const currency = order.currencyCode || order.currency || 'USD';
    document.getElementById('order-card-price').textContent = `${price} ${currency}`;
    document.getElementById('order-card-gateway').textContent = order.gateway || order.paymentMethod || 'Credit / Crypto';
  }

  async loadRecentOrders() {
    const tbody = document.getElementById('orders-table-body');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 24px;">Loading store orders...</td></tr>';

    try {
      const url = this.selectedGuildId ? `/api/store/orders?guildId=${encodeURIComponent(this.selectedGuildId)}` : '/api/store/orders';
      const res = await window.authFetch(url);
      const data = await res.json();

      if (!data.success || !data.orders || data.orders.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 24px;">No recent orders recorded in this store.</td></tr>';
        return;
      }

      tbody.innerHTML = data.orders.slice(0, 20).map((order) => {
        const idShort = order.id ? order.id.substring(0, 8) + '...' : 'N/A';
        const email = order.customerEmail || order.email || order.customer?.email || 'N/A';
        const price = order.amount !== undefined ? `${order.amount} ${order.currencyCode || 'USD'}` : (order.total !== undefined ? `${order.total} ${order.currency || 'USD'}` : '$0.00');
        const status = (order.status || 'COMPLETED').toLowerCase();
        const dateStr = order.createdAt ? new Date(order.createdAt).toLocaleDateString() : 'Recent';

        let badgeClass = 'badge-success';
        if (status.includes('refund') || status.includes('cancel')) badgeClass = 'badge-danger';
        if (status.includes('pend') || status.includes('hold')) badgeClass = 'badge-warning';

        return `
          <tr>
            <td><code class="font-mono">${escapeHtml(idShort)}</code></td>
            <td>${escapeHtml(email)}</td>
            <td style="font-weight: 700; color: var(--accent-emerald);">${escapeHtml(price)}</td>
            <td><span class="badge ${badgeClass}">${escapeHtml(status.toUpperCase())}</span></td>
            <td style="color: var(--text-muted);">${escapeHtml(dateStr)}</td>
            <td>
              <button class="btn btn-secondary btn-sm" onclick='app.displaySingleOrder(${JSON.stringify(order).replace(/'/g, "&apos;")})'>Inspect</button>
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: #f87171; padding: 24px;">Failed to load orders: ${err.message}</td></tr>`;
    }
  }

  // -------------------------------------------------------------
  // CLAIMS REGISTRY
  // -------------------------------------------------------------
  bindClaimsSearch() {
    const input = document.getElementById('claims-search-input');
    if (input) {
      input.addEventListener('input', (e) => {
        const query = e.target.value.toLowerCase().trim();
        this.renderClaimsTable(query);
      });
    }
  }

  async loadClaims() {
    try {
      const res = await window.authFetch('/api/claims');
      const data = await res.json();
      this.claims = data.claims || [];
      this.renderClaimsTable();
    } catch (err) {
      console.warn('Failed to load claims:', err);
    }
  }

  renderClaimsTable(filterQuery = '') {
    const tbody = document.getElementById('claims-table-body');
    if (!tbody) return;

    let list = this.claims;
    if (filterQuery) {
      list = list.filter((c) =>
        (c.orderId && c.orderId.toLowerCase().includes(filterQuery)) ||
        (c.userId && c.userId.toLowerCase().includes(filterQuery)) ||
        (c.username && c.username.toLowerCase().includes(filterQuery)) ||
        (c.email && c.email.toLowerCase().includes(filterQuery))
      );
    }

    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 24px;">No claims matching filter.</td></tr>';
      return;
    }

    const isOwner = window.userPermissions?.isOwner;

    tbody.innerHTML = list.map((claim) => `
      <tr>
        <td><code class="font-mono">${escapeHtml(claim.orderId)}</code></td>
        <td><strong>${escapeHtml(claim.username || 'User')}</strong></td>
        <td><code class="font-mono" style="color: var(--text-muted);">${escapeHtml(claim.userId)}</code></td>
        <td>${escapeHtml(claim.email || 'N/A')}</td>
        <td style="color: var(--text-muted); font-size: 12px;">${claim.claimedAt ? new Date(claim.claimedAt).toLocaleString() : 'N/A'}</td>
        <td class="owner-only" style="${isOwner ? '' : 'display: none;'}">
          <button class="btn btn-danger btn-sm" onclick="app.deleteClaim('${escapeHtml(claim.orderId)}')">Delete</button>
        </td>
      </tr>
    `).join('');
  }

  async deleteClaim(orderId) {
    if (!confirm(`Delete claim record for order ${orderId}? This allows the customer to claim the role again.`)) return;

    try {
      const res = await window.authFetch(`/api/claims/${encodeURIComponent(orderId)}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        this.showToast('Claim record deleted', 'success');
        this.loadClaims();
        this.fetchStats();
      } else {
        this.showToast('Failed to delete claim', 'error');
      }
    } catch (err) {
      this.showToast(`Error: ${err.message}`, 'error');
    }
  }

  // -------------------------------------------------------------
  // PRODUCTS & LIVE STOCK MONITORS
  // -------------------------------------------------------------
  async loadProducts() {
    const grid = document.getElementById('products-catalog-grid');
    if (!grid) return;

    grid.innerHTML = '<p style="color: var(--text-muted);">Loading products from Komerza API...</p>';

    try {
      const url = this.selectedGuildId ? `/api/store/products?guildId=${encodeURIComponent(this.selectedGuildId)}` : '/api/store/products';
      const res = await window.authFetch(url);
      const data = await res.json();
      this.products = data.products || [];
      const storeUrl = data.storeUrl || 'https://elirakeys.xyz';
      const storeName = data.storeName || 'Komerza Store';

      const countLabel = document.getElementById('products-count-label');
      if (countLabel) countLabel.textContent = this.products.length;

      if (this.products.length === 0) {
        grid.innerHTML = `<p style="color: var(--text-muted);">No products found in ${escapeHtml(storeName)} inventory.</p>`;
        return;
      }

      grid.innerHTML = this.products.map((p) => {
        const stockCount = p.stock !== undefined ? p.stock : (p.variants?.[0]?.stock ?? (p.inventory || 0));
        let stockBadge = '<span class="badge badge-success product-stock-tag">In Stock</span>';
        if (stockCount === 0) {
          stockBadge = '<span class="badge badge-danger product-stock-tag">Sold Out</span>';
        } else if (stockCount <= 3) {
          stockBadge = `<span class="badge badge-warning product-stock-tag">Low Stock (${stockCount})</span>`;
        }

        const imgUrl = (p.imageNames && p.imageNames[0])
          ? `https://ugc.komerza.com/${p.imageNames[0]}`
          : (p.imageUrl || p.image || p.thumbnail || 'https://ugc.komerza.com/storefronts/13c090ca-3dc6-4ac2-9bd7-23d87005e49c/fbbf1621-29b1-405a-8cd6-0264b71df20b.webp');

        const price = (p.variants && p.variants[0] && p.variants[0].cost)
          ? `$${p.variants[0].cost}`
          : (p.price !== undefined ? `$${p.price}` : 'Available');

        const productLink = p.url || (p.slug ? `${storeUrl}/product/${p.slug}` : `${storeUrl}/product/${p.id}`);

        return `
          <div class="product-card glass-panel">
            <div class="product-thumb-wrap">
              <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(p.name || 'Product')}" class="product-thumb" onerror="this.src='https://ugc.komerza.com/storefronts/13c090ca-3dc6-4ac2-9bd7-23d87005e49c/fbbf1621-29b1-405a-8cd6-0264b71df20b.webp'">
              ${stockBadge}
            </div>
            <div class="product-info">
              <h4 class="product-title">${escapeHtml(p.name || p.title || 'Product')}</h4>
              <p class="product-desc">${escapeHtml(p.shortDescription || p.description || 'Digital license / key with instant delivery.')}</p>
              <div class="product-footer">
                <span class="product-price">${escapeHtml(price)}</span>
                <div style="display: flex; gap: 8px;">
                  <button class="btn btn-secondary btn-sm" onclick="app.quickBroadcastProduct('${escapeHtml(p.name || '')}', '${escapeHtml(price)}', '${escapeHtml(productLink)}')">
                    <span>📢 Discord</span>
                  </button>
                  <a href="${escapeHtml(productLink)}" target="_blank" class="btn btn-emerald btn-sm">Buy ↗</a>
                </div>
              </div>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      grid.innerHTML = `<p style="color: #f87171;">Failed to load products: ${err.message}</p>`;
    }
  }

  quickBroadcastProduct(title, price, link) {
    const navBroadcaster = document.getElementById('nav-broadcaster');
    if (navBroadcaster) navBroadcaster.click();

    const titleInput = document.getElementById('embed-title-input');
    if (titleInput) titleInput.value = `Restock Alert: ${title}`;

    const descInput = document.getElementById('embed-desc-input');
    if (descInput) {
      const targetLink = link || 'https://elirakeys.xyz';
      descInput.value = `**${title}** is currently in stock for **${price}**!\nInstant automated delivery upon checkout at **${targetLink}**.`;
    }

    this.updateEmbedPreview();
  }

  async loadLiveStockMonitors() {
    const tbody = document.getElementById('monitors-table-body');
    if (!tbody) return;

    try {
      const res = await window.authFetch('/api/stock/monitors');
      const list = await res.json();
      this.monitors = Array.isArray(list) ? list : [];

      if (this.monitors.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: var(--text-muted); padding: 20px;">No live stock displays deployed yet. Click "Deploy New Monitor" to post one!</td></tr>';
        return;
      }

      tbody.innerHTML = this.monitors.map((m) => `
        <tr>
          <td><code class="font-mono">#${m.id || 'N/A'}</code></td>
          <td><code class="font-mono" style="color: var(--accent-emerald);">&lt;#${escapeHtml(m.channelId)}&gt;</code></td>
          <td><code class="font-mono" style="color: var(--text-muted);">${escapeHtml(m.messageId)}</code></td>
          <td style="color: var(--text-muted); font-size: 12px;">${m.updatedAt ? new Date(m.updatedAt).toLocaleTimeString() : 'Just now'}</td>
          <td>
            <button class="btn btn-danger btn-sm" onclick="app.removeStockMonitor('${escapeHtml(m.messageId)}')">Remove</button>
          </td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; color: #f87171; padding: 20px;">Error loading monitors: ${err.message}</td></tr>`;
    }
  }

  async syncAllStockMonitors() {
    this.showToast('Initiating stock refresh across all Discord monitors...', 'info');
    try {
      const res = await window.authFetch('/api/stock/trigger-sync', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        this.showToast('All live stock displays updated in Discord!', 'success');
        this.loadLiveStockMonitors();
      } else {
        this.showToast(`Sync error: ${data.error}`, 'error');
      }
    } catch (err) {
      this.showToast(`Sync failed: ${err.message}`, 'error');
    }
  }

  async openNewMonitorModal() {
    if (!this.channels || this.channels.length === 0) {
      await this.loadChannels();
    }

    const channelList = this.channels.map((c, i) => `${i + 1}. #${c.name} (${c.id})`).join('\n');
    const pick = prompt(`Select channel number to deploy Live Stock Display:\n\n${channelList}`);
    if (!pick) return;

    const idx = parseInt(pick, 10) - 1;
    if (isNaN(idx) || !this.channels[idx]) {
      this.showToast('Invalid channel selection.', 'error');
      return;
    }

    const selectedChannel = this.channels[idx];
    this.showToast(`Deploying live stock embed to #${selectedChannel.name}...`, 'info');

    try {
      const res = await window.authFetch('/api/stock/create-monitor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: selectedChannel.id, guildId: this.selectedGuildId })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(`Live stock display deployed to #${selectedChannel.name}!`, 'success');
        this.loadLiveStockMonitors();
        this.fetchStats();
      } else {
        this.showToast(`Deployment error: ${data.error}`, 'error');
      }
    } catch (err) {
      this.showToast(`Failed: ${err.message}`, 'error');
    }
  }

  async removeStockMonitor(messageId) {
    if (!confirm('Unregister this monitor from auto-updates?')) return;

    try {
      const res = await window.authFetch(`/api/stock/monitors/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        this.showToast('Stock monitor unregistered.', 'success');
        this.loadLiveStockMonitors();
        this.fetchStats();
      }
    } catch (err) {
      this.showToast(`Error: ${err.message}`, 'error');
    }
  }

  // -------------------------------------------------------------
  // CHANNELS & EMBED BROADCASTER
  // -------------------------------------------------------------
  async loadChannels() {
    try {
      const res = await window.authFetch('/api/channels');
      const data = await res.json();
      this.channels = data.channels || [];

      const select = document.getElementById('embed-channel-select');
      if (!select) return;

      select.innerHTML = '<option value="">Select a text channel...</option>' +
        this.channels.map((c) => {
          const isWebhook = c.isWebhookChannel ? ' (⭐ Webhook Channel)' : '';
          return `<option value="${escapeHtml(c.id)}">#${escapeHtml(c.name)}${isWebhook}</option>`;
        }).join('');
    } catch (err) {
      console.warn('Failed to load channels:', err);
    }
  }

  bindEmbedComposer() {
    const inputs = [
      'embed-title-input',
      'embed-desc-input',
      'embed-thumb-input',
      'embed-img-input',
      'embed-footer-input',
      'embed-mention-select'
    ];

    inputs.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => this.updateEmbedPreview());
        el.addEventListener('change', () => this.updateEmbedPreview());
      }
    });

    // Color Swatches
    const swatches = document.querySelectorAll('.color-swatch');
    swatches.forEach((s) => {
      s.addEventListener('click', () => {
        swatches.forEach((sw) => sw.classList.remove('active'));
        s.classList.add('active');
        this.updateEmbedPreview();
      });
    });

    // Form Submit
    const form = document.getElementById('embed-composer-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const channelId = document.getElementById('embed-channel-select').value;
        const title = document.getElementById('embed-title-input').value.trim();
        const description = document.getElementById('embed-desc-input').value.trim();
        const activeSwatch = document.querySelector('.color-swatch.active');
        const color = activeSwatch ? activeSwatch.getAttribute('data-color') : '#3e5341';
        const thumbnailUrl = document.getElementById('embed-thumb-input').value.trim();
        const imageUrl = document.getElementById('embed-img-input').value.trim();
        const footerText = document.getElementById('embed-footer-input').value.trim();
        const mention = document.getElementById('embed-mention-select').value;

        if (!channelId) {
          this.showToast('Please select a target channel.', 'error');
          return;
        }

        const submitBtn = document.getElementById('send-embed-btn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Broadcasting...';

        try {
          const res = await window.authFetch('/api/bot/send-embed', {
            method: 'POST',
            body: JSON.stringify({
              channelId,
              title,
              description,
              color,
              thumbnailUrl,
              imageUrl,
              footerText,
              mention
            })
          });

          const data = await res.json();
          if (data.success) {
            this.showToast(`Embed broadcasted successfully to #${data.channelName}!`, 'success');
          } else {
            this.showToast(`Broadcast failed: ${data.error}`, 'error');
          }
        } catch (err) {
          this.showToast(`Error sending embed: ${err.message}`, 'error');
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = '🚀 Broadcast to Discord';
        }
      });
    }

    this.updateEmbedPreview();
  }

  updateEmbedPreview() {
    const title = document.getElementById('embed-title-input')?.value || 'Embed Title';
    const desc = document.getElementById('embed-desc-input')?.value || 'Embed description...';
    const thumbUrl = document.getElementById('embed-thumb-input')?.value || '';
    const bannerUrl = document.getElementById('embed-img-input')?.value || '';
    const footer = document.getElementById('embed-footer-input')?.value || 'elirakeys.xyz';
    const mention = document.getElementById('embed-mention-select')?.value || 'none';

    const activeSwatch = document.querySelector('.color-swatch.active');
    const color = activeSwatch ? activeSwatch.getAttribute('data-color') : '#3e5341';

    const card = document.getElementById('preview-embed-card');
    if (card) card.style.borderLeftColor = color;

    const titleEl = document.getElementById('preview-title');
    if (titleEl) titleEl.textContent = title;

    const descEl = document.getElementById('preview-desc');
    if (descEl) descEl.textContent = desc;

    const footerEl = document.getElementById('preview-footer');
    if (footerEl) footerEl.innerHTML = `<span>${escapeHtml(footer)} &bull; Today at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`;

    const thumbEl = document.getElementById('preview-thumb-img');
    if (thumbEl) {
      if (thumbUrl) {
        thumbEl.src = thumbUrl;
        thumbEl.style.display = 'block';
      } else {
        thumbEl.style.display = 'none';
      }
    }

    const bannerEl = document.getElementById('preview-banner-img');
    if (bannerEl) {
      if (bannerUrl) {
        bannerEl.src = bannerUrl;
        bannerEl.style.display = 'block';
      } else {
        bannerEl.style.display = 'none';
      }
    }

    const mentionEl = document.getElementById('preview-mention-text');
    if (mentionEl) {
      if (mention === 'everyone') {
        mentionEl.textContent = '@everyone';
        mentionEl.style.display = 'block';
      } else if (mention === 'here') {
        mentionEl.textContent = '@here';
        mentionEl.style.display = 'block';
      } else {
        mentionEl.style.display = 'none';
      }
    }
  }

  // -------------------------------------------------------------
  // BOT PRESENCE & COMMAND SYNC
  // -------------------------------------------------------------
  bindPresenceForm() {
    const form = document.getElementById('bot-presence-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const status = document.getElementById('presence-status-select').value;
        const activityType = document.getElementById('presence-type-select').value;
        const activityName = document.getElementById('presence-name-input').value.trim();

        const btn = document.getElementById('save-presence-btn');
        btn.disabled = true;
        btn.textContent = 'Updating...';

        try {
          const res = await window.authFetch('/api/bot/presence', {
            method: 'POST',
            body: JSON.stringify({ status, activityType, activityName })
          });
          const data = await res.json();
          if (data.success) {
            this.showToast('Bot presence updated on Discord!', 'success');
          } else {
            this.showToast(`Error: ${data.error}`, 'error');
          }
        } catch (err) {
          this.showToast(`Failed: ${err.message}`, 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Update Bot Presence';
        }
      });
    }

    const syncGuildBtn = document.getElementById('sync-guild-cmd-btn');
    if (syncGuildBtn) {
      syncGuildBtn.addEventListener('click', () => this.syncCommands(true));
    }

    const syncGlobalBtn = document.getElementById('sync-global-cmd-btn');
    if (syncGlobalBtn) {
      syncGlobalBtn.addEventListener('click', () => this.syncCommands(false));
    }
  }

  async syncCommands(guildOnly = true) {
    const typeLabel = guildOnly ? 'Primary Server (Instant)' : 'Global Discord';
    this.showToast(`Registering slash commands for ${typeLabel}...`, 'info');

    try {
      const res = await window.authFetch('/api/bot/sync-commands', {
        method: 'POST',
        body: JSON.stringify({ guildOnly })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(`Successfully registered ${data.count} slash commands!`, 'success');
      } else {
        this.showToast(`Sync failed: ${data.error}`, 'error');
      }
    } catch (err) {
      this.showToast(`Command sync error: ${err.message}`, 'error');
    }
  }

  // -------------------------------------------------------------
  // ROLE ACTIONS
  // -------------------------------------------------------------
  bindRoleActions() {
    const grantBtn = document.getElementById('btn-grant-role');
    if (grantBtn) {
      grantBtn.addEventListener('click', () => {
        const userId = document.getElementById('role-user-id').value.trim();
        const roleType = document.getElementById('role-type-select').value;
        if (!userId) {
          this.showToast('Please enter a Discord User ID.', 'error');
          return;
        }
        this.grantRole(userId, roleType);
      });
    }

    const revokeBtn = document.getElementById('btn-revoke-role');
    if (revokeBtn) {
      revokeBtn.addEventListener('click', () => {
        const userId = document.getElementById('role-user-id').value.trim();
        const roleType = document.getElementById('role-type-select').value;
        if (!userId) {
          this.showToast('Please enter a Discord User ID.', 'error');
          return;
        }
        this.revokeRole(userId, roleType);
      });
    }
  }

  async grantRole(userId, roleType) {
    this.showToast(`Granting ${roleType} role to ${userId}...`, 'info');
    try {
      const res = await window.authFetch('/api/roles/assign', {
        method: 'POST',
        body: JSON.stringify({ userId, roleType })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(data.message, 'success');
        this.loadStaffMembers();
      } else {
        this.showToast(`Failed: ${data.error}`, 'error');
      }
    } catch (err) {
      this.showToast(`Role grant error: ${err.message}`, 'error');
    }
  }

  async revokeRole(userId, roleType) {
    this.showToast(`Revoking ${roleType} role from ${userId}...`, 'info');
    try {
      const res = await window.authFetch('/api/roles/revoke', {
        method: 'POST',
        body: JSON.stringify({ userId, roleType })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(data.message, 'success');
        this.loadStaffMembers();
      } else {
        this.showToast(`Failed: ${data.error}`, 'error');
      }
    } catch (err) {
      this.showToast(`Role revoke error: ${err.message}`, 'error');
    }
  }

  async loadStaffMembers() {
    const tbody = document.getElementById('staff-table-body');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="3" style="text-align: center; color: var(--text-muted); padding: 20px;">Fetching server staff members...</td></tr>';

    try {
      const res = await window.authFetch('/api/members');
      const members = await res.json();
      const staffList = Array.isArray(members) ? members.filter((m) => m.isOwner || m.isSupport) : [];

      if (staffList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="3" style="text-align: center; color: var(--text-muted); padding: 20px;">No staff found in active guild cache.</td></tr>';
        return;
      }

      tbody.innerHTML = staffList.map((m) => {
        let badge = '<span class="badge badge-success">Staff</span>';
        if (m.isOwner) badge = '<span class="badge badge-warning">👑 Owner</span>';
        else if (m.isSupport) badge = '<span class="badge badge-success">🛡️ Support</span>';

        return `
          <tr>
            <td>
              <div style="display: flex; align-items: center; gap: 8px;">
                <img src="${escapeHtml(m.avatarUrl)}" alt="Avatar" style="width: 28px; height: 28px; border-radius: 50%;">
                <span><strong>${escapeHtml(m.displayName || m.username)}</strong></span>
              </div>
            </td>
            <td><code class="font-mono" style="color: var(--text-muted);">${escapeHtml(m.id)}</code></td>
            <td>${badge}</td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; color: #f87171; padding: 20px;">Failed to load staff: ${err.message}</td></tr>`;
    }
  }

  // -------------------------------------------------------------
  // UPTIME DIAGNOSTIC PROBE
  // -------------------------------------------------------------
  async probeWebsite() {
    const btn = document.getElementById('btn-probe-now');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Probing...';
    }

    const container = document.getElementById('probe-details-container');
    if (container) {
      container.innerHTML = '<p style="color: var(--text-muted);">Probing store website and checking Cloudflare/HTTP response headers...</p>';
    }

    try {
      const res = await window.authFetch('/api/uptime/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guildId: this.selectedGuildId })
      });
      const data = await res.json();

      const latEl = document.getElementById('uptime-card-latency');
      if (latEl) latEl.textContent = `${data.latencyMs} ms`;

      const statusEl = document.getElementById('uptime-card-status');
      if (statusEl) {
        statusEl.textContent = data.isUp ? 'Online (200 OK / WAF)' : 'Issues Detected';
        statusEl.className = data.isUp ? 'metric-sub good' : 'metric-sub';
      }

      if (container) {
        container.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
            <h4 style="color: #ffffff; font-size: 15px;">Diagnostic Probe Result</h4>
            <span class="badge ${data.isUp ? 'badge-success' : 'badge-danger'}">${data.statusCode ? `HTTP ${data.statusCode}` : 'Error'}</span>
          </div>
          <p style="font-size: 13px; color: var(--text-muted); margin-bottom: 8px;">
            Target: <code class="font-mono">${escapeHtml(data.targetUrl)}</code> &bull; Latency: <strong>${data.latencyMs}ms</strong>
          </p>
          <div style="background: rgba(0, 0, 0, 0.4); border-radius: 6px; padding: 12px; font-family: monospace; font-size: 12px; color: #c0d1c4;">
            <div>Server Header: ${escapeHtml(data.headers?.server || 'N/A')}</div>
            <div>Cloudflare Ray: ${escapeHtml(data.headers?.cfRay || 'Direct / Origin')}</div>
            <div>Content-Type: ${escapeHtml(data.headers?.contentType || 'text/html')}</div>
          </div>
        `;
      }
    } catch (err) {
      if (container) {
        container.innerHTML = `<p style="color: #f87171;">Probe failed: ${err.message}</p>`;
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Test Website Health Now';
      }
    }
  }

  // -------------------------------------------------------------
  // AUDIT & WEBHOOK LOGS
  // -------------------------------------------------------------
  async loadOverviewLogs() {
    const feed = document.getElementById('overview-activity-feed');
    if (!feed) return;

    try {
      const res = await window.authFetch('/api/audit-logs?limit=8');
      const logs = await res.json();
      if (!Array.isArray(logs) || logs.length === 0) {
        feed.innerHTML = '<div class="activity-item"><div class="activity-text" style="color: var(--text-muted);">No recent logs recorded.</div></div>';
        return;
      }

      feed.innerHTML = logs.map((log) => {
        let icon = '🔔';
        if (log.type === 'auth') icon = '🔑';
        if (log.type === 'webhook') icon = '📦';
        if (log.type === 'role') icon = '🛡️';
        if (log.type === 'order') icon = '🛍️';
        if (log.type === 'bot') icon = '🤖';

        return `
          <div class="activity-item">
            <span class="activity-icon">${icon}</span>
            <div class="activity-details">
              <div class="activity-text">${escapeHtml(log.message)}</div>
              <div class="activity-time">${log.timestamp ? new Date(log.timestamp).toLocaleTimeString() : 'Recent'}</div>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.warn('Failed to load overview logs:', err);
    }
  }

  refreshOverviewLogs() {
    this.loadOverviewLogs();
    this.showToast('Activity feed refreshed', 'info');
  }

  async loadAuditLogs(filterType = '') {
    const container = document.getElementById('audit-logs-container');
    if (!container) return;

    container.innerHTML = '<p style="color: var(--text-muted);">Loading audit logs...</p>';

    try {
      const url = filterType ? `/api/audit-logs?type=${encodeURIComponent(filterType)}&limit=50` : '/api/audit-logs?limit=50';
      const res = await window.authFetch(url);
      const logs = await res.json();

      if (!Array.isArray(logs) || logs.length === 0) {
        container.innerHTML = '<p style="color: var(--text-muted);">No activity logs found for this filter.</p>';
        return;
      }

      container.innerHTML = logs.map((log) => {
        let icon = '🔔';
        if (log.type === 'auth') icon = '🔑';
        if (log.type === 'webhook') icon = '📦';
        if (log.type === 'role') icon = '🛡️';
        if (log.type === 'order') icon = '🛍️';
        if (log.type === 'bot') icon = '🤖';

        return `
          <div class="activity-item">
            <span class="activity-icon">${icon}</span>
            <div class="activity-details">
              <div class="activity-text">
                <span class="badge badge-slate" style="margin-right: 6px;">${escapeHtml(log.type.toUpperCase())}</span>
                ${escapeHtml(log.message)}
              </div>
              <div class="activity-time">${log.timestamp ? new Date(log.timestamp).toLocaleString() : 'Recent'}</div>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      container.innerHTML = `<p style="color: #f87171;">Failed to load logs: ${err.message}</p>`;
    }
  }

  filterLogs(type) {
    this.loadAuditLogs(type);
  }

  // -------------------------------------------------------------
  // CONFIG & GUIDE
  // -------------------------------------------------------------
  async loadConfig() {
    try {
      const res = await window.authFetch('/api/auth/config');
      const cfg = await res.json();

      const clientIdEl = document.getElementById('cfg-client-id');
      if (clientIdEl) clientIdEl.textContent = cfg.clientId || 'Not configured';

      const ownerIdEl = document.getElementById('cfg-owner-id');
      if (ownerIdEl) ownerIdEl.textContent = cfg.ownerId || 'Not configured';

      const supportRoleEl = document.getElementById('cfg-support-role');
      if (supportRoleEl) supportRoleEl.textContent = cfg.supportRoleId || 'Not configured';

      const callbackUrlEl = document.getElementById('cfg-callback-url');
      if (callbackUrlEl) callbackUrlEl.textContent = cfg.callbackUrl || 'http://localhost:3000/api/auth/callback';

      const guideCallback = document.getElementById('guide-callback-url');
      if (guideCallback) guideCallback.textContent = cfg.callbackUrl || 'http://localhost:3000/api/auth/callback';
    } catch (err) {
      console.warn('Failed to load config:', err);
    }
  }

  // -------------------------------------------------------------
  // UTILITY HELPERS & TOASTS
  // -------------------------------------------------------------
  showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;

    let icon = 'ℹ️';
    if (type === 'success') icon = '✅';
    if (type === 'error') icon = '⚠️';

    toast.innerHTML = `
      <span>${icon}</span>
      <span>${escapeHtml(message)}</span>
    `;

    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  formatDuration(seconds) {
    if (!seconds || seconds < 0) return '0s';
    const d = Math.floor(seconds / (3600 * 24));
    const h = Math.floor((seconds % (3600 * 24)) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);

    const parts = [];
    if (d > 0) parts.push(`${d}d`);
    if (h > 0) parts.push(`${h}h`);
    if (m > 0) parts.push(`${m}m`);
    if (parts.length === 0 || s > 0) parts.push(`${s}s`);

    return parts.join(' ');
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Instantiate application on window load
window.addEventListener('DOMContentLoaded', () => {
  window.app = new KomerzaApp();
});
