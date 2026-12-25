const { Events } = require('discord.js');
const config = require('../../config');

module.exports = {
  name: Events.MessageCreate,
  once: false,
  async execute(message) {
    if (!message || message.author?.bot) return;

    const reviewChannelId = config.REVIEW_CHANNEL_ID || '1243966300628320336';
    if (message.channelId !== reviewChannelId) return;

    try {
      await message.react(config.REVIEW_HEART_EMOJI || '❤️');
    } catch (err) {
      console.error(`[Review React] Failed to react in channel ${reviewChannelId}:`, err.message);
    }
  }
};
