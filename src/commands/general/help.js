const { SlashCommandBuilder } = require('discord.js');
const { createBaseEmbed } = require('../../utils/embeds');
const { isOwner, hasAdminAccess } = require('../../utils/permissions');
const config = require('../../../config');

function formatRole(guild, roleId) {
  if (!roleId) return '`Not configured`';
  const role = guild?.roles?.cache?.get(roleId);
  return role ? `\`${roleId}\` (<@&${roleId}>)` : `\`${roleId}\``;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Display available elirakeys.xyz bot commands and guide'),

  async execute(interaction) {
    const userIsOwner = isOwner(interaction);
    const canSeeAdmin = hasAdminAccess(interaction);

    const embed = createBaseEmbed('🌿 Elirakeys.xyz • Since 2024')
      .setThumbnail(config.BOT_LOGO_URL)
      .setDescription(
        `Official Discord companion for **Elirakeys.xyz** (Operating since 2024), developed and owned by **raeno** (<@${config.OWNER_ID}>).\nDirect access to our digital catalog, instant order fulfillment, automatic customer roles, and live website monitoring.`
      )
      .addFields(
        {
          name: '🛍️ Customer & Community Commands',
          value: [
            '`/store` - View Elirakeys.xyz storefront information & link',
            '`/products` - Browse available products, variants, and live prices',
            '`/order_status [order_id]` - Track the fulfillment of your order',
            '`/claim_role [order_id] [email]` - Verify your purchase to claim your Customer role',
            '`/uptime` - Check live status and latency of Elirakeys.xyz',
            '`/ping` - Test Discord WebSocket and API latency',
            '`/help` - Show this commands guide'
          ].join('\n')
        }
      );

    // Only display Admin/Support Commands and Configured Roles & Access if user has Support Role or is Owner
    if (canSeeAdmin) {
      const adminCmds = [
        '`/stock send [channel]` - Send auto-updating live stock monitor to a channel',
        '`/stock refresh` - Force immediate live sync across all stock monitors',
        '`/stock stop [message_id]` - Stop monitoring live stock message in channel',
        '`/admin_order [order_id]` - Inspect order details and status for customer tickets',
        '`/admin_stats` - View store analytics, products count, and orders',
        '`/admin_coupons` - View active discount codes',
        '`/admin_give_role [user]` - Manually grant Customer Role to a member',
        '`/admin_remove_role [user]` - Manually revoke Customer Role from a member',
        '`/admin_deliver [order_id]` - Force manual delivery of an order',
        '`/admin_refund [order_id]` - Process a store refund for an order',
        '`/admin_sync` - Force refresh and synchronize slash commands',
        '`/admin_setup_guide` - Instructions to link the bot with store dashboard'
      ];

      embed.addFields(
        {
          name: userIsOwner ? '👑 Owner Commands (Full Access)' : '🛡️ Admin & Support Commands',
          value: adminCmds.join('\n')
        },
        {
          name: '🔐 Configured Roles & Access',
          value: [
            `• **Bot Owner ID:** \`${config.OWNER_ID}\` (<@${config.OWNER_ID}>)`,
            `• **Support Role ID:** ${formatRole(interaction.guild, config.SUPPORT_ROLE_ID)}`,
            `• **Customer Role ID:** ${formatRole(interaction.guild, config.CUSTOMER_ROLE_ID)}`
          ].join('\n')
        }
      );
    }

    await interaction.reply({ embeds: [embed], ephemeral: true });
  }
};
