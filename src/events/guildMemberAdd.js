const { Events } = require('discord.js');
const config = require('../../config');
const { createBaseEmbed } = require('../utils/embeds');

const RANDOM_WELCOME_MESSAGES = [
  (user) => `🌿 Look who made it past the clickers — welcome to the server, ${user}! Grab a seat and say hi.`,
  (user) => `🎮 ${user} just dropped into the squad! Hope you brought snacks and good aim.`,
  (user) => `🔥 Endure and survive! Welcome in, ${user} — glad to have you with us.`,
  (user) => `🎧 ${user} has entered the chat! Hop in voice, drop some clips, or just chill.`,
  (user) => `⚡ A wild ${user} appeared! Welcome to the community — make yourself at home.`,
  (user) => `🍄 No spores here, just good vibes. Welcome to the server, ${user}!`,
  (user) => `🚗 ${user} just pulled up! Whether you're here for TLOU, GTA 5, or late-night gaming, welcome in.`,
  (user) => `✨ Look for the light — ${user} just joined! Say hey and jump right in.`,
  (user) => `🎯 Player ${user} has connected! Ready to squad up?`,
  (user) => `🌿 Another survivor made it to camp! Welcome aboard, ${user}!`,
  (user) => `🎉 ${user} just slid into the server! Don't be shy, introduce yourself and squad up.`,
  (user) => `🕹️ Good people, good games — welcome to the crew, ${user}!`
];

/**
 * Pick a random fun welcome message for the welcome channel
 */
function getRandomWelcomeMessage(member) {
  const idx = Math.floor(Math.random() * RANDOM_WELCOME_MESSAGES.length);
  return RANDOM_WELCOME_MESSAGES[idx](`<@${member.id}>`);
}

/**
 * Build the DM welcome embed with server description and elirakeys.xyz mod store
 */
function createWelcomeDmEmbed(member) {
  const storeUrl = config.KOMERZA_STORE_URL || 'https://elirakeys.xyz';
  const serverName = member.guild?.name || 'our community';
  const avatarUrl = member.user?.displayAvatarURL
    ? member.user.displayAvatarURL({ size: 256 })
    : config.BOT_LOGO_URL;

  return createBaseEmbed(
    `🌿 Welcome, ${member.user.username}!`,
    `Hey <@${member.id}>, welcome to **${serverName}**!\n\n` +
      `A Last of Us themed gaming community for fans and gamers who just want good people to play with. ` +
      `Talk TLOU, share clips and edits, hop in voice, and squad up for whatever you're playing. ` +
      `It's active, friendly, and easy to settle into. We also run a small mod shop for GTA 5 and more if you're into that.`,
    config.EMBED_COLORS.PRIMARY
  )
    .setThumbnail(avatarUrl)
    .addFields(
      {
        name: '🛒 Our Mod Store',
        value: `Check out **[elirakeys.xyz](${storeUrl})** for GTA 5 mods, keys, and more — with instant automated delivery.`,
        inline: false
      },
      {
        name: '🎮 Jump Right In',
        value: '• Chat about TLOU & your favorite games\n• Share your clips and edits\n• Hop in voice & squad up anytime',
        inline: false
      }
    )
    .setFooter({
      text: `${serverName} • elirakeys.xyz`,
      iconURL: config.BOT_LOGO_URL
    });
}

module.exports = {
  name: Events.GuildMemberAdd,
  once: false,
  getRandomWelcomeMessage,
  createWelcomeDmEmbed,
  async execute(member) {
    if (!config.WELCOME_ENABLED || !member || member.user?.bot) return;

    // 1. Send Welcome Embed to the new member's DMs
    try {
      const dmEmbed = createWelcomeDmEmbed(member);
      await member.send({ embeds: [dmEmbed] });
      console.log(`[Welcome] Sent welcome DM embed to ${member.user.tag} (${member.id})`);
    } catch (err) {
      // Users with closed DMs will reject DM attempts — log cleanly without crashing
      console.warn(`[Welcome] Could not DM ${member.user.tag} (${member.id}): ${err.message}`);
    }

    // 2. Post a random fun welcome message in the configured welcome channel (1243966099876479137)
    const welcomeChannelId = config.WELCOME_CHANNEL_ID || '1243966099876479137';
    if (!welcomeChannelId) return;

    try {
      const channel =
        member.guild.channels.cache.get(welcomeChannelId) ||
        (await member.client.channels.fetch(welcomeChannelId).catch(() => null));

      if (channel && channel.isTextBased()) {
        const funMessage = getRandomWelcomeMessage(member);
        await channel.send({ content: funMessage });
        console.log(`[Welcome] Posted welcome message for ${member.user.tag} in #${channel.name} (${welcomeChannelId})`);
      } else {
        console.warn(`[Welcome] Welcome channel ${welcomeChannelId} not found or not text-based.`);
      }
    } catch (err) {
      console.error(`[Welcome] Failed to post welcome message in channel ${welcomeChannelId}:`, err.message);
    }
  }
};
