const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_deliver')
    .setDescription('[Admin] Force manual delivery of an order')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addStringOption(option =>
      option
        .setName('order_id')
        .setDescription('elirakeys.xyz Order ID to deliver')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!(await assertAdmin(interaction))) return;

    const orderId = interaction.options.getString('order_id').trim();
    await interaction.deferReply({ ephemeral: true });

    const storageService = require('../../services/storageService');
    const guildStore = storageService.getGuildStore(interaction.guildId);

    const res = await komerzaClient.deliverOrder(orderId, guildStore.storeId, guildStore.apiKey);
    if (!res.success) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Delivery Failed', res.error || `Failed to trigger delivery for order on **${guildStore.storeName}**.`)]
      });
    }

    const embed = createSuccessEmbed(
      'Order Delivery Triggered',
      `Successfully triggered delivery for order \`${orderId}\` on **${guildStore.storeName}**.`
    );
    await interaction.editReply({ embeds: [embed] });
  }
};
