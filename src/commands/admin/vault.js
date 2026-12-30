const { SlashCommandBuilder } = require('discord.js');
const { assertAdmin, assertOwner } = require('../../utils/permissions');
const { createBaseEmbed, createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');
const storageService = require('../../services/storageService');
const supabaseVault = require('../../services/supabaseVault');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vault')
    .setDescription('Supabase License Key Vault backup & recovery tools (Staff/Owner)')
    .addSubcommand(sub =>
      sub.setName('status').setDescription('Check Supabase Vault connection and backed-up key counts')
    )
    .addSubcommand(sub =>
      sub.setName('sync').setDescription('Sync orders & delivered license keys from Komerza into Supabase Vault')
    )
    .addSubcommand(sub =>
      sub
        .setName('add')
        .setDescription('Manually back up a license key into Supabase Vault (Owner only)')
        .addStringOption(opt => opt.setName('product').setDescription('Product name').setRequired(true))
        .addStringOption(opt => opt.setName('key').setDescription('License key value').setRequired(true))
        .addStringOption(opt => opt.setName('variant').setDescription('Optional variant name').setRequired(false))
        .addStringOption(opt => opt.setName('notes').setDescription('Optional notes').setRequired(false))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const guildStore = storageService.getGuildStore(interaction.guildId);

    if (sub === 'status') {
      if (!(await assertAdmin(interaction))) return;
      await interaction.deferReply({ ephemeral: true });

      const status = await supabaseVault.getStatus(guildStore.storeId);
      const embed = createBaseEmbed(
        '🗄️ Supabase License Key Vault',
        status.connected
          ? `Connected to Supabase Vault for **${guildStore.storeName}**.`
          : (status.message || status.error || 'Supabase is not configured.')
      ).addFields(
        { name: 'Connection', value: status.connected ? '🟢 Connected' : '🔴 Offline / Unconfigured', inline: true },
        { name: 'Total Keys', value: `\`${status.stats.totalKeys}\``, inline: true },
        { name: 'Available', value: `\`${status.stats.availableKeys}\``, inline: true },
        { name: 'Delivered', value: `\`${status.stats.deliveredKeys}\``, inline: true },
        { name: 'Revoked', value: `\`${status.stats.revokedKeys}\``, inline: true },
        { name: 'Orders Backed Up', value: `\`${status.stats.ordersBackedUp}\``, inline: true }
      );

      if (status.lastSyncAt) {
        embed.addFields({ name: 'Last Sync', value: `<t:${Math.floor(new Date(status.lastSyncAt).getTime() / 1000)}:R>`, inline: false });
      }

      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'sync') {
      if (!(await assertOwner(interaction))) return;
      await interaction.deferReply({ ephemeral: true });

      try {
        const result = await supabaseVault.syncStoreFromKomerza({
          guildId: interaction.guildId || 'default',
          storeId: guildStore.storeId,
          apiKey: guildStore.apiKey,
          storeName: guildStore.storeName,
          storeUrl: guildStore.storeUrl
        });

        return interaction.editReply({
          embeds: [
            createSuccessEmbed(
              'Vault Sync Complete',
              `Backed up **${result.ordersSynced}** order(s) and stored **${result.keysAdded}** new license key(s) into Supabase for **${guildStore.storeName}**.`
            )
          ]
        });
      } catch (err) {
        return interaction.editReply({
          embeds: [createErrorEmbed('Vault Sync Failed', err.message)]
        });
      }
    }

    if (sub === 'add') {
      if (!(await assertOwner(interaction))) return;
      await interaction.deferReply({ ephemeral: true });

      const productName = interaction.options.getString('product').trim();
      const keyValue = interaction.options.getString('key').trim();
      const variantName = (interaction.options.getString('variant') || '').trim();
      const notes = (interaction.options.getString('notes') || '').trim();

      try {
        const res = await supabaseVault.addKeys([
          {
            guildId: interaction.guildId || 'default',
            storeId: guildStore.storeId,
            productName,
            variantName,
            keyValue,
            status: 'available',
            source: 'manual',
            notes
          }
        ]);

        return interaction.editReply({
          embeds: [
            createSuccessEmbed(
              res.inserted > 0 ? 'License Key Stored' : 'Duplicate Key Skipped',
              res.inserted > 0
                ? `Successfully backed up key for **${productName}** into Supabase Vault.`
                : 'That license key is already stored in your Supabase Vault.'
            )
          ]
        });
      } catch (err) {
        return interaction.editReply({
          embeds: [createErrorEmbed('Vault Error', err.message)]
        });
      }
    }
  }
};
