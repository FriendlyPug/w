const { EmbedBuilder } = require('discord.js');
const config = require('../../config');

/**
 * Creates a standard branded embed with default footer and timestamp
 */
/**
 * Creates a standard branded embed with default footer, elirakeys.xyz header, and timestamp
 */
function createBaseEmbed(title, description, color = config.EMBED_COLORS.PRIMARY) {
  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({
      name: 'Elirakeys.xyz • Since 2024',
      url: config.KOMERZA_STORE_URL || 'https://elirakeys.xyz',
      iconURL: config.BOT_LOGO_URL
    })
    .setTimestamp()
    .setFooter({
      text: 'Elirakeys.xyz • Since 2024 • Developed by raeno',
      iconURL: config.BOT_LOGO_URL
    });

  if (title) embed.setTitle(title);
  if (description) embed.setDescription(description);

  return embed;
}

/**
 * Creates a success embed (Green)
 */
function createSuccessEmbed(title, description) {
  return createBaseEmbed(title ? `✅ ${title}` : '✅ Success', description, config.EMBED_COLORS.SUCCESS);
}

/**
 * Creates an error embed (Red)
 */
function createErrorEmbed(title, description) {
  return createBaseEmbed(title ? `❌ ${title}` : '❌ Error', description, config.EMBED_COLORS.DANGER);
}

/**
 * Creates a warning embed (Amber)
 */
function createWarningEmbed(title, description) {
  return createBaseEmbed(title ? `⚠️ ${title}` : '⚠️ Warning', description, config.EMBED_COLORS.WARNING);
}

/**
 * Format currency amount
 */
function formatMoney(amount, currency = 'USD') {
  if (amount === undefined || amount === null) return 'N/A';
  const val = typeof amount === 'number' ? amount : parseFloat(amount);
  if (isNaN(val)) return String(amount);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase()
  }).format(val);
}

/**
 * Creates a formatted embed for order details
 * @param {object} orderData Komerza order object
 * @param {boolean|object} viewOptions If boolean: isAdmin. If object: { isStaff: boolean, showKeys: boolean }
 * @returns {EmbedBuilder}
 */
