const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder
} = require('discord.js');
const { createBaseEmbed, createProductEmbed, extractProductInfo, createErrorEmbed } = require('../../utils/embeds');
const komerzaClient = require('../../api/komerzaClient');
const config = require('../../../config');

function extractProductList(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.items)) return data.items;
  if (Array.isArray(data.products)) return data.products;
  if (Array.isArray(data.data)) return data.data;
  if (Array.isArray(data.results)) return data.results;
  return [];
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('products')
    .setDescription('Browse products, variants, and live prices on elirakeys.xyz')
    .addStringOption(option =>
      option
        .setName('search')
        .setDescription('Search for a specific product name or keyword')
        .setRequired(false)
    ),

  async execute(interaction) {
    await interaction.deferReply();

    const storageService = require('../../services/storageService');
    const guildStore = storageService.getGuildStore(interaction.guildId);
    const searchQuery = interaction.options.getString('search');
    const storeUrl = guildStore.storeUrl || 'https://elirakeys.xyz';

    if (!guildStore.apiKey && !guildStore.storeId) {
      const embed = createBaseEmbed(`🌿 ${guildStore.storeName} Products Catalog`, `Browse products directly on our storefront: [${guildStore.storeName}](${storeUrl})`)
        .setThumbnail(config.BOT_LOGO_URL)
        .addFields({
          name: 'Store Notice',
          value: `Browse and purchase all active digital licenses directly on **[${guildStore.storeName}](${storeUrl})**.`
        });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel(`View ${guildStore.storeName}`)
          .setStyle(ButtonStyle.Link)
          .setURL(storeUrl)
          .setEmoji('🌿')
      );

      return interaction.editReply({ embeds: [embed], components: [row] });
    }

    let rawProducts = [];
    if (searchQuery) {
      const res = await komerzaClient.searchProducts(searchQuery, guildStore.storeId, guildStore.apiKey);
      if (res.success && res.data) {
        rawProducts = extractProductList(res.data);
      }
    } else {
      const res = await komerzaClient.getProducts(guildStore.storeId, guildStore.apiKey);
      if (res.success && res.data) {
        rawProducts = extractProductList(res.data);
      } else {
        return interaction.editReply({
          embeds: [createErrorEmbed('Failed to Fetch Products', res.error || 'Could not connect to store products endpoint.')]
        });
      }
    }

    const products = rawProducts.filter(p => p.visibility !== 1);

    if (products.length === 0) {
      const embed = createBaseEmbed(
        '🛍️ Products Catalog',
        searchQuery ? `No products found matching "**${searchQuery}**" on Elirakeys.xyz.` : 'No products currently active in this store.'
      );
      return interaction.editReply({ embeds: [embed] });
    }

    // If only 1 product matched (or exact search), show full product embed
    if (products.length === 1) {
      const embed = createProductEmbed(products[0], storeUrl);
      const info = extractProductInfo(products[0]);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel(`Purchase ${info.name}`)
          .setStyle(ButtonStyle.Link)
          .setURL(info.productUrl)
          .setEmoji('💳')
      );
      return interaction.editReply({ embeds: [embed], components: [row] });
    }

    // Multiple products: list catalog cleanly with interactive select menu
    const embed = createBaseEmbed(
      '🌿 Available Products on Elirakeys.xyz',
      searchQuery
        ? `Products matching **"${searchQuery}"** on **[Elirakeys.xyz](${storeUrl})**:`
        : `Here are the latest active products available on **[Elirakeys.xyz](${storeUrl})**:\nSelect a product from the menu below to view detailed specs & variants.`
    ).setThumbnail(config.BOT_LOGO_URL);

    const productFields = products.slice(0, 10).map((prod, idx) => {
      const info = extractProductInfo(prod);
      return `${idx + 1}. [**${info.name}**](${info.productUrl})\n   • Price: \`${info.priceStr}\` • ${info.stockBadge} • ${info.deliveryStr}`;
    });

    embed.setDescription(productFields.join('\n\n'));

    // Create a select menu for inspecting any product in detail
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId('product_select_detail')
      .setPlaceholder('🔍 Select a product to view details & variants...')
      .addOptions(
        products.slice(0, 10).map(prod => {
          const info = extractProductInfo(prod);
          return new StringSelectMenuOptionBuilder()
            .setLabel(info.name.slice(0, 100))
            .setDescription(`Price: ${info.priceStr} | ${info.stockStr}`.slice(0, 100))
            .setValue(info.id)
            .setEmoji('📦');
        })
      );

    const selectRow = new ActionRowBuilder().addComponents(selectMenu);

    const buttonRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Open elirakeys.xyz Storefront')
        .setStyle(ButtonStyle.Link)
        .setURL(storeUrl)
        .setEmoji('🛍️')
    );

    await interaction.editReply({ embeds: [embed], components: [selectRow, buttonRow] });
  }
};
