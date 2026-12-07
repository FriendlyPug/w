const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createBaseEmbed } = require('../../utils/embeds');
const config = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_setup_guide')
    .setDescription('[Admin] Step-by-step guide to connect this bot with store dashboard')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false),

  async execute(interaction) {
    if (!(await assertAdmin(interaction))) return;

    const embed = createBaseEmbed('🔌 elirakeys.xyz Integration Setup Guide')
      .setThumbnail(config.BOT_LOGO_URL)
      .setDescription(
        'Follow these steps to link your bot with **elirakeys.xyz** for automatic role assignment, order webhooks, and checkout integration.'
      )
      .addFields(
        {
          name: '1️⃣ Configure Discord Developer Portal',
          value: [
            '1. Go to [Discord Developer Portal](https://discord.com/developers/applications)',
            '2. Open your Application → **OAuth2** tab → **Redirects**',
            '3. Add the redirect URL from your store dashboard',
            '4. In the **Bot** tab, enable **Server Members Intent**',
            '5. Copy your **Client ID**, **Client Secret**, and **Bot Token**'
          ].join('\n')
        },
        {
          name: '2️⃣ Connect in Merchant Dashboard',
          value: [
            '1. Open your store merchant dashboard Discord settings',
            '2. Click **Use Custom Bot**',
            `3. Enter your **Server (Guild) ID**: \`${interaction.guild?.id || 'Your Server ID'}\``,
            '4. Enter your **Client ID**, **Client Secret**, and **Bot Token**',
            '5. Click **Save & Connect**'
          ].join('\n')
        },
        {
          name: '3️⃣ Discord Role Hierarchy (CRITICAL)',
          value: [
            `• Staff / Support Role ID: <@&${config.SUPPORT_ROLE_ID}> (\`${config.SUPPORT_ROLE_ID}\`)`,
            `• Target Customer Role ID: ${config.CUSTOMER_ROLE_ID ? `<@&${config.CUSTOMER_ROLE_ID}> (\`${config.CUSTOMER_ROLE_ID}\`)` : '`Not configured`'}`,
            '• **Drag the bot’s role HIGHER than managed roles** in Server Settings → Roles.',
            '• Discord forbids bots from granting roles higher than their own highest role.'
          ].join('\n')
        },
        {
          name: '4️⃣ Setup Store Webhooks (Instant Role & Order Logs)',
          value: [
            '1. In Dashboard, open **Developers → Webhooks**',
            `2. Add Endpoint: \`http://<YOUR_PUBLIC_IP_OR_DOMAIN>:${config.WEBHOOK_PORT}/webhook\``,
            '3. Subscribe to events: `order.completed`, `order.refunded`',
            '4. Copy the signing secret and paste into `KOMERZA_WEBHOOK_SECRET` in `.env`',
            `5. Set \`WEBHOOK_CHANNEL_ID\` in `.env` to receive purchase embeds.`
          ].join('\n')
        }
      );

    await interaction.reply({ embeds: [embed], ephemeral: true });
  }
};