function createOrderEmbed(orderData, viewOptions = false) {
  if (!orderData) {
    return createErrorEmbed('Invalid Order', 'No order details available.');
  }

  const isStaff = typeof viewOptions === 'object' ? Boolean(viewOptions.isStaff) : Boolean(viewOptions);
  const showKeys = typeof viewOptions === 'object' ? Boolean(viewOptions.showKeys) : Boolean(viewOptions);

  // Handle nested response format: res.data can be { order: { ... }, logs: [], storeName: "..." } or flat order
  const order = orderData.order || orderData;
  const storeName = orderData.storeName || order.storeName;

  const statusEmojis = {
    Completed: '🟢',
    Delivered: '🟢',
    Pending: '🟡',
    Processing: '🔄',
    Cancelled: '⚪',
    Refunded: '🔴',
    Disputed: '⚠️'
  };

  const orderId = order.id || order.orderId || order._id || 'N/A';
  const status = order.status || order.orderStatus || 'Unknown';
  const statusEmoji = statusEmojis[status] || '🔵';

  const currency = order.currencyCode || order.currency || order.chargeCurrencyCode || 'USD';
  const rawTotal = order.amountPaid !== undefined
    ? order.amountPaid
    : (order.amount !== undefined ? order.amount : (order.totalAmount || order.total || 0));
  const total = formatMoney(rawTotal, currency);

  const rawDate = order.dateCreated || order.createdAt || order.date;
  let dateStr = 'Unknown';
  if (rawDate) {
    try {
      const d = new Date(rawDate);
      dateStr = !isNaN(d.getTime()) ? d.toUTCString() : String(rawDate);
    } catch {
      dateStr = String(rawDate);
    }
  }

  const embed = createBaseEmbed(
    `${statusEmoji} Order: ${orderId}`,
    `**Status:** \`${status}\`\n**Date:** ${dateStr}\n**Total:** \`${total}\`${storeName ? `\n**Store:** ${storeName}` : ''}`
  ).setThumbnail(config.BOT_LOGO_URL);

  // Purchased items
  const items = Array.isArray(order.items) ? order.items : [];
  if (items.length > 0) {
    const itemList = items
      .map((item, idx) => {
        const name = item.productName || item.name || `Item #${idx + 1}`;
        const variant = item.variantName || item.variant ? ` (${item.variantName || item.variant})` : '';
        const qty = item.quantity || 1;
        const itemPrice = item.lineTotal !== undefined ? item.lineTotal : (item.amount !== undefined ? item.amount : item.price);
        const price = formatMoney(itemPrice, currency);
        return `• **${name}**${variant} (x${qty}) — \`${price}\``;
      })
      .slice(0, 10)
      .join('\n');

    embed.addFields({ name: '📦 Purchased Items', value: itemList || 'No items listed', inline: false });
  }

  const rawEmail = order.customer?.emailAddress || order.customer?.email || order.customerEmail || order.email || '';

  // Staff view includes sensitive details like full customer email, payment method, discord link
  if (isStaff) {
    const customerInfo = rawEmail || 'N/A';
    const paymentMethod = order.gateway || order.paymentMethod || 'N/A';
    const discordId = order.discordUserId || order.discordId || 'Not linked';

    embed.addFields(
      { name: '👤 Customer Email', value: `\`${customerInfo}\``, inline: true },
      { name: '💳 Gateway / Method', value: `\`${paymentMethod.toUpperCase()}\``, inline: true },
      { name: '💬 Discord ID', value: discordId !== 'Not linked' ? `<@${discordId}> (\`${discordId}\`)` : '`Not linked`', inline: true }
    );

    // Delivered items / license keys
    const deliveredItems = Array.isArray(order.deliveredItems) ? order.deliveredItems : [];
    if (deliveredItems.length > 0) {
      if (showKeys) {
        // Full unmasked keys for Admin & Owner
        const deliveredList = deliveredItems
          .map((d) => {
            const type = d.type ? `[${d.type}]` : '';
            const content = d.content || d.textContent || d.code || d.licenseKey || 'Delivered item';
            return `• ${type} \`${content}\``;
          })
          .slice(0, 5)
          .join('\n');

        embed.addFields({ name: '🔑 Delivered Item(s)', value: deliveredList || 'Delivered', inline: false });
      } else {
        // Protected summary for Support role (verifies delivery without leaking customer keys)
        const summary = deliveredItems
          .map((d, idx) => {
            const type = d.type ? `[${d.type}]` : '';
            return `• Item #${idx + 1} ${type}: \`••••-••••-••••\` *(Protected from Support role)*`;
          })
          .slice(0, 5)
          .join('\n');

        embed.addFields({ name: '🔑 Delivered Item(s)', value: summary, inline: false });
      }
    }
  } else {
    // Redacted customer view (first 3 chars of email)
    if (rawEmail) {
      const parts = rawEmail.split('@');
      const prefix = parts[0] || '';
      const masked = prefix.length > 3 ? `${prefix.slice(0, 3)}***@${parts[1] || '***'}` : `***@${parts[1] || '***'}`;
      embed.addFields({ name: '👤 Buyer Account', value: `\`${masked}\``, inline: true });
    }

    if (order.gateway) {
      embed.addFields({ name: '💳 Payment Method', value: `\`${order.gateway.toUpperCase()}\``, inline: true });
    }
  }

  return embed;
}

/**
 * Robust extractor for Komerza product data across simple and multi-variant formats
 */
