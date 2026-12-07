const { SlashCommandBuilder, ChannelType, PermissionsBitField, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');
const stockService = require('../../services/stockService');
const storageService = require('../../services/storageService');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('stock')
    .setDescription('Manage and display elirakeys.xyz live product stock')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addSubcommand(sub =>
      sub
        .setName('send')
        .setDescription('[Staff] Send a live auto-updating stock message to a channel')
        .addChannelOption(opt =>
          opt
            .setName('channel')
            .setDescription('Channel to post live stock in (default: current channel)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('refresh')
        .setDescription('[Staff] Force an immediate live update of all stock displays')
    )
    .addSubcommand(sub =>
      sub
        .setName('view')
        .setDescription('View current real-time stock levels for all products')
    )
    .addSubcommand(sub =>
      sub
        .setName('stop')
        .setDescription('[Staff] Stop monitoring a live stock message in this channel')
        .addStringOption(opt =>
          opt
            .setName('message_id')
            .setDescription('Specific Message ID to stop monitoring (optional)')
            .setRequired(false)
        )
    ),

  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();

    // /stock view is accessible to staff/admin or everyone
    if (subcommand === 'view') {
      await interaction.deferReply();
      const payload = await stockService.generateStockPayload(interaction.guildId);
      return interaction.editReply(payload);
    }

    // Staff commands: send, refresh, stop strictly require Support Role or Owner
    if (!(await assertAdmin(interaction))) {
      return;
    }

    if (subcommand === 'send') {
      await interaction.deferReply({ ephemeral: true });

      const targetChannel = interaction.options.getChannel('channel') || interaction.channel;

      if (!targetChannel || !targetChannel.isTextBased()) {
        return interaction.editReply({
          embeds: [createErrorEmbed('Invalid Channel', 'Please specify a valid text channel.')]
        });
      }

      // Check bot permissions in target channel
      if (interaction.guild) {
        const botMember = interaction.guild.members.me;
        if (botMember) {
          const perms = targetChannel.permissionsFor(botMember);
          if (!perms.has(PermissionsBitField.Flags.SendMessages) || !perms.has(PermissionsBitField.Flags.EmbedLinks)) {
            return interaction.editReply({
              embeds: [
                createErrorEmbed(
                  'Missing Permissions',
                  `The bot requires **Send Messages** and **Embed Links** permissions in ${targetChannel}.`
                )
              ]
            });
          }
        }
      }

      try {
        const payload = await stockService.generateStockPayload(interaction.guildId);
        const sentMessage = await targetChannel.send(payload);

        // Register monitor in storage
        storageService.addLiveStockMonitor({
          guildId: interaction.guildId || '',
          channelId: targetChannel.id,
          messageId: sentMessage.id
        });

        const successEmbed = createSuccessEmbed(
          'Live Stock Monitor Deployed',
          `Successfully posted live stock monitor in ${targetChannel}!\n\n` +
          `• **Message Link:** [Jump to Message](${sentMessage.url})\n` +
          `• **Message ID:** \`${sentMessage.id}\`\n` +
          `• **Live Sync:** Monitored and modified live automatically on purchase and every 60s.\n` +
          `• **Interactive Refresh:** Users can click **🔄 Refresh Stock** on the message anytime.`
        );

        await interaction.editReply({ embeds: [successEmbed] });
      } catch (err) {
        console.error('[Command /stock send] Error:', err);
        await interaction.editReply({
          embeds: [createErrorEmbed('Deployment Failed', `Failed to send stock message: ${err.message}`)]
        });
      }
    } else if (subcommand === 'refresh') {
      await interaction.deferReply({ ephemeral: true });

      const monitors = storageService.getLiveStockMonitors();
      if (monitors.length === 0) {
        return interaction.editReply({
          embeds: [
            createErrorEmbed(
              'No Monitored Messages',
              'There are no active live stock messages configured. Use `/stock send` to deploy one in a channel.'
            )
          ]
        });
      }

      await stockService.updateAllLiveMessages(interaction.client);

      const successEmbed = createSuccessEmbed(
        'Stock Refreshed',
        `Successfully forced live update for **${monitors.length}** monitored stock display(s).`
      );
      await interaction.editReply({ embeds: [successEmbed] });
    } else if (subcommand === 'stop') {
      await interaction.deferReply({ ephemeral: true });

      const specificMsgId = interaction.options.getString('message_id');
      const monitors = storageService.getLiveStockMonitors();

      if (specificMsgId) {
        storageService.removeLiveStockMonitor(specificMsgId);
        return interaction.editReply({
          embeds: [createSuccessEmbed('Monitor Stopped', `Stopped monitoring live stock message \`${specificMsgId}\`.`)]
        });
      }

      // Stop any monitors in the current channel
      const channelMonitors = monitors.filter(m => m.channelId === interaction.channelId);
      if (channelMonitors.length === 0) {
        return interaction.editReply({
          embeds: [createErrorEmbed('Not Found', 'No active live stock monitor found in this channel.')]
        });
      }

      for (const m of channelMonitors) {
        storageService.removeLiveStockMonitor(m.messageId);
      }

      return interaction.editReply({
        embeds: [
          createSuccessEmbed(
            'Channel Monitors Removed',
            `Stopped monitoring ${channelMonitors.length} live stock message(s) in this channel.`
          )
        ]
      });
    }
  }
};
