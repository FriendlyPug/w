const { SlashCommandBuilder } = require('discord.js');
const { createSuccessEmbed, createErrorEmbed, createWarningEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');
const { isOrderClaimed, recordClaim, getClaim, getGuildStore } = require('../../services/storageService');
const config = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('claim_role')
    .setDescription('Verify your order and claim your customer role in this server')
    .addStringOption(option =>
      option
        .setName('order_id')
        .setDescription('Your Order ID (from checkout confirmation or email receipt)')
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('email')
        .setDescription('The email address you used at checkout')
        .setRequired(true)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const orderId = interaction.options.getString('order_id').trim();
    const email = interaction.options.getString('email').trim().toLowerCase();
    const guildStore = getGuildStore(interaction.guildId);

    // Check if the order was already claimed
    if (isOrderClaimed(orderId)) {
      const claim = getClaim(orderId);
      if (claim.userId === interaction.user.id) {
        return interaction.editReply({
          embeds: [createWarningEmbed('Already Claimed', `You have already claimed your customer role with order ID \`${orderId}\`.`)]
        });
      } else {
        return interaction.editReply({
          embeds: [createErrorEmbed('Claim Denied', `Order ID \`${orderId}\` has already been claimed by another Discord account. If you believe this is an error, please open a support ticket.`)]
        });
      }
    }

    // Lookup order on Komerza API
    const res = await komerzaClient.getOrder(orderId, guildStore.storeId, guildStore.apiKey);
    if (!res.success || !res.data) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Order Not Found', `No valid order was found with ID \`${orderId}\` for **${guildStore.storeName}**. Please double-check your order ID.`)]
      });
    }

    const order = res.data?.order || res.data;
    const orderEmail = (
      order.customer?.emailAddress ||
      order.customer?.email ||
      order.customerEmail ||
      order.email ||
      ''
    ).trim().toLowerCase();

    // Verify email matches to prevent unauthorized claiming of known order IDs
    if (!orderEmail || orderEmail !== email) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Email Mismatch', 'The email address provided does not match the customer email on this order receipt.')]
      });
    }

    // Verify order status
    const validStatuses = ['Completed', 'Delivered'];
    const currentStatus = order.status || order.orderStatus || 'Pending';

    if (!validStatuses.includes(currentStatus)) {
      if (currentStatus === 'Refunded' || currentStatus === 'Cancelled') {
        return interaction.editReply({
          embeds: [createErrorEmbed('Order Refunded/Cancelled', `This order status is \`${currentStatus}\`, so customer role cannot be granted.`)]
        });
      }
      return interaction.editReply({
        embeds: [createWarningEmbed('Payment Still Processing', `Your order status is \`${currentStatus}\`. Please wait until payment completes and try again in a few moments.`)]
      });
    }

    // Assign Customer Role ID
    const roleId = guildStore.customerRoleId || config.CUSTOMER_ROLE_ID;
    if (!roleId) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Role Not Configured', 'The Customer role is not yet configured for this server. Please have an admin run `/store_setup customer_role:@Role`.')]
      });
    }

    const role = interaction.guild.roles.cache.get(roleId);

    if (!role) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Configuration Error', `Customer role ID \`${roleId}\` was not found in this Discord server. Please notify an administrator.`)]
      });
    }

    const member = interaction.member;
    try {
      if (!member.roles.cache.has(roleId)) {
        await member.roles.add(role, `Claimed via ${guildStore.storeName} Order: ${orderId}`);
      }

      // Record claim in storage to prevent re-use
      recordClaim(orderId, interaction.user.id, interaction.user.tag, email);

      const embed = createSuccessEmbed(
        'Customer Role Granted!',
        `Thank you for your purchase on **${guildStore.storeName}**!\n\n` +
        `• **Role Assigned:** <@&${roleId}>\n` +
        `• **Order ID:** \`${orderId}\`\n` +
        `• **Verified Email:** \`${email}\`\n\n` +
        `You now have full customer perks and access in the server!`
      );

      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      console.error('[claim_role] Role assignment failed:', err);
      await interaction.editReply({
        embeds: [createErrorEmbed('Role Assignment Failed', `Could not assign role. Ensure the bot's role is positioned ABOVE the <@&${roleId}> role in Server Settings → Roles.`)]
      });
    }
  }
};