function extractProductInfo(prod, fallbackCurrency = 'USD') {
  if (!prod || typeof prod !== 'object') {
    return {
      id: 'N/A',
      name: 'Product',
      slug: '',
      currency: fallbackCurrency,
      priceStr: 'N/A',
      stockStr: 'Available',
      variants: [],
      image: config.BOT_LOGO_URL,
      description: '',
      deliveryStr: 'Instant Delivery',
      productUrl: config.KOMERZA_STORE_URL || 'https://elirakeys.xyz'
    };
  }

  const storeUrl = (config.KOMERZA_STORE_URL || 'https://elirakeys.xyz').replace(/\/$/, '');
  const id = prod.id || prod._id || prod.productId || 'N/A';
  const name = prod.name || prod.title || 'Product';
  const slug = prod.slug || prod.id || prod._id || '';
  const productUrl = `${storeUrl}/product/${slug || id}`;

  const rawVariants = Array.isArray(prod.variants) ? prod.variants : [];
  const currency = prod.currency || rawVariants[0]?.currency || fallbackCurrency || 'USD';

  // Process variants with accurate cost, stock, delivery type, and badge
  const variants = rawVariants.map((v, idx) => {
    // Komerza stores variant cost in `cost` or `price`
    const rawCost = v.cost !== undefined ? v.cost : (v.price !== undefined ? v.price : (v.pricing?.amount !== undefined ? v.pricing.amount : v.startingPrice));
    const cost = typeof rawCost === 'number' ? rawCost : (parseFloat(rawCost) || 0);

    // Stock can be in `stock` or `stockCount`
    const stock = v.stock !== undefined ? v.stock : (v.stockCount !== undefined ? v.stockCount : null);

    let stockBadge = '🟢 In Stock';
    let stockStatus = 'IN_STOCK';
    if (stock !== null) {
      if (stock === 0) {
        stockBadge = '🔴 Out of Stock';
        stockStatus = 'OUT_OF_STOCK';
      } else if (stock <= 2) {
        stockBadge = `🟡 ${stock} left`;
        stockStatus = 'LOW_STOCK';
      } else {
        stockBadge = `🟢 ${stock} in stock`;
        stockStatus = 'IN_STOCK';
      }
    }

    // Delivery types: ["license_keys"], ["license_keys", "instructions"], ["dynamic"]
    const types = Array.isArray(v.deliveryTypes) ? v.deliveryTypes : [];
    let deliveryStr = 'Instant License Key';
    if (types.includes('instructions') && types.includes('license_keys')) {
      deliveryStr = 'Instant Key & Setup Guide';
    } else if (types.includes('dynamic')) {
      deliveryStr = 'Instant Automated Delivery';
    } else if (types.includes('license_keys')) {
      deliveryStr = 'Instant License Key';
    }

    return {
      id: v.id || `variant-${idx}`,
      name: v.name || `Option ${idx + 1}`,
      cost,
      priceFormatted: formatMoney(cost, currency),
      stock,
      stockBadge,
      stockStatus,
      deliveryTypes: types,
      deliveryStr
    };
  });

  // Calculate price range
  let priceStr = 'N/A';
  const variantPrices = variants
    .map(v => v.cost)
    .filter(p => typeof p === 'number' && !isNaN(p) && p > 0);

  let minPrice = 0;
  let maxPrice = 0;
  if (variantPrices.length > 1) {
    minPrice = Math.min(...variantPrices);
    maxPrice = Math.max(...variantPrices);
    priceStr = minPrice === maxPrice ? formatMoney(minPrice, currency) : `${formatMoney(minPrice, currency)} - ${formatMoney(maxPrice, currency)}`;
  } else if (variantPrices.length === 1) {
    minPrice = variantPrices[0];
    maxPrice = variantPrices[0];
    priceStr = formatMoney(variantPrices[0], currency);
  } else if (prod.price !== undefined || prod.startingPrice !== undefined || prod.minPrice !== undefined) {
    const basePrice = prod.price !== undefined ? prod.price : (prod.startingPrice !== undefined ? prod.startingPrice : prod.minPrice);
    const parsed = typeof basePrice === 'number' ? basePrice : parseFloat(basePrice);
    minPrice = parsed || 0;
    maxPrice = parsed || 0;
    priceStr = formatMoney(parsed, currency);
  }

  // Calculate total stock
  let totalStock = null;
  let stockStr = 'In Stock';
  let overallStockBadge = '🟢 In Stock';
  if (prod.stockCount !== undefined && prod.stockCount !== null) {
    totalStock = prod.stockCount;
  } else if (variants.length > 0 && variants.some(v => v.stock !== null)) {
    totalStock = variants.reduce((sum, v) => sum + (v.stock || 0), 0);
  }

  if (totalStock !== null) {
    if (totalStock === 0) {
      stockStr = 'Out of Stock';
      overallStockBadge = '🔴 Out of Stock';
    } else if (totalStock <= 2) {
      stockStr = `${totalStock} in stock (Low)`;
      overallStockBadge = `🟡 ${totalStock} left`;
    } else {
      stockStr = `${totalStock} in stock`;
      overallStockBadge = `🟢 ${totalStock} in stock`;
    }
  } else if (prod.inStock === false || prod.outOfStock === true) {
    stockStr = 'Out of Stock';
    overallStockBadge = '🔴 Out of Stock';
  }

  // Extract primary image URL: support Komerza imageNames CDN, imageUrl, or thumbnailUrl
  let image = null;
  if (Array.isArray(prod.imageNames) && prod.imageNames.length > 0 && prod.imageNames[0]) {
    const imgName = prod.imageNames[0];
    image = imgName.startsWith('http') ? imgName : `https://ugc.komerza.com/${imgName}`;
  } else if (prod.imageUrl || prod.thumbnailUrl) {
    image = prod.imageUrl || prod.thumbnailUrl;
  } else if (Array.isArray(prod.images) && prod.images.length > 0) {
    const first = prod.images[0];
    image = typeof first === 'string' ? first : (first?.url || first?.src);
  }
  if (!image) {
    image = config.BOT_LOGO_URL;
  }

  // Determine overall delivery string
  let overallDelivery = '⚡ Instant Key Delivery';
  if (variants.some(v => v.deliveryTypes.includes('instructions'))) {
    overallDelivery = '⚡ Instant Key & Setup Guide';
  } else if (variants.some(v => v.deliveryTypes.includes('dynamic'))) {
    overallDelivery = '⚡ Instant Automated Delivery';
  }

  const rawDesc = prod.description || prod.shortDescription || '';
  const cleanDesc = typeof rawDesc === 'string' ? rawDesc.replace(/<[^>]*>?/gm, '').replace(/\r/g, '').trim() : '';

  return {
    id,
    name,
    slug,
    currency,
    priceStr,
    minPrice,
    maxPrice,
    stockStr,
    totalStock,
    stockBadge: overallStockBadge,
    variants,
    image,
    description: cleanDesc,
    deliveryStr: overallDelivery,
    productUrl
  };
}

