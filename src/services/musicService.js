const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  NoSubscriberBehavior,
  entersState,
  demuxProbe
} = require('@discordjs/voice');
const spotifyUrlInfo = require('spotify-url-info')(fetch);
const yts = require('yt-search');
const { Ytdl } = require('@distube/ytdl-core');
const ffmpegPath = require('ffmpeg-static');
const config = require('../../config');
const { createBaseEmbed } = require('../utils/embeds');

// Ensure prism-media / @discordjs/voice can always find ffmpeg-static
if (ffmpegPath && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const ytdl = new Ytdl();

const SPOTIFY_URL_REGEX = /^https?:\/\/(?:open\.spotify\.com\/(?:intl-[a-z]{2}\/)?(playlist|album|track)\/[a-zA-Z0-9]+|spotify\.link\/[a-zA-Z0-9]+)/i;
const YOUTUBE_URL_REGEX = /^https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)[\w-]+/i;

function formatDurationMs(ms) {
  if (!ms || isNaN(ms) || ms <= 0) return 'N/A';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

class MusicService {
  constructor() {
    /** @type {Map<string, object>} */
    this.queues = new Map();
  }

  getQueue(guildId) {
    return this.queues.get(guildId) || null;
  }

  /**
   * Load tracks from a Spotify playlist/album/track URL (NO Spotify API key needed),
   * YouTube URL, or plain search query.
   */
  async loadTracks(input, requestedBy) {
    const query = String(input || '').trim();
    if (!query) {
      throw new Error('Please provide a Spotify playlist/track URL or song name.');
    }

    // 1. Spotify Playlist / Album / Track (via spotify-url-info — zero API key required)
    if (SPOTIFY_URL_REGEX.test(query)) {
      const [meta, rawTracks] = await Promise.all([
        spotifyUrlInfo.getData(query).catch(() => null),
        spotifyUrlInfo.getTracks(query)
      ]);

      if (!Array.isArray(rawTracks) || rawTracks.length === 0) {
        throw new Error('No playable tracks found in that Spotify link. Make sure the playlist is public.');
      }

      const coverArt =
        meta?.coverArt?.sources?.[0]?.url ||
        meta?.images?.[0]?.url ||
        config.BOT_LOGO_URL;

      const tracks = rawTracks.map(t => {
        const artistName =
          t.artist ||
          (Array.isArray(t.artists) ? t.artists.map(a => a.name).filter(Boolean).join(', ') : '') ||
          'Unknown Artist';
        const trackName = t.name || t.title || 'Unknown Track';
        const duration = t.duration ? formatDurationMs(t.duration) : 'N/A';
        const spotifyTrackUrl = t.uri && t.uri.startsWith('spotify:track:')
          ? `https://open.spotify.com/track/${t.uri.split(':')[2]}`
          : (t.external_urls?.spotify || query);

        return {
          title: trackName,
          artist: artistName,
          searchQuery: `${artistName} - ${trackName} audio`,
          duration,
          youtubeUrl: null,
          spotifyUrl: spotifyTrackUrl,
          thumbnail: t.coverArt?.sources?.[0]?.url || coverArt,
          requestedBy
        };
      });

      const isPlaylist = tracks.length > 1 || query.includes('/playlist/') || query.includes('/album/');
      return {
        source: 'spotify',
        isPlaylist,
        playlistName: meta?.name || meta?.title || 'Spotify Playlist',
        playlistUrl: query,
        thumbnail: coverArt,
        tracks
      };
    }

    // 2. Direct YouTube URL
    if (YOUTUBE_URL_REGEX.test(query)) {
      const info = await ytdl.getInfo(query).catch(() => null);
      const title = info?.videoDetails?.title || 'YouTube Track';
      const author = info?.videoDetails?.author?.name || 'YouTube';
      const lengthSec = parseInt(info?.videoDetails?.lengthSeconds || '0', 10);
      const thumb = info?.videoDetails?.thumbnails?.[0]?.url || config.BOT_LOGO_URL;

      return {
        source: 'youtube',
        isPlaylist: false,
        playlistName: null,
        playlistUrl: null,
        thumbnail: thumb,
        tracks: [
          {
            title,
            artist: author,
            searchQuery: title,
            duration: lengthSec > 0 ? formatDurationMs(lengthSec * 1000) : 'N/A',
            youtubeUrl: query,
            spotifyUrl: null,
            thumbnail: thumb,
            requestedBy
          }
        ]
      };
    }

    // 3. Plain text search query
    const searchRes = await yts(query);
    const vid = searchRes?.videos?.[0];
    if (!vid) {
      throw new Error(`No results found for "${query}".`);
    }

    return {
      source: 'search',
      isPlaylist: false,
      playlistName: null,
      playlistUrl: null,
      thumbnail: vid.thumbnail || config.BOT_LOGO_URL,
      tracks: [
        {
          title: vid.title,
          artist: vid.author?.name || 'Unknown',
          searchQuery: query,
          duration: vid.timestamp || 'N/A',
          youtubeUrl: vid.url,
          spotifyUrl: null,
          thumbnail: vid.thumbnail || config.BOT_LOGO_URL,
          requestedBy
        }
      ]
    };
  }

  /**
   * Join the voice channel, enqueue tracks from a Spotify playlist/track or search query, and play
   */
  async play(voiceChannel, textChannel, input, requestedBy) {
    const guildId = voiceChannel.guild.id;
    const loaded = await this.loadTracks(input, requestedBy);

    let queue = this.queues.get(guildId);

    if (!queue) {
      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId,
        adapterCreator: voiceChannel.guild.voiceAdapterCreator,
        selfDeaf: true
      });

      const player = createAudioPlayer({
        behaviors: {
          noSubscriber: NoSubscriberBehavior.Pause
        }
      });

      connection.subscribe(player);

      queue = {
        guildId,
        voiceChannelId: voiceChannel.id,
        textChannel,
        connection,
        player,
        tracks: [],
        current: null,
        loop: 'off', // 'off' | 'track' | 'queue'
        idleTimeout: null,
        isProcessingNext: false
      };

      this.queues.set(guildId, queue);

      // Handle track finish -> play next
      player.on(AudioPlayerStatus.Idle, () => {
        this.handleTrackFinished(guildId);
      });

      player.on('error', (err) => {
        console.error(`[Music] AudioPlayer error in guild ${guildId}:`, err.message);
        this.handleTrackFinished(guildId);
      });

      // Clean up if disconnected from voice
      connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5000)
          ]);
        } catch {
          this.destroyQueue(guildId);
        }
      });

      connection.on(VoiceConnectionStatus.Destroyed, () => {
        this.cleanupQueueMap(guildId);
      });

      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 15000);
      } catch (err) {
        this.destroyQueue(guildId);
        throw new Error('Could not connect to the voice channel within 15 seconds. Check bot voice permissions.');
      }
    } else {
      queue.textChannel = textChannel || queue.textChannel;
    }

    if (queue.idleTimeout) {
      clearTimeout(queue.idleTimeout);
      queue.idleTimeout = null;
    }

    queue.tracks.push(...loaded.tracks);

    const startedImmediately = !queue.current && queue.player.state.status === AudioPlayerStatus.Idle;
    if (startedImmediately) {
      await this.playNext(guildId);
    }

    return {
      ...loaded,
      startedImmediately,
      queueLength: queue.tracks.length,
      current: queue.current
    };
  }

  /**
   * Handle end of current track (looping or advancing)
   */
  async handleTrackFinished(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue) return;

    if (queue.current) {
      if (queue.loop === 'track') {
        queue.tracks.unshift(queue.current);
      } else if (queue.loop === 'queue') {
        queue.tracks.push(queue.current);
      }
    }

    queue.current = null;
    await this.playNext(guildId);
  }

  /**
   * Resolve audio stream for the next track in the queue and play it
   */
  async playNext(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue || queue.isProcessingNext) return;
    queue.isProcessingNext = true;

    try {
      while (queue.tracks.length > 0) {
        const nextTrack = queue.tracks.shift();
        if (!nextTrack) continue;

        try {
          // Resolve YouTube URL lazily for Spotify tracks so playlists of 50-100 songs load instantly
          if (!nextTrack.youtubeUrl) {
            const searchRes = await yts(nextTrack.searchQuery || `${nextTrack.artist} - ${nextTrack.title}`);
            const vid = searchRes?.videos?.[0];
            if (!vid || !vid.url) {
              console.warn(`[Music] Could not find audio match for: ${nextTrack.artist} - ${nextTrack.title}`);
              continue;
            }
            nextTrack.youtubeUrl = vid.url;
            if (nextTrack.duration === 'N/A' && vid.timestamp) {
              nextTrack.duration = vid.timestamp;
            }
          }

          const rawStream = await ytdl.download(nextTrack.youtubeUrl, {
            filter: { hasAudio: true, hasVideo: false }
          });

          const { stream, type } = await demuxProbe(rawStream);
          const resource = createAudioResource(stream, {
            inputType: type,
            inlineVolume: false
          });

          queue.current = nextTrack;
          queue.player.play(resource);

          // Announce track in text channel if this wasn't the first track already announced by the slash command
          if (queue.textChannel && queue.textChannel.isTextBased()) {
            const embed = this.createNowPlayingEmbed(nextTrack, queue);
            queue.textChannel.send({ embeds: [embed] }).catch(() => {});
          }

          return;
        } catch (trackErr) {
          console.error(`[Music] Failed playing "${nextTrack.title}":`, trackErr.message);
          // Continue to next track in playlist
        }
      }

      // Queue finished — start 5-minute idle disconnect timer
      queue.current = null;
      if (queue.idleTimeout) clearTimeout(queue.idleTimeout);
      queue.idleTimeout = setTimeout(() => {
        const q = this.queues.get(guildId);
        if (q && !q.current && q.tracks.length === 0) {
          this.destroyQueue(guildId);
        }
      }, 5 * 60 * 1000);
    } finally {
      queue.isProcessingNext = false;
    }
  }

  skip(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue || !queue.current) return null;
    const skipped = queue.current;
    // Temporarily disable single-track loop on manual skip so it actually advances
    const prevLoop = queue.loop;
    if (prevLoop === 'track') queue.loop = 'off';
    queue.player.stop(true);
    if (prevLoop === 'track') queue.loop = 'track';
    return skipped;
  }

  pause(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue) return false;
    return queue.player.pause(true);
  }

  resume(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue) return false;
    return queue.player.unpause();
  }

  shuffle(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue || queue.tracks.length < 2) return false;
    for (let i = queue.tracks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [queue.tracks[i], queue.tracks[j]] = [queue.tracks[j], queue.tracks[i]];
    }
    return true;
  }

  setLoop(guildId, mode) {
    const queue = this.queues.get(guildId);
    if (!queue) return null;
    if (!['off', 'track', 'queue'].includes(mode)) return null;
    queue.loop = mode;
    return mode;
  }

  stop(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue) return false;
    this.destroyQueue(guildId);
    return true;
  }

  destroyQueue(guildId) {
    const queue = this.queues.get(guildId);
    if (!queue) return;

    if (queue.idleTimeout) {
      clearTimeout(queue.idleTimeout);
      queue.idleTimeout = null;
    }
    queue.tracks = [];
    queue.current = null;

    try {
      queue.player.stop(true);
    } catch {}
    try {
      if (queue.connection.state.status !== VoiceConnectionStatus.Destroyed) {
        queue.connection.destroy();
      }
    } catch {}

    this.queues.delete(guildId);
  }

  cleanupQueueMap(guildId) {
    const queue = this.queues.get(guildId);
    if (queue?.idleTimeout) clearTimeout(queue.idleTimeout);
    this.queues.delete(guildId);
  }

  createNowPlayingEmbed(track, queue) {
    const link = track.spotifyUrl || track.youtubeUrl || config.KOMERZA_STORE_URL;
    const embed = createBaseEmbed(
      '🎵 Now Playing',
      `**[${track.title}](${link})**\nby **${track.artist}**`,
      config.EMBED_COLORS.PRIMARY
    )
      .setThumbnail(track.thumbnail || config.BOT_LOGO_URL)
      .addFields(
        { name: '⏱️ Duration', value: `\`${track.duration}\``, inline: true },
        { name: '🔁 Loop', value: `\`${queue.loop}\``, inline: true },
        { name: '📋 Up Next', value: `\`${queue.tracks.length} track(s)\``, inline: true }
      );

    if (track.requestedBy) {
      embed.addFields({ name: '👤 Requested By', value: `${track.requestedBy}`, inline: true });
    }

    return embed;
  }
}

module.exports = new MusicService();
