const { SlashCommandBuilder } = require('discord.js');
const musicService = require('../../services/musicService');
const { createBaseEmbed, createSuccessEmbed, createErrorEmbed } = require('../../utils/embeds');
const config = require('../../../config');

async function handlePlayRequest(interaction, query) {
  const voiceChannel = interaction.member?.voice?.channel;
  if (!voiceChannel) {
    return interaction.reply({
      embeds: [createErrorEmbed('Join a Voice Channel', 'You need to be in a voice channel first to play a Spotify playlist or song.')],
      ephemeral: true
    });
  }

  await interaction.deferReply();

  try {
    const result = await musicService.play(voiceChannel, interaction.channel, query, `<@${interaction.user.id}>`);

    if (result.isPlaylist) {
      const preview = result.tracks
        .slice(0, 5)
        .map((t, i) => `**${i + 1}.** ${t.title} — *${t.artist}* (\`${t.duration}\`)`)
        .join('\n');

      const extra = result.tracks.length > 5 ? `\n*...and ${result.tracks.length - 5} more tracks*` : '';

      const embed = createBaseEmbed(
        '🎧 Spotify Playlist Queued',
        `**[${result.playlistName}](${result.playlistUrl})**\nAdded **${result.tracks.length} tracks** to the queue in <#${voiceChannel.id}>!\n\n${preview}${extra}`,
        config.EMBED_COLORS.SUCCESS
      ).setThumbnail(result.thumbnail || config.BOT_LOGO_URL);

      return interaction.editReply({ embeds: [embed] });
    }

    const track = result.tracks[0];
    const embed = createBaseEmbed(
      result.startedImmediately ? '🎵 Playing Now' : '➕ Added to Queue',
      `**[${track.title}](${track.spotifyUrl || track.youtubeUrl || config.KOMERZA_STORE_URL})**\nby **${track.artist}** (\`${track.duration}\`)`,
      config.EMBED_COLORS.SUCCESS
    ).setThumbnail(track.thumbnail || config.BOT_LOGO_URL);

    return interaction.editReply({ embeds: [embed] });
  } catch (err) {
    console.error('[Music Command] Play error:', err);
    return interaction.editReply({
      embeds: [createErrorEmbed('Playback Error', err.message || 'Could not load or play that Spotify link.')]
    });
  }
}

module.exports = {
  handlePlayRequest,
  data: new SlashCommandBuilder()
    .setName('music')
    .setDescription('Play Spotify playlists & control music in your voice channel (no API key needed)')
    .addSubcommand(sub =>
      sub
        .setName('play')
        .setDescription('Play a Spotify playlist, album, track URL, or song name')
        .addStringOption(opt =>
          opt
            .setName('query')
            .setDescription('Spotify playlist/track URL, YouTube URL, or song search')
            .setRequired(true)
        )
    )
    .addSubcommand(sub => sub.setName('skip').setDescription('Skip the current song'))
    .addSubcommand(sub => sub.setName('pause').setDescription('Pause music playback'))
    .addSubcommand(sub => sub.setName('resume').setDescription('Resume paused music'))
    .addSubcommand(sub => sub.setName('shuffle').setDescription('Shuffle the upcoming queue'))
    .addSubcommand(sub =>
      sub
        .setName('loop')
        .setDescription('Set loop mode')
        .addStringOption(opt =>
          opt
            .setName('mode')
            .setDescription('Loop mode')
            .setRequired(true)
            .addChoices(
              { name: 'Off', value: 'off' },
              { name: 'Current Track', value: 'track' },
              { name: 'Entire Playlist/Queue', value: 'queue' }
            )
        )
    )
    .addSubcommand(sub => sub.setName('queue').setDescription('View the current Spotify queue'))
    .addSubcommand(sub => sub.setName('nowplaying').setDescription('Show the currently playing track'))
    .addSubcommand(sub => sub.setName('stop').setDescription('Stop playback, clear queue, and leave voice channel')),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;

    if (sub === 'play') {
      const query = interaction.options.getString('query').trim();
      return handlePlayRequest(interaction, query);
    }

    const queue = musicService.getQueue(guildId);
    if (!queue) {
      return interaction.reply({
        embeds: [createErrorEmbed('Nothing Playing', 'There is no active music session in this server. Use `/play` or `/music play` with a Spotify playlist link!')],
        ephemeral: true
      });
    }

    if (sub === 'skip') {
      const skipped = musicService.skip(guildId);
      if (!skipped) {
        return interaction.reply({ embeds: [createErrorEmbed('Nothing to Skip', 'No track is currently playing.')], ephemeral: true });
      }
      return interaction.reply({
        embeds: [createSuccessEmbed('Track Skipped', `Skipped **${skipped.title}** by *${skipped.artist}*.`)]
      });
    }

    if (sub === 'pause') {
      musicService.pause(guildId);
      return interaction.reply({ embeds: [createSuccessEmbed('Paused', 'Music playback has been paused.')] });
    }

    if (sub === 'resume') {
      musicService.resume(guildId);
      return interaction.reply({ embeds: [createSuccessEmbed('Resumed', 'Music playback resumed!')] });
    }

    if (sub === 'shuffle') {
      const ok = musicService.shuffle(guildId);
      if (!ok) {
        return interaction.reply({ embeds: [createErrorEmbed('Cannot Shuffle', 'Need at least 2 tracks in the queue to shuffle.')], ephemeral: true });
      }
      return interaction.reply({ embeds: [createSuccessEmbed('Queue Shuffled', `Shuffled **${queue.tracks.length}** upcoming tracks.`)] });
    }

    if (sub === 'loop') {
      const mode = interaction.options.getString('mode');
      musicService.setLoop(guildId, mode);
      return interaction.reply({ embeds: [createSuccessEmbed('Loop Updated', `Loop mode set to **${mode}**.`)] });
    }

    if (sub === 'nowplaying') {
      if (!queue.current) {
        return interaction.reply({ embeds: [createErrorEmbed('Nothing Playing', 'No track is currently playing.')], ephemeral: true });
      }
      return interaction.reply({ embeds: [musicService.createNowPlayingEmbed(queue.current, queue)] });
    }

    if (sub === 'queue') {
      const currentLine = queue.current
        ? `**Now Playing:** ${queue.current.title} — *${queue.current.artist}* (\`${queue.current.duration}\`)\n\n`
        : '';

      const upcoming = queue.tracks
        .slice(0, 10)
        .map((t, i) => `**${i + 1}.** ${t.title} — *${t.artist}* (\`${t.duration}\`)`)
        .join('\n');

      const extra = queue.tracks.length > 10 ? `\n\n*...and ${queue.tracks.length - 10} more tracks in queue*` : '';

      const embed = createBaseEmbed(
        `📋 Music Queue (${queue.tracks.length} upcoming)`,
        `${currentLine}${upcoming || '*No upcoming tracks in queue*'}${extra}`,
        config.EMBED_COLORS.PRIMARY
      ).addFields({ name: '🔁 Loop Mode', value: `\`${queue.loop}\``, inline: true });

      return interaction.reply({ embeds: [embed] });
    }

    if (sub === 'stop') {
      musicService.stop(guildId);
      return interaction.reply({
        embeds: [createSuccessEmbed('Stopped', 'Stopped playback, cleared the queue, and left the voice channel.')]
      });
    }
  }
};
