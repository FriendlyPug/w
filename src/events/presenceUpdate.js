const { Events } = require('discord.js');
const userStatusService = require('../services/userStatusService');

module.exports = {
  name: Events.PresenceUpdate,
  once: false,
  async execute(oldPresence, newPresence) {
    try {
      await userStatusService.handlePresenceUpdate(oldPresence, newPresence);
    } catch (err) {
      console.error('[PresenceUpdate] Error handling presence update:', err.message);
    }
  }
};

