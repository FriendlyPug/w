/**
 * Authentication & Session Management Client
 * Strict Discord OAuth2 with HttpOnly session cookies (no URL tokens, no ID login).
 */

(function () {
  // Remove any legacy localStorage token from older versions
  try { localStorage.removeItem('komerza_token'); } catch {}

  if (window.location.pathname.endsWith('login.html')) {
    return;
  }

  // Verify HttpOnly session cookie with backend
  fetch('/api/auth/me', {
    credentials: 'same-origin'
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error('Unauthorized');
      }
      return res.json();
    })
    .then((data) => {
      window.currentUser = data.user;
      window.userPermissions = data.permissions;
      updateUserInterface(data.user, data.permissions);
      window.dispatchEvent(new CustomEvent('keyvault:auth-ready', { detail: data }));
    })
    .catch(() => {
      window.location.href = '/login.html?error=session_expired';
    });

  // Global authenticated fetch helper (uses HttpOnly cookie)
  window.authFetch = function (url, options = {}) {
    const headers = {
      ...(options.body && typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };

    return fetch(url, { ...options, headers, credentials: 'same-origin' }).then(async (res) => {
      if (res.status === 401) {
        window.location.href = '/login.html?error=unauthorized';
        throw new Error('Unauthorized');
      }
      return res;
    });
  };

  window.logout = function () {
    fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin'
    }).finally(() => {
      window.location.href = '/login.html';
    });
  };

  function updateUserInterface(user, perms) {
    const avatarEl = document.getElementById('user-avatar');
    const nameEl = document.getElementById('user-name');
    const roleBadgeEl = document.getElementById('user-role-badge');

    if (avatarEl && user.avatarUrl) avatarEl.src = user.avatarUrl;
    if (nameEl) nameEl.textContent = user.globalName || user.username;

    if (roleBadgeEl) {
      if (user.role === 'owner') {
        roleBadgeEl.className = 'user-role-badge role-owner';
        roleBadgeEl.textContent = 'OWNER';
      } else if (user.role === 'host') {
        roleBadgeEl.className = 'user-role-badge role-host';
        roleBadgeEl.textContent = 'STORE HOST';
      } else {
        roleBadgeEl.className = 'user-role-badge role-support';
        roleBadgeEl.textContent = 'SUPPORT';
      }
    }

    document.querySelectorAll('.owner-only').forEach((el) => {
      el.style.display = perms?.isOwner ? '' : 'none';
    });
    document.querySelectorAll('.staff-only').forEach((el) => {
      el.style.display = perms?.isSupport ? '' : 'none';
    });

    if (window.lucide) lucide.createIcons();
  }
})();
