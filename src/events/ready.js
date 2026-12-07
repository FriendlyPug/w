const { ActivityType, Events } = require('discord.js');
const config = require('../../config');
const uptimeService = require('../services/uptimeService');
const stockService = require('../services/stockService');
const userStatusService = require('../services/userStatusService');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`=============================================`);
    console.log(`🚀 elirakeys.xyz Discord Bot is ONLINE!`);
    console.log(`🤖 Logged in as: ${client.user.tag} (${client.user.id})`);
    console.log(`👑 Developer & Owner: raeno (${config.OWNER_ID})`);
    console.log(`🛡️ Support Role ID: ${config.SUPPORT_ROLE_ID}`);
    console.log(`🎖️ Customer Role ID: ${config.CUSTOMER_ROLE_ID || 'Not configured'}`);
    console.log(`🌐 Connected Guilds: ${client.guilds.cache.size}`);
    console.log(`=============================================`);

    client.user.setPresence({
      activities: [
        {
          name: 'elirakeys.xyz | by raeno',
          type: ActivityType.Watching
        }
      ],
      status: 'online'
    });

    // Start active uptime monitoring for elirakeys.xyz
    uptimeService.start(client);

    // Start live stock monitor for auto-updating live messages
    stockService.start(client);

    // Start live Discord user status monitor (Default: 1097946900147212428)
    userStatusService.start(client);
  }
};
