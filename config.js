require('dotenv').config();

module.exports = {
  // Discord Application & Bot Credentials
  DISCORD_TOKEN: process.env.DISCORD_TOKEN || '',
  CLIENT_ID: process.env.CLIENT_ID || '',
  CLIENT_SECRET: process.env.CLIENT_SECRET || process.env.DISCORD_CLIENT_SECRET || '',
  GUILD_ID: process.env.GUILD_ID || '', // Optional: if provided, commands register immediately in this guild
  PANEL_URL: process.env.PANEL_URL || process.env.DASHBOARD_URL || ('http://localhost:' + parseInt(process.env.PORT || process.env.WEBHOOK_PORT || '3000', 10)),
  SESSION_SECRET: process.env.SESSION_SECRET || 'komerza_panel_secret_tlou2_moss',
  DEV_LOGIN_KEY: process.env.DEV_LOGIN_KEY || '',

  // Bot Security & Permissions
  OWNER_ID: process.env.OWNER_ID || '1210751095614476291',
  SUPPORT_ROLE_ID: process.env.SUPPORT_ROLE_ID || '1244316010107109446',
  CUSTOMER_ROLE_ID: process.env.CUSTOMER_ROLE_ID || '',

  // elirakeys.xyz Store Settings
  KOMERZA_API_KEY: process.env.KOMERZA_API_KEY || '',
  KOMERZA_STORE_ID: process.env.KOMERZA_STORE_ID || '',
  // Storefront Settings
  KOMERZA_API_BASE_URL: process.env.KOMERZA_API_BASE_URL || 'https://api.komerza.com',
  KOMERZA_STORE_URL: process.env.KOMERZA_STORE_URL || 'https://elirakeys.xyz',

  // Built-in Webhook Server for Store Events & UptimeRobot
  WEBHOOK_PORT: parseInt(process.env.PORT || process.env.WEBHOOK_PORT || '3000', 10),
  KOMERZA_WEBHOOK_SECRET: process.env.KOMERZA_WEBHOOK_SECRET || '',
  WEBHOOK_CHANNEL_ID: process.env.WEBHOOK_CHANNEL_ID || '', // Channel where order purchase/refund logs get posted
  ENABLE_WEBHOOK_SERVER: process.env.ENABLE_WEBHOOK_SERVER !== 'false',

  // Website Uptime Monitoring Settings (elirakeys.xyz)
  UPTIME_CHECK_ENABLED: process.env.UPTIME_CHECK_ENABLED !== 'false',
  UPTIME_TARGET_URL: process.env.UPTIME_TARGET_URL || 'https://elirakeys.xyz',
  UPTIME_CHECK_INTERVAL_SECONDS: parseInt(process.env.UPTIME_CHECK_INTERVAL_SECONDS || '60', 10),
  UPTIME_ALERT_CHANNEL_ID: process.env.UPTIME_ALERT_CHANNEL_ID || '1244315706057556028',
  UPTIME_ALERT_USER_ID: process.env.UPTIME_ALERT_USER_ID || '1210751095614476291',
  UPTIMEROBOT_API_KEY: process.env.UPTIMEROBOT_API_KEY || '',

  // Live Discord User Status Monitoring Settings & Cloudflare Pages API Sync
  MONITORED_USER_ID: process.env.MONITORED_USER_ID || '1097946900147212428',
  USER_STATUS_REFRESH_SECONDS: parseInt(process.env.USER_STATUS_REFRESH_SECONDS || '15', 10),
  CLOUDFLARE_PAGES_URL: process.env.CLOUDFLARE_PAGES_URL || '',
  CF_API_SECRET: process.env.CF_API_SECRET || process.env.KOMERZA_WEBHOOK_SECRET || '',

  // Member Welcome Settings
  WELCOME_ENABLED: process.env.WELCOME_ENABLED !== 'false',
  WELCOME_CHANNEL_ID: process.env.WELCOME_CHANNEL_ID || '1243966099876479137',

  // Review Auto-React Settings
  REVIEW_CHANNEL_ID: process.env.REVIEW_CHANNEL_ID || '1243966300628320336',
  REVIEW_HEART_EMOJI: process.env.REVIEW_HEART_EMOJI || '❤️',

  // Ticket System Settings
  TICKET_PANEL_CHANNEL_ID: process.env.TICKET_PANEL_CHANNEL_ID || '1243966146558820412',
  TICKET_CATEGORY_ID: process.env.TICKET_CATEGORY_ID || '',
  TICKET_LOG_CHANNEL_ID: process.env.TICKET_LOG_CHANNEL_ID || '',

  // Bot Identity & Branding
  APP_NAME: process.env.APP_NAME || 'KEYVAULT',
  DEVELOPER_NAME: 'raeno',
  BOT_LOGO_URL: process.env.BOT_LOGO_URL || 'https://ugc.komerza.com/storefronts/13c090ca-3dc6-4ac2-9bd7-23d87005e49c/fbbf1621-29b1-405a-8cd6-0264b71df20b.webp',

  // Supabase License Key Vault (Disaster Recovery Backup)
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '',
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY || '',

  // Bot Aesthetics (The Last of Us Part II - Seattle Moss & Botanical Theme)
  EMBED_COLORS: {
    PRIMARY: parseInt((process.env.EMBED_COLOR || '3e5341').replace('#', ''), 16), // #3e5341 TLOU2 Seattle Moss Green
    SUCCESS: 0x4f7755,   // Overgrown Forest Green
    WARNING: 0xbfa054,   // Weathered Campfire Amber
    DANGER: 0x8a3333,    // Muted Blood Rust
    INFO: 0x566d61,      // Overcast Pacific Slate
    ACCENT: 0x2b3a2e     // Deep Woodland Shadow
  }
};