/**
 * Creates a formatted embed for product details (clean & modern, showcasing image and variants)
 */
function createProductEmbed(product, storeUrl = config.KOMERZA_STORE_URL) {
  const info = extractProductInfo(product);
  const targetStoreUrl = (storeUrl || config.KOMERZA_STORE_URL || 'https://elirakeys.xyz').replace(/\/$/, '');
  const productUrl = `${targetStoreUrl}/product/${info.slug || info.id}`;

  const embed = createBaseEmbed(`🛍️ ${info.name}`)
    .setURL(productUrl)
    .setThumbnail(info.image);

  if (info.description) {
    // Keep description clean and not overloaded
    const shortDesc = info.description.length > 240
      ? `${info.description.slice(0, 240)}...`
      : info.description;
    embed.setDescription(`**Overview:**\n${shortDesc}`);
  }

  embed.addFields(
    { name: '💰 Price', value: `\`${info.priceStr}\``, inline: true },
    { name: '📦 Stock', value: `\`${info.stockStr}\``, inline: true },
    { name: '⚡ Delivery', value: `\`${info.deliveryStr.replace('⚡ ', '')}\``, inline: true }
  );

  if (info.variants.length > 0) {
    const variantsList = info.variants
      .map(v => `• **${v.name}** — \`${v.priceFormatted}\` (${v.stockBadge})`)
      .slice(0, 8)
      .join('\n');
    embed.addFields({ name: '📑 Options & Pricing', value: variantsList, inline: false });
  }

  embed.addFields(
    { name: '🌐 Storefront URL', value: `[Elirakeys.xyz](${productUrl})`, inline: true },
    { name: '💳 Supported Payments', value: 'Cards, Apple Pay, Crypto, PayPal', inline: true }
  );

  embed.setFooter({
    text: 'Elirakeys.xyz • Since 2024 • Instant Automated Delivery',
    iconURL: config.BOT_LOGO_URL
  });

  return embed;
}

/**
 * Creates a compact, clean product card embed specifically for the Live Stock Monitor
 */
function createStockProductEmbed(product, storeUrl = config.KOMERZA_STORE_URL) {
  const info = extractProductInfo(product);
  const targetStoreUrl = (storeUrl || config.KOMERZA_STORE_URL || 'https://elirakeys.xyz').replace(/\/$/, '');
  const productUrl = `${targetStoreUrl}/product/${info.slug || info.id}`;

  const embed = new EmbedBuilder()
    .setColor(config.EMBED_COLORS.PRIMARY)
    .setTitle(`📦 ${info.name}`)
    .setURL(productUrl)
    .setThumbnail(info.image);

  let variantLines = '';
  if (info.variants.length > 0) {
    variantLines = info.variants
      .map(v => `• **${v.name}** — **${v.priceFormatted}** ${v.stockBadge}`)
      .slice(0, 6)
      .join('\n');
  } else {
    variantLines = `• **Price:** ${info.priceStr} | ${info.stockBadge}`;
  }

  const descContent = `${variantLines}\n\n${info.deliveryStr} • [Purchase on Elirakeys.xyz](${productUrl})`;
  embed.setDescription(descContent);

  return embed;
}

