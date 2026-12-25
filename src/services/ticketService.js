const fs = require('fs');
const path = require('path');
const {
  ChannelType,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder
} = require('discord.js');
const config = require('../../config');
const { createBaseEmbed, createSuccessEmbed, createErrorEmbed } = require('../utils/embeds');
const { isOwner, hasSupportRole } = require('../utils/permissions');

const DATA_DIR = path.join(__dirname, '../../data');
const TICKETS_FILE = path.join(DATA_DIR, 'tickets.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const TICKET_TYPES = {
  order: {
    key: 'order',
    label: 'Order / Delivery Help',
    emoji: '🛒',
    prefix: 'order',
    buttonId: 'ticket_open_order'
  },
  support: {
    key: 'support',
    label: 'Support / Technical',
    emoji: '🛠️',
    prefix: 'support',
    buttonId: 'ticket_open_support'
  },
  general: {
    key: 'general',
    label: 'General Question',
    emoji: '❓',
    prefix: 'ticket',
    buttonId: 'ticket_open_general'
  }
};

function loadState() {
  try {
    if (fs.existsSync(TICKETS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TICKETS_FILE, 'utf8'));
      return {
        counter: parsed.counter || 0,
        tickets: parsed.tickets || {},
        settings: parsed.settings || {},
        panels: parsed.panels || {}
      };
    }
  } catch (err) {
    console.error('[Tickets] Failed to load tickets.json:', err.message);
  }
  return { counter: 0, tickets: {}, settings: {}, panels: {} };
}

let state = loadState();

