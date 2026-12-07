const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_sync')
    .setDescription('[Admin] Force re-sync slash commands with Discord API')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addBooleanOption(option =>
      option
        .setName('guild_only')
        .setDescription('Sync exclusively for this guild (instant) or globally')
        .setRequired(false)
    ),

  async execute(interaction) {
    if (!(await assertAdmin(interaction))) return;

    await interaction.deferReply({ ephemeral: true });

    const guildOnly = interaction.options.getBoolean('guild_only') ?? true;

    try {
      const commands = [];
      for (const cmd of interaction.client.commands.values()) {
        commands.push(cmd.data.toJSON());
      }

      if (guildOnly && interaction.guild) {
        await interaction.guild.commands.set(commands);
        await interaction.editReply({
          embeds: [createSuccessEmbed('Commands Synced', `Successfully registered **${commands.length}** slash commands in **${interaction.guild.name}**!`)]
        });
      } else {
        await interaction.client.application.commands.set(commands);
        await interaction.editReply({
          embeds: [createSuccessEmbed('Global Commands Synced', `Successfully registered **${commands.length}** slash commands globally across Discord!`)]
        });
      }
    } catch (err) {
      console.error('[admin_sync] Error syncing commands:', err);
      await interaction.editReply({
        embeds: [createErrorEmbed('Sync Failed', err.message)]
      });
    }
  }
};
