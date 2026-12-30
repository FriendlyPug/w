/**
 * KEYVAULT — Supabase License Key Vault & Multi-Tenant Host Controller
 */

(function () {
  let revealedKeys = new Set();
  let lastKeys = [];

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getActiveGuildId() {
    const sel = document.getElementById('active-store-select');
    if (!sel || !sel.value || sel.value === 'default') return '';
    return sel.value;
  }

  function notify(message, type = 'success') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
  }

  function maskKey(k) {
    const s = String(k || '');
    if (s.length <= 6) return '••••••';
    return `${s.slice(0, 4)}••••${s.slice(-4)}`;
  }

  async function loadVaultStatus() {
    const guildId = getActiveGuildId();
    const qs = guildId ? `?guildId=${encodeURIComponent(guildId)}` : '';
    try {
      const res = await window.authFetch(`/api/vault/status${qs}`);
      const data = await res.json();

      const banner = document.getElementById('vault-connection-banner');
      const totalEl = document.getElementById('vault-stat-total');
      const availEl = document.getElementById('vault-stat-available');
      const delivEl = document.getElementById('vault-stat-delivered');
      const ordersEl = document.getElementById('vault-stat-orders');
      const statusSub = document.getElementById('vault-stat-status');
      const lastSyncEl = document.getElementById('vault-last-sync');
      const badgeEl = document.getElementById('badge-vault-count');
      const overviewTotal = document.getElementById('stat-vault-total');
      const overviewSub = document.getElementById('stat-vault-sub');
      const cfgSupabase = document.getElementById('cfg-supabase-status');

      if (totalEl) totalEl.textContent = data.stats?.totalKeys ?? 0;
      if (availEl) availEl.textContent = data.stats?.availableKeys ?? 0;
      if (delivEl) delivEl.textContent = data.stats?.deliveredKeys ?? 0;
      if (ordersEl) ordersEl.textContent = data.stats?.ordersBackedUp ?? 0;
      if (badgeEl) badgeEl.textContent = data.stats?.totalKeys ?? 0;
      if (overviewTotal) overviewTotal.textContent = data.stats?.totalKeys ?? 0;

      if (data.connected) {
        if (banner) banner.style.display = 'none';
        if (statusSub) statusSub.textContent = 'Supabase Connected';
        if (overviewSub) overviewSub.textContent = 'Supabase Live';
        if (cfgSupabase) cfgSupabase.innerHTML = '<span class="badge badge-success">Connected</span>';
      } else {
        if (banner) {
          banner.style.display = 'flex';
          banner.className = 'alert-container alert-warning';
          banner.innerHTML = `<i data-lucide="alert-triangle"></i><div class="alert-content"><h4>Supabase Vault Offline</h4><p>${esc(data.message || data.error || 'Add SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY to .env and run supabase/schema.sql.')}</p></div>`;
          if (window.lucide) lucide.createIcons();
        }
        if (statusSub) statusSub.textContent = 'Not Configured';
        if (overviewSub) overviewSub.textContent = 'Setup Required';
        if (cfgSupabase) cfgSupabase.innerHTML = '<span class="badge badge-warning">Not Configured</span>';
      }

      if (lastSyncEl) {
        lastSyncEl.textContent = data.lastSyncAt
          ? `Last sync: ${new Date(data.lastSyncAt).toLocaleString()}`
          : 'Not synced this session';
      }
    } catch {}
  }

  async function loadVaultKeys() {
    const tbody = document.getElementById('vault-table-body');
    if (!tbody) return;
    const guildId = getActiveGuildId();
    const q = (document.getElementById('vault-search-input')?.value || '').trim();
    const status = document.getElementById('vault-filter-status')?.value || 'all';

    const params = new URLSearchParams();
    if (guildId) params.set('guildId', guildId);
    if (q) params.set('q', q);
    if (status) params.set('status', status);

    try {
      const res = await window.authFetch(`/api/vault/keys?${params.toString()}`);
      const data = await res.json();
      lastKeys = data.keys || [];

      if (!data.configured) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--amber);">Configure Supabase in .env and run supabase/schema.sql to enable the License Key Vault.</td></tr>';
        return;
      }

      if (lastKeys.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--text-dim);">No license keys found. Add keys above or click Sync from Komerza.</td></tr>';
        return;
      }

      tbody.innerHTML = lastKeys.map(k => {
        const isShown = revealedKeys.has(k.id);
        const keyText = isShown ? k.key_value : maskKey(k.key_value);
        const badgeCls = k.status === 'available' ? 'badge-available' : (k.status === 'delivered' ? 'badge-delivered' : 'badge-revoked');
        return `
          <tr>
            <td>
              <div style="font-weight:600;">${esc(k.product_name)}</div>
              ${k.variant_name ? `<div class="field-hint">${esc(k.variant_name)}</div>` : ''}
            </td>
            <td class="mono">
              <code>${esc(keyText)}</code>
            </td>
            <td><span class="badge ${badgeCls}">${esc(k.status)}</span></td>
            <td class="mono" style="color:var(--text-muted);">${esc(k.source)}</td>
            <td class="mono" style="color:var(--text-muted);">${k.order_id ? esc(k.order_id.slice(0, 12)) + '...' : '-'}</td>
            <td>
              <div style="display:flex; gap:6px;">
                <button class="btn btn-secondary btn-sm" data-vault-toggle="${esc(k.id)}" title="Reveal / Hide">
                  <i data-lucide="${isShown ? 'eye-off' : 'eye'}"></i>
                </button>
                <button class="btn btn-secondary btn-sm" data-vault-copy="${esc(k.id)}" title="Copy Key">
                  <i data-lucide="copy"></i>
                </button>
                <button class="btn btn-danger btn-sm" data-vault-delete="${esc(k.id)}" title="Delete">
                  <i data-lucide="trash-2"></i>
                </button>
              </div>
            </td>
          </tr>
        `;
      }).join('');

      if (window.lucide) lucide.createIcons();

      tbody.querySelectorAll('[data-vault-toggle]').forEach(btn => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-vault-toggle');
          if (revealedKeys.has(id)) revealedKeys.delete(id);
          else revealedKeys.add(id);
          loadVaultKeys();
        });
      });

      tbody.querySelectorAll('[data-vault-copy]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-vault-copy');
          const found = lastKeys.find(x => x.id === id);
          if (found) {
            await navigator.clipboard.writeText(found.key_value);
            notify('License key copied to clipboard.');
          }
        });
      });

      tbody.querySelectorAll('[data-vault-delete]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-vault-delete');
          if (!confirm('Delete this license key from Supabase Vault?')) return;
          const guildIdParam = getActiveGuildId();
          const r = await window.authFetch(`/api/vault/keys/${id}${guildIdParam ? `?guildId=${encodeURIComponent(guildIdParam)}` : ''}`, { method: 'DELETE' });
          if (r.ok) {
            notify('Key deleted from vault.');
            loadVaultStatus();
            loadVaultKeys();
          } else {
            notify('Failed to delete key.', 'error');
          }
        });
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--danger);">${esc(err.message)}</td></tr>`;
    }
  }

  async function loadManageableGuilds() {
    const grid = document.getElementById('manageable-guilds-grid');
    if (!grid) return;
    try {
      const res = await window.authFetch('/api/discord/manageable-guilds');
      const data = await res.json();
      const guilds = data.guilds || [];

      const inviteBtn = document.getElementById('host-invite-bot-btn');
      if (inviteBtn && data.botInviteUrl) {
        inviteBtn.href = data.botInviteUrl;
        inviteBtn.style.display = 'inline-flex';
      }

      if (guilds.length === 0) {
        grid.innerHTML = '<p class="field-hint">No Discord servers with Manage Server / Owner permission found on your account.</p>';
        return;
      }

      grid.innerHTML = guilds.map(g => `
        <div class="guild-host-card">
          <div class="guild-host-top">
            <img class="guild-host-icon" src="${esc(g.iconUrl || 'https://cdn.discordapp.com/embed/avatars/0.png')}" alt="">
            <div style="min-width:0;">
              <div style="font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(g.name)}</div>
              <div class="field-hint">${esc(g.id)}</div>
            </div>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <span class="badge ${g.botPresent ? 'badge-success' : 'badge-warning'}">${g.botPresent ? 'Bot Joined' : 'Invite Needed'}</span>
            <span class="badge ${g.hasCustomStore ? 'badge-info' : ''}">${g.hasCustomStore ? esc(g.storeName || 'Connected') : 'No Store Yet'}</span>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" data-select-host-guild="${esc(g.id)}">
              <i data-lucide="settings"></i><span>Configure</span>
            </button>
            <button class="btn btn-secondary btn-sm" data-copy-webhook="${esc(g.webhookUrl)}">
              <i data-lucide="copy"></i><span>Webhook URL</span>
            </button>
          </div>
        </div>
      `).join('');

      if (window.lucide) lucide.createIcons();

      grid.querySelectorAll('[data-select-host-guild]').forEach(btn => {
        btn.addEventListener('click', () => {
          const gid = btn.getAttribute('data-select-host-guild');
          const sel = document.getElementById('setup-guild-select');
          if (sel) {
            if (!Array.from(sel.options).some(o => o.value === gid)) {
              const gObj = guilds.find(x => x.id === gid);
              const opt = document.createElement('option');
              opt.value = gid;
              opt.textContent = gObj ? gObj.name : gid;
              sel.appendChild(opt);
            }
            sel.value = gid;
            sel.dispatchEvent(new Event('change'));
          }
          const wh = document.getElementById('webhook-example-url');
          const gObj = guilds.find(x => x.id === gid);
          if (wh && gObj) wh.textContent = gObj.webhookUrl;
        });
      });

      grid.querySelectorAll('[data-copy-webhook]').forEach(btn => {
        btn.addEventListener('click', async () => {
          await navigator.clipboard.writeText(btn.getAttribute('data-copy-webhook'));
          notify('Guild Webhook URL copied!');
        });
      });
    } catch {}
  }

  function wireVaultControls() {
    const addForm = document.getElementById('vault-add-form');
    if (addForm) {
      addForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('btn-vault-add');
        const productName = document.getElementById('vault-product-input').value.trim();
        const variantName = document.getElementById('vault-variant-input').value.trim();
        const status = document.getElementById('vault-status-input').value;
        const notes = document.getElementById('vault-notes-input').value.trim();
        const keys = document.getElementById('vault-keys-input').value.trim();

        btn.disabled = true;
        try {
          const res = await window.authFetch('/api/vault/keys', {
            method: 'POST',
            body: JSON.stringify({ guildId: getActiveGuildId() || undefined, productName, variantName, status, notes, keys })
          });
          const data = await res.json();
          if (res.ok && data.success) {
            notify(`Saved ${data.inserted} key(s) (${data.duplicatesSkipped || 0} duplicates skipped).`);
            document.getElementById('vault-keys-input').value = '';
            loadVaultStatus();
            loadVaultKeys();
          } else {
            notify(data.error || 'Failed to save keys.', 'error');
          }
        } finally {
          btn.disabled = false;
        }
      });
    }

    const syncBtn = document.getElementById('btn-vault-sync');
    if (syncBtn) {
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        notify('Syncing orders & delivered keys from Komerza...', 'warning');
        try {
          const res = await window.authFetch('/api/vault/sync', {
            method: 'POST',
            body: JSON.stringify({ guildId: getActiveGuildId() || undefined })
          });
          const data = await res.json();
          if (res.ok && data.success) {
            notify(`Synced ${data.ordersSynced} orders & backed up ${data.keysAdded} new key(s)!`);
            loadVaultStatus();
            loadVaultKeys();
          } else {
            notify(data.error || 'Vault sync failed.', 'error');
          }
        } finally {
          syncBtn.disabled = false;
        }
      });
    }

    const refreshBtn = document.getElementById('btn-vault-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', () => { loadVaultStatus(); loadVaultKeys(); });

    const searchInput = document.getElementById('vault-search-input');
    if (searchInput) {
      let t;
      searchInput.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(loadVaultKeys, 250);
      });
    }

    const filterSel = document.getElementById('vault-filter-status');
    if (filterSel) filterSel.addEventListener('change', loadVaultKeys);

    const exportJsonBtn = document.getElementById('btn-vault-export-json');
    if (exportJsonBtn) {
      exportJsonBtn.addEventListener('click', () => {
        const g = getActiveGuildId();
        window.location.href = `/api/vault/export?format=json${g ? `&guildId=${encodeURIComponent(g)}` : ''}`;
      });
    }

    const exportCsvBtn = document.getElementById('btn-vault-export-csv');
    if (exportCsvBtn) {
      exportCsvBtn.addEventListener('click', () => {
        const g = getActiveGuildId();
        window.location.href = `/api/vault/export?format=csv${g ? `&guildId=${encodeURIComponent(g)}` : ''}`;
      });
    }

    // Reload vault when switching tabs or stores
    document.getElementById('nav-vault')?.addEventListener('click', () => {
      loadVaultStatus();
      loadVaultKeys();
    });
    document.getElementById('nav-store-setup')?.addEventListener('click', () => {
      loadManageableGuilds();
    });
    document.getElementById('active-store-select')?.addEventListener('change', () => {
      loadVaultStatus();
      loadVaultKeys();
    });
  }

  window.addEventListener('keyvault:auth-ready', () => {
    wireVaultControls();
    loadVaultStatus();
    loadVaultKeys();
    loadManageableGuilds();
  });
})();
