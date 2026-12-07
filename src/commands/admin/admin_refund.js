const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_refund')
    .setDescription('[Admin] Issue a refund for an elirakeys.xyz order')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addStringOption(option =>
      option
        .setName('order_id')
        .setDescription('elirakeys.xyz Order ID to refund')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!(await assertAdmin(interaction))) return;

    const orderId = interaction.options.getString('order_id').trim();
    await interaction.deferReply({ ephemeral: true });

    const storageService = require('../../services/storageService');
    const guildStore = storageService.getGuildStore(interaction.guildId);

    const res = await komerzaClient.refundOrder(orderId, guildStore.storeId, guildStore.apiKey);
    if (!res.success) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Refund Failed', res.error || `Failed to trigger refund on order for **${guildStore.storeName}**.`)]
      });
    }

    const embed = createSuccessEmbed(
      'Order Refunded',
      `Successfully triggered refund for order \`${orderId}\` on **${guildStore.storeName}**.`
    );
    await interaction.editReply({ embeds: [embed] });
  }
};
