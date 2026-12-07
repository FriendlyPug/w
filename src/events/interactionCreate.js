const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { createErrorEmbed, createProductEmbed, extractProductInfo } = require('../utils/embeds');
const stockService = require('../services/stockService');
const komerzaClient = require('../api/komerzaClient');
const config = require('../../config');
const { hasAdminAccess } = require('../utils/permissions');

module.exports = {
  name: 'interactionCreate',
  async execute(interaction) {
    // 1. Handle Button interactions
    if (interaction.isButton()) {
      if (interaction.customId === 'stock_live_refresh') {
        try {
          await interaction.deferReply({ ephemeral: true });
          const success = await stockService.updateSingleMessage(
            interaction.client,
            interaction.channelId,
            interaction.message.id
          );

          if (success) {
            await interaction.editReply({
              content: '✅ **Live stock updated!** Latest inventory synced with **elirakeys.xyz**.'
            });
          } else {
            await interaction.editReply({
              content: '⚠️ Failed to update live stock message. Please try again or use `/stock refresh`.'
            });
          }
        } catch (err) {
          console.error('[Button Interaction] stock_live_refresh error:', err);
          if (interaction.deferred || interaction.replied) {
            await interaction.editReply({ content: '❌ An error occurred refreshing live stock.' }).catch(() => {});
          }
        }
        return;
      }
    }

    // 2. Handle Select Menu interactions (Product catalog details)
    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === 'product_select_detail') {
        const productId = interaction.values[0];
        await interaction.deferReply({ ephemeral: true });

        try {
          const storeUrl = config.KOMERZA_STORE_URL || 'https://elirakeys.xyz';
          let product = null;

          // Attempt to fetch single product or fallback to getProducts list
          const singleRes = await komerzaClient.getProduct(productId);
          if (singleRes.success && singleRes.data) {
            product = singleRes.data?.product || singleRes.data;
          } else {
            const allRes = await komerzaClient.getProducts();
            const list = allRes.data?.data || (Array.isArray(allRes.data) ? allRes.data : []);
            product = list.find(p => p.id === productId || p._id === productId);
          }

          if (!product) {
            return interaction.editReply({
              embeds: [createErrorEmbed('Product Not Found', `Could not load product details for \`${productId}\`.`)]
            });
          }

          const embed = createProductEmbed(product, storeUrl);
          const info = extractProductInfo(product);

          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setLabel(`Purchase ${info.name}`)
              .setStyle(ButtonStyle.Link)
              .setURL(info.productUrl)
              .setEmoji('💳'),
            new ButtonBuilder()
              .setLabel('Visit elirakeys.xyz')
              .setStyle(ButtonStyle.Link)
              .setURL(storeUrl)
              .setEmoji('🛍️')
          );

          await interaction.editReply({ embeds: [embed], components: [row] });
        } catch (err) {
          console.error('[Select Interaction] product_select_detail error:', err);
          await interaction.editReply({
            embeds: [createErrorEmbed('Error', 'Unable to retrieve product details right now.')]
          });
        }
        return;
      }
    }

    // 3. Handle Slash Commands
    if (!interaction.isChatInputCommand()) return;

    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
      console.warn(`[Interaction] Unknown command attempted: ${interaction.commandName}`);
      return;
    }

    // Central Security Gate: Protect all admin commands and live stock commands
    const isAdminCommand = interaction.commandName.startsWith('admin_') || interaction.commandName === 'stock';

    if (isAdminCommand && !hasAdminAccess(interaction)) {
      const roleMention = config.SUPPORT_ROLE_ID ? `<@&${config.SUPPORT_ROLE_ID}>` : 'Support';
      const errorEmbed = createErrorEmbed(
        'Access Denied',
        `You do not have permission to access admin commands.\nThis command requires the ${roleMention} role or Server/Bot Owner access.`
      );
      return interaction.reply({ embeds: [errorEmbed], ephemeral: true });
    }

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`[Interaction] Error executing ${interaction.commandName}:`, error);

      const errorEmbed = createErrorEmbed(
        'Command Execution Error',
        'An unexpected error occurred while executing this command. Please try again later.'
      );

      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ embeds: [errorEmbed], ephemeral: true }).catch(() => {});
      } else {
        await interaction.reply({ embeds: [errorEmbed], ephemeral: true }).catch(() => {});
      }
    }
  }
};
