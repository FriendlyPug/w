const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');
const config = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_give_role')
    .setDescription('[Admin] Manually grant the customer role to a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('The guild member to grant the customer role to')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!(await assertAdmin(interaction))) return;

    await interaction.deferReply({ ephemeral: true });

    const targetUser = interaction.options.getUser('user');
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);

    if (!member) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Member Not Found', 'Could not locate that member in this server.')]
      });
    }

    const roleId = config.CUSTOMER_ROLE_ID;
    if (!roleId) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Role Not Configured', 'CUSTOMER_ROLE_ID is not configured in .env.')]
      });
    }

    const role = interaction.guild.roles.cache.get(roleId);

    if (!role) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Role Not Found', `Role ID \`${roleId}\` does not exist in this guild.`)]
      });
    }

    try {
      await member.roles.add(role, `Manually granted by staff ${interaction.user.tag}`);
      const embed = createSuccessEmbed(
        'Customer Role Granted',
        `Successfully gave role <@&${roleId}> to <@${member.id}> (\`${member.user.tag}\`).`
      );
      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      console.error('[admin_give_role] Error:', err);
      await interaction.editReply({
        embeds: [createErrorEmbed('Permission Error', `Failed to assign role. Make sure the bot role is positioned higher than <@&${roleId}>.`)]
      });
    }
  }
};
