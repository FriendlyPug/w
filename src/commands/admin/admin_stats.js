const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createBaseEmbed, createErrorEmbed, formatMoney } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_stats')
    .setDescription('[Admin] View elirakeys.xyz store metrics, products, and order counts')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false),

  async execute(interaction) {
    if (!(await assertAdmin(interaction))) return;

    await interaction.deferReply({ ephemeral: true });

    const [storeRes, productsRes, ordersRes, customersRes] = await Promise.all([
      komerzaClient.getStore(),
      komerzaClient.getProducts(),
      komerzaClient.getOrders(),
      komerzaClient.getCustomers()
    ]);

    if (!storeRes.success && !productsRes.success) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Failed to Fetch Stats', storeRes.error || productsRes.error || 'Check your store API credentials.')]
      });
    }

    function extractList(data) {
      if (!data) return [];
      if (Array.isArray(data)) return data;
      if (Array.isArray(data.items)) return data.items;
      if (Array.isArray(data.products)) return data.products;
      if (Array.isArray(data.orders)) return data.orders;
      if (Array.isArray(data.customers)) return data.customers;
      if (Array.isArray(data.data)) return data.data;
      return [];
    }

    const store = storeRes.data || {};
    const products = extractList(productsRes.data);
    const orders = extractList(ordersRes.data);
    const customers = extractList(customersRes.data);

    const completedOrders = orders.filter(o => o.status === 'Completed' || o.status === 'Delivered');
    const totalRevenue = completedOrders.reduce((acc, curr) => {
      const amt = parseFloat(curr.amountPaid !== undefined ? curr.amountPaid : (curr.amount !== undefined ? curr.amount : (curr.totalAmount || curr.total || 0))) || 0;
      return acc + amt;
    }, 0);
    const storeCurrency = store.currencyCode || store.currency || 'USD';

    const embed = createBaseEmbed(`📊 Store Metrics: ${store.name || 'elirakeys.xyz'}`)
      .addFields(
        { name: '🛍️ Active Products', value: `\`${products.length}\``, inline: true },
        { name: '📦 Total Orders', value: `\`${orders.length}\``, inline: true },
        { name: '👥 Total Customers', value: `\`${customers.length}\``, inline: true },
        { name: '✅ Completed Orders', value: `\`${completedOrders.length}\``, inline: true },
        { name: '💰 Revenue (Sample)', value: `\`${formatMoney(totalRevenue, storeCurrency)}\``, inline: true },
        { name: '🆔 Store ID', value: `\`${store.id || komerzaClient.defaultStoreId}\``, inline: true }
      );

    await interaction.editReply({ embeds: [embed] });
  }
};
