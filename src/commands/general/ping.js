const { SlashCommandBuilder } = require('discord.js');
const { createBaseEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');
const config = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check Discord WebSocket latency and elirakeys.xyz service connectivity'),

  async execute(interaction) {
    const sent = await interaction.deferReply({ fetchReply: true });
    const wsPing = interaction.client.ws.ping;
    const roundtrip = sent.createdTimestamp - interaction.createdTimestamp;

    // Check Storefront API status
    const komerzaPing = await komerzaClient.ping();

    const embed = createBaseEmbed('🏓 Latency & Service Status')
      .setThumbnail(config.BOT_LOGO_URL)
      .addFields(
        { name: '🤖 Bot Latency', value: `\`${roundtrip}ms\``, inline: true },
        { name: '🌐 Discord Gateway', value: `\`${wsPing}ms\``, inline: true },
        {
          name: '🌿 Storefront API (Elirakeys.xyz)',
          value: komerzaPing.online
            ? `✅ Online (\`${komerzaPing.latencyMs}ms\`)${komerzaPing.authenticated ? ' • Authenticated' : ' • Key Pending'}`
            : `⚠️ Unreachable (${komerzaPing.error || 'Check network'})`,
          inline: false
        }
      );

    await interaction.editReply({ embeds: [embed] });
  }
};
