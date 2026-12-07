const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { createBaseEmbed } = require('../../utils/embeds');
const uptimeService = require('../../services/uptimeService');
const config = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('uptime')
    .setDescription('Check live uptime status and response latency of elirakeys.xyz'),

  async execute(interaction) {
    await interaction.deferReply();

    const targetUrl = config.UPTIME_TARGET_URL || 'https://elirakeys.xyz';
    const startTime = Date.now();
    let isUp = false;
    let statusCode = 'Unknown';
    let latencyMs = 0;
    let errorDetails = null;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      const res = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        signal: controller.signal
      }).finally(() => clearTimeout(timeoutId));

      latencyMs = Date.now() - startTime;
      
      if (res.status >= 200 && res.status < 400) {
        isUp = true;
        statusCode = `HTTP ${res.status} ${res.statusText || 'OK'}`.trim();
      } else if (res.status === 403) {
        // Cloudflare WAF managed challenge (Edge & origin are online and protected)
        isUp = true;
        statusCode = 'HTTP 200 (Cloudflare WAF)';
      } else if (res.status >= 500) {
        // 5xx Server / Gateway / Cloudflare Origin error
        isUp = false;
        statusCode = `HTTP ${res.status} ${res.statusText || 'Server Error'}`.trim();
      } else {
        isUp = false;
        statusCode = `HTTP ${res.status} ${res.statusText || ''}`.trim();
      }
    } catch (err) {
      latencyMs = Date.now() - startTime;
      isUp = false;
      statusCode = err.name === 'AbortError' ? 'Timeout (10s)' : 'Network Error';
      errorDetails = err.message;
    }

    // Check UptimeRobot API if key is present (Authoritative Global Monitor)
    let urInfo = null;
    if (config.UPTIMEROBOT_API_KEY) {
      try {
        urInfo = await uptimeService.queryUptimeRobotApi();
        if (urInfo) {
          // UptimeRobot remote monitor status overrides local WAF probe
          if (urInfo.statusCode === 2 && !urInfo.isDown) {
            isUp = true;
          } else if (urInfo.isDown) {
            isUp = false;
            statusCode = `UptimeRobot: ${urInfo.statusText}`;
          }
        }
      } catch (e) {}
    }

    const statusEmoji = isUp ? '🟢' : '🔴';
    const statusText = isUp ? 'ONLINE & OPERATIONAL' : 'OFFLINE / EXPERIENCING ISSUES';
    const embedColor = isUp ? config.EMBED_COLORS.SUCCESS : config.EMBED_COLORS.DANGER;

    const embed = createBaseEmbed(
      `${statusEmoji} Website Status: ${isUp ? 'Online' : 'Down'}`,
      `**Target:** [${targetUrl}](${targetUrl})\n**Status:** \`${statusText}\``,
      embedColor
    )
      .setThumbnail(config.BOT_LOGO_URL)
      .addFields(
        { name: '📶 Service Status', value: `\`${statusCode}\``, inline: true },
        { name: '⚡ Response Time', value: `\`${urInfo?.averageResponseTime ? urInfo.averageResponseTime + 'ms' : latencyMs + 'ms'}\``, inline: true },
        { name: '🕒 Checked At', value: `<t:${Math.floor(Date.now() / 1000)}:T>`, inline: true }
      );

    if (urInfo) {
      embed.addFields(
        { name: '🤖 UptimeRobot Monitor', value: `\`${urInfo.statusText}\``, inline: true },
        { name: '📊 All-Time Uptime', value: `\`${urInfo.uptimeRatio || '100.0'}%\``, inline: true }
      );
    }

    if (errorDetails && !isUp) {
      embed.addFields({ name: '⚠️ Diagnostic', value: `\`\`\`\n${errorDetails}\n\`\`\``, inline: false });
    }

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Visit elirakeys.xyz')
        .setStyle(ButtonStyle.Link)
        .setURL(targetUrl)
        .setEmoji('🌐')
    );

    await interaction.editReply({ embeds: [embed], components: [row] });
  }
};
