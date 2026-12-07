const { SlashCommandBuilder } = require('discord.js');
const { createOrderEmbed, createErrorEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('order_status')
    .setDescription('Check the delivery status of an order from elirakeys.xyz')
    .addStringOption(option =>
      option
        .setName('order_id')
        .setDescription('Your elirakeys.xyz Order ID (GUID or order reference)')
        .setRequired(true)
    ),

  async execute(interaction) {
    const orderId = interaction.options.getString('order_id').trim();
    await interaction.deferReply({ ephemeral: true });

    const storageService = require('../../services/storageService');
    const guildStore = storageService.getGuildStore(interaction.guildId);

    const res = await komerzaClient.getOrder(orderId, guildStore.storeId, guildStore.apiKey);
    if (!res.success || !res.data) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Order Not Found', `Could not find an order with ID \`${orderId}\` for **${guildStore.storeName}**. Please check your confirmation email.`)]
      });
    }

    const embed = createOrderEmbed(res.data, false);
    await interaction.editReply({ embeds: [embed] });
  }
};
