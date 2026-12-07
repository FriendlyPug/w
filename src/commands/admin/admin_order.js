const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertSupport, isAdmin } = require('../../utils/permissions');
const { createOrderEmbed, createErrorEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_order')
    .setDescription('[Staff] Inspect order status, customer info, and fulfillment details')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addStringOption(option =>
      option
        .setName('order_id')
        .setDescription('elirakeys.xyz Order ID')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!(await assertSupport(interaction))) return;

    const orderId = interaction.options.getString('order_id').trim();
    await interaction.deferReply({ ephemeral: true });

    const storageService = require('../../services/storageService');
    const guildStore = storageService.getGuildStore(interaction.guildId);

    const res = await komerzaClient.getOrder(orderId, guildStore.storeId, guildStore.apiKey);
    if (!res.success || !res.data) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Order Not Found', res.error || `Could not find order \`${orderId}\` for **${guildStore.storeName}**.`)]
      });
    }

    // Admins/Owner see unmasked keys; Support role sees customer & order data with keys protected
    const userIsAdmin = isAdmin(interaction);
    const embed = createOrderEmbed(res.data, { isStaff: true, showKeys: userIsAdmin });
    await interaction.editReply({ embeds: [embed] });
  }
};
