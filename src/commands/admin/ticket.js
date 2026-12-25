const { SlashCommandBuilder, ChannelType, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createSuccessEmbed, createErrorEmbed, createBaseEmbed } = require('../../utils/embeds');
const ticketService = require('../../services/ticketService');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Manage the server support ticket system')
    .addSubcommand(sub =>
      sub
        .setName('panel')
        .setDescription('Post the interactive Ticket Creation panel in a channel (Staff/Owner)')
        .addChannelOption(opt =>
          opt
            .setName('channel')
            .setDescription('Channel to send the panel to (defaults to current channel)')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(false)
        )
        .addStringOption(opt =>
          opt.setName('title').setDescription('Custom panel embed title').setRequired(false)
        )
        .addStringOption(opt =>
          opt.setName('description').setDescription('Custom panel embed description').setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('setup')
        .setDescription('Configure the ticket category and transcript log channel (Staff/Owner)')
        .addChannelOption(opt =>
          opt
            .setName('category')
            .setDescription('Category where new ticket channels will be created')
            .addChannelTypes(ChannelType.GuildCategory)
            .setRequired(false)
        )
        .addChannelOption(opt =>
          opt
            .setName('log_channel')
            .setDescription('Channel where closed ticket logs & transcripts are sent')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('add')
        .setDescription('Add a user to the current ticket channel (Staff/Owner)')
        .addUserOption(opt =>
          opt.setName('user').setDescription('User to add to this ticket').setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('remove')
        .setDescription('Remove a user from the current ticket channel (Staff/Owner)')
        .addUserOption(opt =>
          opt.setName('user').setDescription('User to remove from this ticket').setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('claim')
        .setDescription('Claim the current ticket (Staff/Owner)')
    )
    .addSubcommand(sub =>
      sub
        .setName('close')
        .setDescription('Close the current ticket channel')
        .addStringOption(opt =>
          opt.setName('reason').setDescription('Reason for closing the ticket').setRequired(false)
        )
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'panel') {
      if (!(await assertAdmin(interaction))) return;
      const targetChannel = interaction.options.getChannel('channel') || interaction.channel;
      const title = interaction.options.getString('title');
      const description = interaction.options.getString('description');

      const payload = ticketService.buildPanelPayload(interaction.guild, title, description);
      await targetChannel.send(payload);

      return interaction.reply({
        embeds: [createSuccessEmbed('Ticket Panel Posted', `Sent the ticket creation panel to <#${targetChannel.id}>.`)],
        ephemeral: true
      });
    }

    if (sub === 'setup') {
      if (!(await assertAdmin(interaction))) return;
      const category = interaction.options.getChannel('category');
      const logChannel = interaction.options.getChannel('log_channel');

      const updates = {};
      if (category) updates.categoryId = category.id;
      if (logChannel) updates.logChannelId = logChannel.id;

      const updated = ticketService.updateGuildSettings(interaction.guildId, updates);
      const embed = createBaseEmbed('🎫 Ticket System Settings')
        .addFields(
          { name: '📁 Ticket Category', value: updated.categoryId ? `<#${updated.categoryId}>` : '`None (top of server)`', inline: true },
          { name: '📜 Log Channel', value: updated.logChannelId ? `<#${updated.logChannelId}>` : '`Disabled`', inline: true }
        );

      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    const ticket = ticketService.getTicket(interaction.channelId);
    if (!ticket) {
      return interaction.reply({
        embeds: [createErrorEmbed('Not a Ticket Channel', 'This command can only be used inside an active ticket channel.')],
        ephemeral: true
      });
    }

    if (sub === 'add') {
      if (!(await assertAdmin(interaction))) return;
      const user = interaction.options.getUser('user');
      await interaction.channel.permissionOverwrites.edit(user.id, {
        [PermissionFlagsBits.ViewChannel]: true,
        [PermissionFlagsBits.SendMessages]: true,
        [PermissionFlagsBits.ReadMessageHistory]: true,
        [PermissionFlagsBits.AttachFiles]: true
      });
      return interaction.reply({
        embeds: [createSuccessEmbed('User Added', `<@${user.id}> has been added to this ticket.`)]
      });
    }

    if (sub === 'remove') {
      if (!(await assertAdmin(interaction))) return;
      const user = interaction.options.getUser('user');
      if (user.id === ticket.userId) {
        return interaction.reply({
          embeds: [createErrorEmbed('Cannot Remove Creator', 'You cannot remove the user who opened this ticket.')],
          ephemeral: true
        });
      }
      await interaction.channel.permissionOverwrites.delete(user.id);
      return interaction.reply({
        embeds: [createSuccessEmbed('User Removed', `<@${user.id}> has been removed from this ticket.`)]
      });
    }

    if (sub === 'claim') {
      return ticketService.claimTicket(interaction);
    }

    if (sub === 'close') {
      const canClose =
        interaction.user.id === ticket.userId ||
        ticketService.isStaff(interaction.member, interaction.guild, interaction.user.id);

      if (!canClose) {
        return interaction.reply({
          embeds: [createErrorEmbed('Access Denied', 'Only the ticket creator or Support Staff can close this ticket.')],
          ephemeral: true
        });
      }

      const reason = interaction.options.getString('reason') || 'Closed via /ticket close';
      await interaction.reply({
        content: '🔒 Closing ticket...',
        ephemeral: true
      });
      return ticketService.closeTicket(interaction.channel, interaction.user, reason);
    }
  }
};
