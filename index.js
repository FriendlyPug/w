const { Client, Collection, GatewayIntentBits } = require('discord.js');
const { DefaultWebSocketManagerOptions } = require('@discordjs/ws');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { startWebhookServer } = require('./src/services/webhookServer');

// Configure Discord Gateway Identify properties so Discord displays the iOS mobile status icon
DefaultWebSocketManagerOptions.identifyProperties = {
  browser: 'Discord iOS',
  device: 'Discord iOS',
  os: 'iOS'
};

// Initialize Discord Client with required Gateway Intents
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // Required for managing roles, fetching members, and welcome messages
    GatewayIntentBits.GuildPresences, // Required for live Discord user status & activity tracking
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates // Required for joining voice channels and playing Spotify playlists
  ]
});

client.commands = new Collection();

// Recursive command loader
function loadCommands(dir) {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      loadCommands(fullPath);
    } else if (file.endsWith('.js')) {
      const command = require(fullPath);
      if (command.data && command.execute) {
        client.commands.set(command.data.name, command);
      } else {
        console.warn(`[Commands] Command at ${fullPath} is missing data or execute.`);
      }
    }
  }
}

// Load commands
loadCommands(path.join(__dirname, 'src/commands'));
console.log(`[Commands] Loaded ${client.commands.size} slash commands.`);

// Load events
const eventsPath = path.join(__dirname, 'src/events');
const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.js'));

for (const file of eventFiles) {
  const filePath = path.join(eventsPath, file);
  const event = require(filePath);
  if (event.once) {
    client.once(event.name, (...args) => event.execute(...args));
  } else {
    client.on(event.name, (...args) => event.execute(...args));
  }
}
console.log(`[Events] Loaded ${eventFiles.length} event listeners.`);

// Start Express Webhook Server (Komerza webhooks)
if (config.ENABLE_WEBHOOK_SERVER) {
  startWebhookServer(client);
}

// Handle unhandled exceptions gracefully
process.on('unhandledRejection', error => {
  console.error('[Unhandled Rejection]', error);
});

process.on('uncaughtException', error => {
  console.error('[Uncaught Exception]', error);
});

// Authenticate and connect
if (!config.DISCORD_TOKEN) {
  console.warn('\n⚠️ WARNING: DISCORD_TOKEN is not set in your .env file!');
  console.warn('👉 Please configure DISCORD_TOKEN and CLIENT_ID in .env before running.\n');
} else {
  client.login(config.DISCORD_TOKEN).catch(err => {
    if (err.message && err.message.toLowerCase().includes('disallowed intents')) {
      console.warn('\n⚠️ [Discord Intents] "Presence Intent" is not enabled in the Discord Developer Portal.');
      console.warn('👉 To get real-time Gateway status updates, enable "PRESENCE INTENT" under Bot -> Privileged Gateway Intents at https://discord.com/developers/applications');
      console.warn('🔄 Retrying login without GuildPresences intent (fallback mode active)...\n');
      client.options.intents.remove(GatewayIntentBits.GuildPresences);
      client.login(config.DISCORD_TOKEN).catch(retryErr => {
        console.error('❌ Failed to login to Discord:', retryErr.message);
      });
    } else {
      console.error('❌ Failed to login to Discord:', err.message);
    }
  });
}