function saveState() {
  try {
    fs.writeFileSync(TICKETS_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.error('[Tickets] Failed to save tickets.json:', err.message);
  }
}

function getGuildSettings(guildId) {
  const saved = state.settings[guildId] || {};
  return {
    categoryId: saved.categoryId || config.TICKET_CATEGORY_ID || '',
    logChannelId: saved.logChannelId || config.TICKET_LOG_CHANNEL_ID || ''
  };
}

function updateGuildSettings(guildId, updates = {}) {
  const current = getGuildSettings(guildId);
  state.settings[guildId] = {
    categoryId: updates.categoryId !== undefined ? updates.categoryId : current.categoryId,
    logChannelId: updates.logChannelId !== undefined ? updates.logChannelId : current.logChannelId
  };
  saveState();
  return state.settings[guildId];
}

function getTicket(channelId) {
  return state.tickets[channelId] || null;
}

function getSupportRoleIds() {
  return (config.SUPPORT_ROLE_ID || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function isStaff(member, guild, userId) {
  if (isOwner(userId, guild)) return true;
  if (member && hasSupportRole(member)) return true;
  return false;
}

function buildPanelPayload(guild, customTitle, customDescription) {
  const serverName = guild?.name || 'elirakeys.xyz';
  const title = customTitle || '🎫 Support Tickets';
  const description =
    customDescription ||
    `Need help with an order, technical issue, or have a question about **${serverName}**?\n\n` +
      `Click one of the buttons below to open a private ticket with our Support team.\n` +
      `• 🛒 **Order / Delivery Help** — Missing keys, order status, or store help\n` +
      `• 🛠️ **Support / Technical** — Setup help, troubleshooting, or bug reports\n` +
      `• ❓ **General Question** — Anything else about the community or shop`;

  const embed = createBaseEmbed(title, description, config.EMBED_COLORS.PRIMARY)
    .setThumbnail(config.BOT_LOGO_URL)
    .setFooter({
      text: `${serverName} • Private Support System`,
      iconURL: config.BOT_LOGO_URL
    });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(TICKET_TYPES.order.buttonId)
      .setLabel(TICKET_TYPES.order.label)
      .setStyle(ButtonStyle.Success)
      .setEmoji(TICKET_TYPES.order.emoji),
    new ButtonBuilder()
      .setCustomId(TICKET_TYPES.support.buttonId)
      .setLabel(TICKET_TYPES.support.label)
      .setStyle(ButtonStyle.Primary)
      .setEmoji(TICKET_TYPES.support.emoji),
    new ButtonBuilder()
      .setCustomId(TICKET_TYPES.general.buttonId)
      .setLabel(TICKET_TYPES.general.label)
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(TICKET_TYPES.general.emoji)
  );

  return { embeds: [embed], components: [row] };
}

function buildOpenModal(typeKey) {
  const type = TICKET_TYPES[typeKey] || TICKET_TYPES.support;
  const modal = new ModalBuilder()
    .setCustomId(`ticket_modal_${type.key}`)
    .setTitle(`${type.emoji} ${type.label}`);

  const subjectInput = new TextInputBuilder()
    .setCustomId('ticket_reason')
    .setLabel('How can we help you?')
    .setPlaceholder('Briefly describe your issue or question...')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(800);

  modal.addComponents(new ActionRowBuilder().addComponents(subjectInput));

  if (type.key === 'order') {
    const orderIdInput = new TextInputBuilder()
      .setCustomId('ticket_order_id')
      .setLabel('Order ID (Optional)')
      .setPlaceholder('e.g. 476fb1ee-1f3b-4449-bc66-60c51c4ef23e')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(100);
    modal.addComponents(new ActionRowBuilder().addComponents(orderIdInput));
  }

  return modal;
}

function buildTicketControlRow(claimed = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_claim')
      .setLabel(claimed ? 'Claimed' : 'Claim Ticket')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🙋')
      .setDisabled(claimed),
    new ButtonBuilder()
      .setCustomId('ticket_close')
      .setLabel('Close Ticket')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🔒')
  );
}

async function createTicketChannel(interaction, typeKey, reason, orderId = '') {
  const guild = interaction.guild;
  const user = interaction.user;
  const type = TICKET_TYPES[typeKey] || TICKET_TYPES.support;

  // Prevent duplicate open tickets by the same user in this guild
  const existing = Object.values(state.tickets).find(
    t => t.guildId === guild.id && t.userId === user.id && !t.closed
  );
  if (existing) {
    const existingChannel = guild.channels.cache.get(existing.channelId);
    if (existingChannel) {
      return interaction.editReply({
        embeds: [
          createErrorEmbed(
            'Ticket Already Open',
            `You already have an open ticket in <#${existing.channelId}>. Please use that channel or close it before opening a new one.`
          )
        ]
      });
    } else {
      // Stale record whose channel was manually deleted
      delete state.tickets[existing.channelId];
      saveState();
    }
  }

  state.counter += 1;
  const ticketNumber = String(state.counter).padStart(4, '0');
  const safeUsername = user.username
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 14) || 'user';
  const channelName = `${type.prefix}-${ticketNumber}-${safeUsername}`;

  const settings = getGuildSettings(guild.id);
  const supportRoleIds = getSupportRoleIds();

  const permissionOverwrites = [
    {
      id: guild.id,
      deny: [PermissionFlagsBits.ViewChannel]
    },
    {
      id: user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks
      ]
    },
    {
      id: interaction.client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks
      ]
    }
  ];

  for (const roleId of supportRoleIds) {
    if (guild.roles.cache.has(roleId)) {
      permissionOverwrites.push({
        id: roleId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ManageMessages
        ]
      });
    }
  }

  const createOptions = {
    name: channelName,
    type: ChannelType.GuildText,
    topic: `Ticket #${ticketNumber} | User: ${user.tag} (${user.id}) | Type: ${type.label}`,
    permissionOverwrites
  };

  if (settings.categoryId && guild.channels.cache.has(settings.categoryId)) {
    createOptions.parent = settings.categoryId;
  }

  const ticketChannel = await guild.channels.create(createOptions);

  state.tickets[ticketChannel.id] = {
    number: ticketNumber,
    channelId: ticketChannel.id,
    guildId: guild.id,
    userId: user.id,
    username: user.tag,
    type: type.key,
    typeLabel: type.label,
    reason,
    orderId: orderId || '',
    claimedBy: null,
    closed: false,
    createdAt: new Date().toISOString()
  };
  saveState();

  const embed = createBaseEmbed(
    `${type.emoji} Ticket #${ticketNumber} — ${type.label}`,
    `Welcome <@${user.id}>! Our Support team will be with you shortly.\nPlease share any extra details or screenshots while you wait.`,
    config.EMBED_COLORS.PRIMARY
  ).addFields(
    { name: '👤 Opened By', value: `<@${user.id}> (\`${user.id}\`)`, inline: true },
    { name: '📌 Category', value: `\`${type.label}\``, inline: true },
    { name: '📝 Details', value: reason.slice(0, 1000), inline: false }
  );

  if (orderId) {
    embed.addFields({ name: '🧾 Order ID', value: `\`${orderId}\``, inline: false });
  }

  const staffPing = supportRoleIds.length > 0
    ? supportRoleIds.filter(id => guild.roles.cache.has(id)).map(id => `<@&${id}>`).join(' ')
    : '';

  await ticketChannel.send({
    content: `<@${user.id}>${staffPing ? ` ${staffPing}` : ''}`,
    embeds: [embed],
    components: [buildTicketControlRow(false)]
  });

  await interaction.editReply({
    embeds: [
      createSuccessEmbed(
        'Ticket Created',
        `Your ticket has been opened in <#${ticketChannel.id}>!`
      )
    ]
  });
}

