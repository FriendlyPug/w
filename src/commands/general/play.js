const { SlashCommandBuilder } = require('discord.js');
const { handlePlayRequest } = require('./music');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play a Spotify playlist, album, track URL, or song in your voice channel')
    .addStringOption(opt =>
      opt
        .setName('query')
        .setDescription('Spotify playlist/track URL, YouTube URL, or song name')
        .setRequired(true)
    ),

  async execute(interaction) {
    const query = interaction.options.getString('query').trim();
    return handlePlayRequest(interaction, query);
  }
};
