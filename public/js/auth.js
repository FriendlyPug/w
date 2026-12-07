/**
 * Authentication & Session Management Client
 * Handles token storage, permission checking, and automatic redirection.
 */

(function () {
  // Check for token in URL parameters (from Discord OAuth callback redirect)
  const urlParams = new URLSearchParams(window.location.search);
  const urlToken = urlParams.get('token');

  if (urlToken) {
    localStorage.setItem('komerza_token', urlToken);
    // Remove token from browser address bar for cleanliness
    urlParams.delete('token');
    const newSearch = urlParams.toString();
    const newUrl = window.location.pathname + (newSearch ? `?${newSearch}` : '');
    window.history.replaceState({}, document.title, newUrl);
  }

  const token = localStorage.getItem('komerza_token') || getCookie('komerza_session');

  // If on login page, skip authentication check
  if (window.location.pathname.endsWith('login.html')) {
    return;
  }

  // If no token exists, immediately redirect to login
  if (!token) {
    window.location.href = '/login.html';
    return;
  }

  // Verify session with backend
  fetch('/api/auth/me', {
    headers: {
      Authorization: `Bearer ${token}`
    }
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error('Session invalid');
      }
      return res.json();
    })
    .then((data) => {
      window.currentUser = data.user;
      window.userPermissions = data.permissions;
      updateUserInterface(data.user, data.permissions);
    })
    .catch(() => {
      localStorage.removeItem('komerza_token');
      window.location.href = '/login.html?error=session_expired';
    });

  // Global authenticated fetch helper
  window.authFetch = function (url, options = {}) {
    const currentToken = localStorage.getItem('komerza_token') || getCookie('komerza_session');
    const headers = {
      'Content-Type': 'application/json',
      ...(currentToken ? { Authorization: `Bearer ${currentToken}` } : {}),
      ...(options.headers || {})
    };

    return fetch(url, { ...options, headers }).then(async (res) => {
      if (res.status === 401) {
        localStorage.removeItem('komerza_token');
        window.location.href = '/login.html?error=unauthorized';
        throw new Error('Unauthorized');
      }
      return res;
    });
  };

  // Logout handler
  window.logout = function () {
    const currentToken = localStorage.getItem('komerza_token') || getCookie('komerza_session');
    fetch('/api/auth/logout', {
      method: 'POST',
      headers: currentToken ? { Authorization: `Bearer ${currentToken}` } : {}
    }).finally(() => {
      localStorage.removeItem('komerza_token');
      document.cookie = 'komerza_session=; Max-Age=0; path=/;';
      window.location.href = '/login.html';
    });
  };

  function updateUserInterface(user, perms) {
    // Update sidebar profile
    const avatarEl = document.getElementById('user-avatar');
    const nameEl = document.getElementById('user-name');
    const roleBadgeEl = document.getElementById('user-role-badge');

    if (avatarEl && user.avatarUrl) avatarEl.src = user.avatarUrl;
    if (nameEl) nameEl.textContent = user.globalName || user.username;

    if (roleBadgeEl) {
      if (user.role === 'owner') {
        roleBadgeEl.className = 'user-role-badge role-owner';
        roleBadgeEl.textContent = '👑 Owner';
      } else {
        roleBadgeEl.className = 'user-role-badge role-support';
        roleBadgeEl.textContent = '🛡️ Support';
      }
    }

    // Toggle owner-restricted UI sections
    const ownerOnlyElements = document.querySelectorAll('.owner-only');
    ownerOnlyElements.forEach((el) => {
      el.style.display = perms?.isOwner ? '' : 'none';
    });
  }

  function getCookie(name) {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length === 2) return parts.pop().split(';').shift();
    return null;
  }
})();