async function claimTicket(interaction) {
  const ticket = getTicket(interaction.channelId);
  if (!ticket) {
    return interaction.reply({
      embeds: [createErrorEmbed('Not a Ticket', 'This command/button can only be used inside a ticket channel.')],
      ephemeral: true
    });
  }

  if (!isStaff(interaction.member, interaction.guild, interaction.user.id)) {
    return interaction.reply({
      embeds: [createErrorEmbed('Staff Only', 'Only Support Staff or the Owner can claim tickets.')],
      ephemeral: true
    });
  }

  if (ticket.claimedBy) {
    return interaction.reply({
      embeds: [createErrorEmbed('Already Claimed', `This ticket was already claimed by <@${ticket.claimedBy}>.`)],
      ephemeral: true
    });
  }

  ticket.claimedBy = interaction.user.id;
  ticket.claimedAt = new Date().toISOString();
  saveState();

  // Disable Claim button on the original ticket message if triggered by button
  if (interaction.isButton() && interaction.message) {
    await interaction.message.edit({ components: [buildTicketControlRow(true)] }).catch(() => {});
  }

  return interaction.reply({
    embeds: [
      createSuccessEmbed(
        'Ticket Claimed',
        `This ticket is now being handled by <@${interaction.user.id}>.`
      )
    ]
  });
}

