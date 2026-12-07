const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { assertAdmin } = require('../../utils/permissions');
const { createBaseEmbed, createErrorEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin_coupons')
    .setDescription('[Admin] View active discount coupons and promo codes for the store')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false),

  async execute(interaction) {
    if (!(await assertAdmin(interaction))) return;

    await interaction.deferReply({ ephemeral: true });

    const res = await komerzaClient.getCoupons();
    if (!res.success) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Failed to Fetch Coupons', res.error || 'Check coupons API permissions.')]
      });
    }

    const coupons = Array.isArray(res.data) ? res.data : (res.data?.items || []);
    if (coupons.length === 0) {
      return interaction.editReply({
        embeds: [createBaseEmbed('🏷️ Store Coupons', 'No discount coupons currently configured.')]
      });
    }

    const list = coupons.slice(0, 15).map((c, i) => {
      const code = c.code || c.name || 'CODE';
      const discount = c.discountType === 'Percentage' || c.type === 'percent' ? `${c.discountValue || c.value}% OFF` : `$${c.discountValue || c.value} OFF`;
      const uses = c.usageCount !== undefined ? `Uses: ${c.usageCount}` : '';
      return `${i + 1}. **\`${code}\`** - ${discount} ${uses ? `(${uses})` : ''}`;
    }).join('\n');

    const embed = createBaseEmbed('🏷️ Active Store Coupons', list);
    await interaction.editReply({ embeds: [embed] });
  }
};
