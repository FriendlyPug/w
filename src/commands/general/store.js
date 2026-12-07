const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { createBaseEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');
const config = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('store')
    .setDescription('View store details, announcements, and storefront link'),

  async execute(interaction) {
    await interaction.deferReply();

    const storageService = require('../../services/storageService');
    const guildStore = storageService.getGuildStore(interaction.guildId);
    const storeUrl = guildStore.storeUrl || 'https://elirakeys.xyz';
    let storeInfo = null;

    if (guildStore.apiKey && guildStore.storeId) {
      const res = await komerzaClient.getStore(guildStore.storeId, guildStore.apiKey);
      if (res.success && res.data) {
        storeInfo = res.data;
      }
    }

    const rawName = storeInfo?.name || guildStore.storeName || 'Elira';
    const formattedName = rawName.charAt(0).toUpperCase() + rawName.slice(1);
    const title = `🌿 ${formattedName}`;
    const description = storeInfo?.description || 'A secure, faster way to buy digital licenses.';

    const embed = createBaseEmbed(title, description)
      .addFields(
        { name: '🌐 Storefront URL', value: `[${formattedName}](${storeUrl})`, inline: false },
        { name: '⚡ Instant Delivery', value: 'Instant automated delivery on checkout with auto Discord customer role', inline: true },
        { name: '🛡️ Secure Payments', value: 'Cards, Apple Pay, Crypto, PayPal & Stripe Supported', inline: true }
      );

    embed.setThumbnail(storeInfo?.logoUrl || storeInfo?.faviconUrl || config.BOT_LOGO_URL);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel(`Visit ${formattedName}`)
        .setStyle(ButtonStyle.Link)
        .setURL(storeUrl)
        .setEmoji('🌿')
    );

    await interaction.editReply({ embeds: [embed], components: [row] });
  }
};