async function closeTicket(channel, closedByUser, reason = 'No reason provided') {
  const ticket = getTicket(channel.id);
  if (!ticket || ticket.closed) return false;

  ticket.closed = true;
  ticket.closedBy = closedByUser.id;
  ticket.closeReason = reason;
  ticket.closedAt = new Date().toISOString();
  saveState();

  // Build simple text transcript
  let transcriptBuffer = null;
  try {
    const messages = await channel.messages.fetch({ limit: 100 });
    const ordered = Array.from(messages.values()).sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const lines = [
      `Ticket #${ticket.number} (${ticket.typeLabel})`,
      `Opened by: ${ticket.username} (${ticket.userId})`,
      `Closed by: ${closedByUser.tag} (${closedByUser.id})`,
      `Reason: ${reason}`,
      `Order ID: ${ticket.orderId || 'N/A'}`,
      `----------------------------------------`,
      ...ordered.map(m => {
        const ts = new Date(m.createdTimestamp).toISOString();
        const content = m.content || (m.embeds.length ? `[Embed: ${m.embeds[0].title || 'embed'}]` : '[Attachment]');
        return `[${ts}] ${m.author.tag}: ${content}`;
      })
    ];
    transcriptBuffer = Buffer.from(lines.join('\n'), 'utf8');
  } catch (err) {
    console.warn('[Tickets] Could not build transcript:', err.message);
  }

  // Send log embed + transcript if log channel is configured
  const settings = getGuildSettings(channel.guild.id);
  if (settings.logChannelId) {
    const logChannel =
      channel.guild.channels.cache.get(settings.logChannelId) ||
      (await channel.client.channels.fetch(settings.logChannelId).catch(() => null));

    if (logChannel && logChannel.isTextBased()) {
      const logEmbed = createBaseEmbed(
        `🔒 Ticket #${ticket.number} Closed`,
        `**Category:** \`${ticket.typeLabel}\`\n` +
          `**Opened By:** <@${ticket.userId}> (\`${ticket.userId}\`)\n` +
          `**Closed By:** <@${closedByUser.id}> (\`${closedByUser.id}\`)\n` +
          `**Claimed By:** ${ticket.claimedBy ? `<@${ticket.claimedBy}>` : '`Unclaimed`'}\n` +
          `**Reason:** ${reason}`,
        config.EMBED_COLORS.WARNING
      );
      if (ticket.orderId) {
        logEmbed.addFields({ name: 'Order ID', value: `\`${ticket.orderId}\``, inline: true });
      }
      const payload = { embeds: [logEmbed] };
      if (transcriptBuffer) {
        payload.files = [new AttachmentBuilder(transcriptBuffer, { name: `ticket-${ticket.number}.txt` })];
      }
      await logChannel.send(payload).catch(() => {});
    }
  }

  // Notify ticket creator via DM
  try {
    const ownerUser = await channel.client.users.fetch(ticket.userId);
    const dmEmbed = createBaseEmbed(
      `🔒 Your Ticket #${ticket.number} Was Closed`,
      `Your **${ticket.typeLabel}** ticket in **${channel.guild.name}** has been closed by <@${closedByUser.id}>.\n**Reason:** ${reason}`,
      config.EMBED_COLORS.INFO
    );
    await ownerUser.send({ embeds: [dmEmbed] });
  } catch {
    // DMs closed
  }

  await channel.send({
    embeds: [
      createBaseEmbed(
        '🔒 Closing Ticket',
        `Ticket closed by <@${closedByUser.id}>.\nThis channel will be deleted in **5 seconds**...`,
        config.EMBED_COLORS.DANGER
      )
    ]
  }).catch(() => {});

  setTimeout(() => {
    delete state.tickets[channel.id];
    saveState();
    channel.delete(`Ticket #${ticket.number} closed by ${closedByUser.tag}`).catch(() => {});
  }, 5000);

  return true;
}

/**
 * Ensure the ticket panel embed is posted in the configured channel (default 1243966146558820412).
 * Avoids sending duplicate panels if the previously sent message still exists.
 */
async function ensurePanelPosted(client, channelId = config.TICKET_PANEL_CHANNEL_ID || '1243966146558820412') {
  if (!client || !channelId) return null;

  try {
    const channel =
      client.channels.cache.get(channelId) ||
      (await client.channels.fetch(channelId).catch(() => null));

    if (!channel || !channel.isTextBased()) {
      console.warn(`[Tickets] Panel channel ${channelId} not found or not text-based.`);
      return null;
    }

    if (!state.panels) state.panels = {};
    const existingMessageId = state.panels[channelId];
    if (existingMessageId) {
      const existingMsg = await channel.messages.fetch(existingMessageId).catch(() => null);
      if (existingMsg) {
        console.log(`[Tickets] Ticket panel already active in #${channel.name} (${channelId})`);
        return existingMsg;
      }
    }

    const payload = buildPanelPayload(channel.guild);
    const sent = await channel.send(payload);
    state.panels[channelId] = sent.id;
    saveState();
    console.log(`[Tickets] Sent ticket panel embed to #${channel.name} (${channelId})`);
    return sent;
  } catch (err) {
    console.error(`[Tickets] Failed to ensure panel in channel ${channelId}:`, err.message);
    return null;
  }
}

module.exports = {
  TICKET_TYPES,
  getGuildSettings,
  updateGuildSettings,
  getTicket,
  isStaff,
  buildPanelPayload,
  buildOpenModal,
  createTicketChannel,
  claimTicket,
  closeTicket,
  ensurePanelPosted
};
