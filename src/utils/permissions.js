const config = require('../../config');
const { createErrorEmbed } = require('./embeds');

/**
 * Check if a Discord user or interaction was triggered by the Bot Owner or Server Owner.
 * @param {string|object} userOrInteraction Discord CommandInteraction, User ID, or User/Member object
 * @param {object} [guild] Optional Discord Guild object
 * @returns {boolean}
 */
function isOwner(userOrInteraction, guild) {
  if (!userOrInteraction) return false;

  // If CommandInteraction or ButtonInteraction
  if (userOrInteraction.user) {
    const userId = userOrInteraction.user.id;
    if (userId === config.OWNER_ID) return true;
    if (userOrInteraction.guild && userOrInteraction.guild.ownerId === userId) return true;
    return false;
  }

  // If GuildMember or User object or raw ID string
  const userId = typeof userOrInteraction === 'string' ? userOrInteraction : userOrInteraction.id;
  if (!userId) return false;
  if (userId === config.OWNER_ID) return true;
  if (guild && guild.ownerId === userId) return true;
  return false;
}

/**
 * Check if a guild member has a specific role ID.
 * Supports Discord.js GuildMember, Collection/RoleManager cache, and raw API member role arrays.
 * @param {object} member Discord GuildMember or API member
 * @param {string} roleId Discord Role snowflake ID
 * @returns {boolean}
 */
function hasRole(member, roleId) {
  if (!member || !roleId) return false;
  if (Array.isArray(member.roles)) {
    return member.roles.includes(roleId);
  }
  if (member.roles?.cache) {
    return member.roles.cache.has(roleId);
  }
  if (typeof member.roles?.has === 'function') {
    return member.roles.has(roleId);
  }
  return false;
}

/**
 * Check if a Discord guild member has any configured support role.
 * Supports single ID, comma-separated IDs, and fallback role IDs.
 * @param {object} member Discord GuildMember object
 * @returns {boolean}
 */
function hasSupportRole(member) {
  if (!member) return false;
  const configuredIds = [
    ...(config.SUPPORT_ROLE_ID ? String(config.SUPPORT_ROLE_ID).split(',').map(s => s.trim()) : []),
    '1244316010107109446'
  ].filter(Boolean);

  return configuredIds.some(roleId => hasRole(member, roleId));
}

/**
 * Check if a Discord guild member has the configured customer role.
 * @param {object} member Discord GuildMember object
 * @returns {boolean}
 */
function hasCustomerRole(member) {
  if (!member || !config.CUSTOMER_ROLE_ID) return false;
  return hasRole(member, config.CUSTOMER_ROLE_ID);
}

/**
 * Core security gate: Check if interaction was triggered by someone who has EITHER the Support Role or is the Owner.
 * Discord Administrator permission ALONE does NOT grant access unless the user has the Support Role or is the Owner.
 * @param {object} interaction Discord CommandInteraction
 * @returns {boolean}
 */
function hasAdminAccess(interaction) {
  if (!interaction) return false;
  // 1. Bot Owner or Server Owner
  if (isOwner(interaction)) return true;
  // 2. Member with Support Role
  if (hasSupportRole(interaction.member)) return true;
  return false;
}

/**
 * Check if a Discord interaction has admin access (Support Role or Owner).
 * @param {object} interaction Discord CommandInteraction
 * @returns {boolean}
 */
function isAdmin(interaction) {
  return hasAdminAccess(interaction);
}

/**
 * Check if a Discord interaction was triggered by Support or Owner.
 * @param {object} interaction Discord CommandInteraction
 * @returns {boolean}
 */
function isSupport(interaction) {
  return hasAdminAccess(interaction);
}

/**
 * Guard function for slash commands requiring owner permissions.
 * Responds to interaction if not owner and returns false.
 * @param {object} interaction Discord CommandInteraction
 * @returns {Promise<boolean>}
 */
async function assertOwner(interaction) {
  if (isOwner(interaction)) {
    return true;
  }

  const embed = createErrorEmbed(
    'Access Denied',
    `This command is restricted to the owner (<@${config.OWNER_ID}>).\nYour ID: \`${interaction.user?.id}\``
  );

  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ embeds: [embed], ephemeral: true });
  } else {
    await interaction.reply({ embeds: [embed], ephemeral: true });
  }

  return false;
}

/**
 * Guard function for slash commands requiring Support Role or Owner permissions.
 * Rejects anyone who does not have either the Support Role or is the Owner.
 * @param {object} interaction Discord CommandInteraction
 * @returns {Promise<boolean>}
 */
async function assertAdmin(interaction) {
  if (hasAdminAccess(interaction)) {
    return true;
  }

  // Cold cache fallback: try fetching member once if roles were uncached
  if (interaction.guild && interaction.user?.id) {
    try {
      const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
      if (member && hasSupportRole(member)) {
        return true;
      }
    } catch {}
  }

  const roleMention = config.SUPPORT_ROLE_ID ? `<@&${config.SUPPORT_ROLE_ID}>` : 'Support';
  const embed = createErrorEmbed(
    'Access Denied',
    `You do not have permission to execute this command.\nThis command requires the ${roleMention} role or Server/Bot Owner access.`
  );

  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ embeds: [embed], ephemeral: true });
  } else {
    await interaction.reply({ embeds: [embed], ephemeral: true });
  }

  return false;
}

/**
 * Guard function for slash commands requiring Support Role or Owner permissions.
 * @param {object} interaction Discord CommandInteraction
 * @returns {Promise<boolean>}
 */
async function assertSupport(interaction) {
  return assertAdmin(interaction);
}

module.exports = {
  isOwner,
  isAdmin,
  isSupport,
  hasAdminAccess,
  canAccessAdmin: hasAdminAccess,
  hasRole,
  hasSupportRole,
  hasCustomerRole,
  assertOwner,
  assertAdmin,
  assertSupport
};
