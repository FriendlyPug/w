/**
 * Audit & Event Log Service for Komerza Discord Bot & Web Panel
 * Keeps an in-memory chronological stream of events, actions, webhooks, and logins.
 */

const MAX_LOGS = 200;
const auditLogs = [];

/**
 * Log an event to the audit stream
 * @param {string} type - Event category (e.g. 'auth', 'webhook', 'role', 'order', 'bot')
 * @param {string} action - Descriptive action name
 * @param {string} message - Human-readable details
 * @param {object} [meta] - Extra structured metadata
 */
function logEvent(type, action, message, meta = {}) {
  const entry = {
    id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    type: type || 'general',
    action: action || 'Event',
    message: message || '',
    meta,
    timestamp: new Date().toISOString()
  };

  auditLogs.unshift(entry);
  if (auditLogs.length > MAX_LOGS) {
    auditLogs.pop();
  }

  return entry;
}

/**
 * Retrieve recent audit logs with optional filtering
 * @param {number} [limit=50]
 * @param {string} [type]
 * @returns {Array}
 */
function getAuditLogs(limit = 50, type = null) {
  let list = auditLogs;
  if (type) {
    list = list.filter(l => l.type === type);
  }
  return list.slice(0, Math.min(limit, MAX_LOGS));
}

// Seed initial log
logEvent('bot', 'system_init', 'Audit and logging system initialized');

module.exports = {
  logEvent,
  getAuditLogs
};
