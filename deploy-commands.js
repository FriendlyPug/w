const { REST, Routes } = require('discord.js');
const fs = require('fs');
const path = require('path');
const config = require('./config');

const commands = [];

// Helper to recursively collect command files
function loadCommandFiles(dir) {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      loadCommandFiles(fullPath);
    } else if (file.endsWith('.js')) {
      const command = require(fullPath);
      if (command.data && typeof command.data.toJSON === 'function') {
        commands.push(command.data.toJSON());
      }
    }
  }
}

loadCommandFiles(path.join(__dirname, 'src/commands'));

if (!config.DISCORD_TOKEN) {
  console.error('❌ DISCORD_TOKEN is missing in .env! Please fill it out before deploying commands.');
  process.exit(1);
}

if (!config.CLIENT_ID) {
  console.error('❌ CLIENT_ID is missing in .env! Please fill it out before deploying commands.');
  process.exit(1);
}

const rest = new REST({ version: '10' }).setToken(config.DISCORD_TOKEN);

(async () => {
  try {
    console.log(`🔄 Refreshing ${commands.length} application (/) commands...`);

    if (config.GUILD_ID) {
      // Guild deployment for instant updates
      const guildData = await rest.put(
        Routes.applicationGuildCommands(config.CLIENT_ID, config.GUILD_ID),
        { body: commands }
      );
      console.log(`✅ Successfully reloaded ${guildData.length} application (/) commands in guild ${config.GUILD_ID}!`);
    }

    // Global deployment so commands work in any guild the bot joins
    const globalData = await rest.put(
      Routes.applicationCommands(config.CLIENT_ID),
      { body: commands }
    );
    console.log(`✅ Successfully reloaded ${globalData.length} application (/) commands globally!`);
  } catch (error) {
    console.error('❌ Error deploying commands:', error);
  }
})();