/**
 * Creates the master header embed for the live stock monitor feed
 */
function createStockHeaderEmbed(productsCount = 0, lastUpdated = null) {
  const storeUrl = config.KOMERZA_STORE_URL || 'https://elirakeys.xyz';
  const timeStr = lastUpdated
    ? new Date(lastUpdated).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
    : new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });

  return new EmbedBuilder()
    .setColor(config.EMBED_COLORS.PRIMARY)
    .setAuthor({
      name: 'Elirakeys.xyz • Since 2024 • Live Inventory',
      url: storeUrl,
      iconURL: config.BOT_LOGO_URL
    })
    .setTitle('🌿 Elirakeys.xyz — Real-Time Stock Feed')
    .setURL(storeUrl)
    .setDescription(
      `Welcome to the official **[Elirakeys.xyz](${storeUrl})** live inventory feed!\nAll digital license keys are delivered **instantly** after payment.\n\n🔄 **Live Monitor:** Inventory levels update automatically in real-time.`
    )
    .addFields(
      { name: '⚡ Delivery', value: 'Instant Automated', inline: true },
      { name: '🛍️ Active Products', value: `\`${productsCount} items\``, inline: true },
      { name: '🛡️ Status', value: '🟢 Store Online', inline: true }
    )
    .setFooter({
      text: `Elirakeys.xyz • Since 2024 • Monitored Live • Last synced: ${timeStr} • Developed by raeno`,
      iconURL: config.BOT_LOGO_URL
    })
    .setTimestamp();
}

/**
 * Creates an embed for incoming Webhook events
 */
function createWebhookEmbed(event, data) {
  const eventTitles = {
    'order.completed': '🎉 New Order Completed!',
    'order.created': '🛒 New Order Created',
    'order.pending': '⏳ Payment Pending',
    'order.refunded': '↩️ Order Refunded',
    'order.cancelled': '❌ Order Cancelled'
  };

  const isRefund = event === 'order.refunded' || event === 'order.cancelled';
  const color = isRefund ? config.EMBED_COLORS.DANGER : config.EMBED_COLORS.SUCCESS;
  const title = eventTitles[event] || `📬 elirakeys.xyz Event: ${event}`;

  const order = data?.order || data;
  const orderId = order?.id || order?.orderId || 'N/A';
  const currency = order?.currencyCode || order?.currency || 'USD';
  const rawTotal = order?.amountPaid !== undefined
    ? order?.amountPaid
    : (order?.amount !== undefined ? order?.amount : (order?.totalAmount || order?.total));
  const total = formatMoney(rawTotal, currency);
  const email = order?.customer?.emailAddress || order?.customer?.email || order?.customerEmail || order?.email || 'N/A';
  const status = order?.status || (event === 'order.completed' ? 'Delivered' : event.replace('order.', ''));

  const embed = createBaseEmbed(title, undefined, color)
    .setThumbnail(config.BOT_LOGO_URL)
    .addFields(
      { name: 'Order ID', value: `\`${orderId}\``, inline: true },
      { name: 'Total Amount', value: `\`${total}\``, inline: true },
      { name: 'Status', value: `\`${status}\``, inline: true },
      { name: 'Customer Email', value: `\`${email}\``, inline: false }
    );

  const discordUserId = order?.discordUserId || data?.discordUserId;
  if (discordUserId) {
    embed.addFields({ name: 'Discord Customer', value: `<@${discordUserId}> (\`${discordUserId}\`)`, inline: false });
  }

  return embed;
}

module.exports = {
  createBaseEmbed,
  createSuccessEmbed,
  createErrorEmbed,
  createWarningEmbed,
  createOrderEmbed,
  createProductEmbed,
  createStockProductEmbed,
  createStockHeaderEmbed,
  createWebhookEmbed,
  extractProductInfo,
  formatMoney
};
