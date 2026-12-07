const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const storageService = require('../../services/storageService');
const komerzaClient = require('../../api/komerzaClient');
const { createBaseEmbed, createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('store_setup')
    .setDescription('Connect and configure your own Komerza store for this Discord server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addStringOption(option =>
      option
        .setName('store_id')
        .setDescription('Your Komerza Store ID (UUID from Komerza dashboard)')
        .setRequired(false)
    )
    .addStringOption(option =>
      option
        .setName('api_key')
        .setDescription('Your Komerza API Key (kept secure, used for orders & inventory)')
        .setRequired(false)
    )
    .addStringOption(option =>
      option
        .setName('store_url')
        .setDescription('Your public storefront URL (e.g. https://mystore.komerza.com)')
        .setRequired(false)
    )
    .addStringOption(option =>
      option
        .setName('store_name')
        .setDescription('Display name of your store')
        .setRequired(false)
    )
    .addRoleOption(option =>
      option
        .setName('customer_role')
        .setDescription('Role to automatically give to verified buyers upon order completion')
        .setRequired(false)
    )
    .addRoleOption(option =>
      option
        .setName('support_role')
        .setDescription('Role granted staff / support privileges for store commands')
        .setRequired(false)
    )
    .addBooleanOption(option =>
      option
        .setName('reset')
        .setDescription('Reset this server to the default flagship elirakeys.xyz store')
        .setRequired(false)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const guildId = interaction.guildId;
    if (!guildId) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Server Required', 'This command can only be used inside a Discord server.')]
      });
    }

    const reset = interaction.options.getBoolean('reset');
    const storeId = interaction.options.getString('store_id');
    const apiKey = interaction.options.getString('api_key');
    const storeUrl = interaction.options.getString('store_url');
    const storeName = interaction.options.getString('store_name');
    const customerRole = interaction.options.getRole('customer_role');
    const supportRole = interaction.options.getRole('support_role');

    // 1. Handle Reset to Default Store
    if (reset) {
      storageService.deleteGuildStore(guildId);
      const defaultStore = storageService.getGuildStore(guildId);
      const embed = createSuccessEmbed(
        'Store Configuration Reset',
        `This server has been reset to the default **${defaultStore.storeName}** store!\n\n` +
        `• **Store ID:** \`${defaultStore.storeId}\`\n` +
        `• **Storefront URL:** [${defaultStore.storeUrl}](${defaultStore.storeUrl})\n` +
        `• **Role Delivery:** Managed by default role rules.`
      );
      return interaction.editReply({ embeds: [embed] });
    }

    // 2. If no parameters passed, display current configuration
    if (!storeId && !apiKey && !storeUrl && !storeName && !customerRole && !supportRole) {
      const current = storageService.getGuildStore(guildId);
      const embed = createBaseEmbed(`🛒 Store Configuration — ${interaction.guild.name}`)
        .addFields(
          { name: '🏷️ Store Name', value: current.storeName || 'Komerza Store', inline: true },
          { name: '🆔 Store ID', value: `\`${current.storeId}\``, inline: true },
          { name: '🌐 Store URL', value: `[${current.storeUrl}](${current.storeUrl})`, inline: true },
          { name: '🎖️ Customer Role', value: current.customerRoleId ? `<@&${current.customerRoleId}>` : 'Not configured', inline: true },
          { name: '🛡️ Support Role', value: current.supportRoleId ? `<@&${current.supportRoleId}>` : 'Not configured', inline: true },
          { name: '⚙️ Mode', value: current.isCustom ? '🟢 Custom Store' : '💎 elirakeys.xyz (Flagship Default)', inline: true }
        )
        .setFooter({ text: 'Use /store_setup store_id:<your_id> to link your own Komerza store' });

      return interaction.editReply({ embeds: [embed] });
    }

    // 3. Connect / Update Custom Store
    const currentStore = storageService.getGuildStore(guildId);
    const targetStoreId = storeId || currentStore.storeId;
    const targetApiKey = apiKey || (currentStore.isCustom ? currentStore.apiKey : '');

    // Test API connectivity if apiKey was provided or storeId changed
    let verifiedName = storeName;
    try {
      const testRes = await komerzaClient.getStore(targetStoreId, targetApiKey || undefined);
      if (testRes.success && testRes.data?.name) {
        verifiedName = verifiedName || testRes.data.name;
      }
    } catch (e) {
      // Continue even if getStore fails due to restricted scopes
    }

    const payload = {
      storeId: targetStoreId,
      apiKey: targetApiKey,
      storeUrl: storeUrl || currentStore.storeUrl,
      storeName: verifiedName || currentStore.storeName || 'Custom Komerza Store',
      customerRoleId: customerRole ? customerRole.id : currentStore.customerRoleId,
      supportRoleId: supportRole ? supportRole.id : currentStore.supportRoleId,
      webhookSecret: currentStore.webhookSecret || ''
    };

    const success = storageService.setGuildStore(guildId, payload);
    if (!success) {
      return interaction.editReply({
        embeds: [createErrorEmbed('Setup Failed', 'Failed to save store configuration to database.')]
      });
    }

    const updated = storageService.getGuildStore(guildId);
    const embed = createSuccessEmbed(
      'Komerza Store Connected!',
      `Successfully linked **${updated.storeName}** to **${interaction.guild.name}**!\n\n` +
      `Commands like \`/products\`, \`/store\`, \`/stock\`, and \`/claim_role\` will now operate with your store.\n\n` +
      `• **Store ID:** \`${updated.storeId}\`\n` +
      `• **Storefront URL:** [${updated.storeUrl}](${updated.storeUrl})\n` +
      `• **Customer Role:** ${updated.customerRoleId ? `<@&${updated.customerRoleId}>` : 'None (use /store_setup customer_role:@role)'}\n` +
      `• **Support Role:** ${updated.supportRoleId ? `<@&${updated.supportRoleId}>` : 'Default Staff'}`
    ).setFooter({ text: 'Powered by elirakeys.xyz & Komerza' });

    return interaction.editReply({ embeds: [embed] });
  }
};
