const config = require('../../config');
const { createBaseEmbed } = require('../utils/embeds');

class UptimeService {
  constructor() {
    this.intervalId = null;
    this.isMonitoring = false;
    this.lastState = 'unknown'; // 'up', 'down', 'unknown'
    this.lastChecked = null;
    this.lastStatus = null;
    this.lastInformation = null;
    this.downSince = null;
    this.consecutiveFailures = 0;
    this.targetUrl = config.UPTIME_TARGET_URL || 'https://elirakeys.xyz';
    this.targetUserId = config.UPTIME_ALERT_USER_ID || '1210751095614476291';
  }

  /**
   * Start the continuous uptime monitoring loop
   */
  start(discordClient) {
    if (!config.UPTIME_CHECK_ENABLED) {
      console.log('[Uptime Monitor] Disabled by configuration.');
      return;
    }

    if (this.isMonitoring) return;
    this.isMonitoring = true;

    const intervalMs = Math.max(15, config.UPTIME_CHECK_INTERVAL_SECONDS || 60) * 1000;
    console.log(`[Uptime Monitor] Monitoring ${this.targetUrl} every ${intervalMs / 1000}s`);

    // Run first check after 5 seconds to allow bot to finish logging in
    setTimeout(() => {
      this.check(discordClient);
    }, 5000);

    this.intervalId = setInterval(() => {
      this.check(discordClient);
    }, intervalMs);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isMonitoring = false;
  }

  /**
   * Execute an active health check on the target website & query UptimeRobot
   */
  async check(discordClient) {
    const startTime = Date.now();
    let isUp = true;
    let statusCode = 'Unknown';
    let information = '';
    let probeDirectFailed = false;

    // 1. Direct HTTP health probe
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      const response = await fetch(this.targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
        },
        signal: controller.signal
      }).finally(() => clearTimeout(timeoutId));

      const latency = Date.now() - startTime;
      statusCode = `HTTP ${response.status} ${response.statusText || ''}`.trim();

      if (response.status >= 200 && response.status < 400) {
        isUp = true;
        information = `Response latency: ${latency}ms`;
      } else if (response.status === 403) {
        // Cloudflare WAF bot-challenge or security screen: origin / edge is active
        isUp = true;
        information = `Cloudflare WAF active (HTTP 403 Challenge). Response latency: ${latency}ms`;
      } else if (response.status >= 500) {
        // 500, 502 Bad Gateway, 503, 504 Gateway Timeout, 521 Web server is down, 522 Connection timed out
        isUp = false;
        probeDirectFailed = true;
        information = `Server returned critical error ${response.status}. Response latency: ${latency}ms`;
      } else {
        isUp = false;
        probeDirectFailed = true;
        information = `Unexpected status ${response.status}. Response latency: ${latency}ms`;
      }
    } catch (err) {
      const latency = Date.now() - startTime;
      probeDirectFailed = true;
      isUp = false;
      if (err.name === 'AbortError') {
        statusCode = 'Connection Timed Out (12s)';
        information = 'The website took more than 12 seconds to respond and timed out.';
      } else {
        statusCode = 'Network Outage';
        information = err.message || 'Unable to establish TCP/TLS connection to server.';
      }
    }

    // 2. Query UptimeRobot API if API key is provided (authoritative remote monitoring)
    if (config.UPTIMEROBOT_API_KEY) {
      try {
        const urRes = await this.queryUptimeRobotApi();
        if (urRes) {
          information += ` | UptimeRobot: ${urRes.statusText} (${urRes.uptimeRatio || '100'}%)`;
          if (urRes.isDown) {
            isUp = false;
            statusCode = `UptimeRobot Down: ${urRes.statusText}`;
          } else if (urRes.statusCode === 2) {
            isUp = true;
          }
        }
      } catch (urErr) {
        // Continue if UptimeRobot query times out
      }
    }

    this.lastChecked = new Date();
    this.lastStatus = statusCode;
    this.lastInformation = information;

    if (!isUp) {
      this.consecutiveFailures++;
      // Trigger alert immediately on first confirmed failure
      if (this.consecutiveFailures >= 1 && this.lastState !== 'down') {
        this.lastState = 'down';
        this.downSince = new Date();
        await this.sendDownAlert(discordClient, statusCode, information);
      }
    } else {
      if (this.lastState === 'down') {
        // Recovered!
        const downtimeDuration = this.downSince ? Math.round((Date.now() - this.downSince.getTime()) / 1000) : 0;
        this.lastState = 'up';
        this.consecutiveFailures = 0;
        this.downSince = null;
        await this.sendUpAlert(discordClient, statusCode, `Recovered after ${downtimeDuration}s of downtime. ${information}`);
      } else {
        this.lastState = 'up';
        this.consecutiveFailures = 0;
      }
    }
  }

  /**
   * Query UptimeRobot official v2 API
   */
  async queryUptimeRobotApi() {
    if (!config.UPTIMEROBOT_API_KEY) return null;

    const res = await fetch('https://api.uptimerobot.com/v2/getMonitors', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        api_key: config.UPTIMEROBOT_API_KEY,
        format: 'json',
        all_time_uptime_ratio: '1',
        response_times: '1'
      })
    });

    if (!res.ok) return null;
    const json = await res.json();
    if (json.stat !== 'ok' || !Array.isArray(json.monitors) || json.monitors.length === 0) {
      return null;
    }

    // Look for monitor matching targetUrl or elirakeys
    const monitor = json.monitors.find(m => 
      (m.url && m.url.toLowerCase().includes('elirakeys')) || 
      (m.friendly_name && m.friendly_name.toLowerCase().includes('elirakeys'))
    ) || json.monitors[0];

    const statusMap = {
      0: 'Paused',
      1: 'Not checked yet',
      2: 'Up',
      8: 'Seems down',
      9: 'Down'
    };

    return {
      name: monitor.friendly_name,
      url: monitor.url,
      statusCode: monitor.status,
      statusText: statusMap[monitor.status] || `Status ${monitor.status}`,
      isDown: monitor.status === 8 || monitor.status === 9,
      uptimeRatio: monitor.all_time_uptime_ratio ? parseFloat(monitor.all_time_uptime_ratio).toFixed(1) : '100.0',
      averageResponseTime: monitor.average_response_time ? Math.round(parseFloat(monitor.average_response_time)) : null
    };
  }

  /**
   * Inbound handler for UptimeRobot Webhook integration
   * (e.g. from alert contacts configured in UptimeRobot dashboard)
   */
  async handleUptimeRobotWebhook(discordClient, payload = {}) {
    const alertType = String(payload.alertType || payload.alert_type || '');
    const alertDetails = payload.alertDetails || payload.alert_details || payload.msg || 'UptimeRobot Webhook Alert';
    const monitorUrl = payload.monitorURL || payload.monitor_url || this.targetUrl;

    console.log(`[Uptime Monitor] Received UptimeRobot webhook: alertType=${alertType}, details=${alertDetails}`);

    // alertType '1' = Down, '2' = Up in UptimeRobot
    if (alertType === '1' || String(payload.alertTypeFriendlyName).toLowerCase() === 'down') {
      this.lastState = 'down';
      this.downSince = new Date();
      await this.sendDownAlert(discordClient, 'UptimeRobot Alert (Down)', `${alertDetails} (URL: ${monitorUrl})`);
    } else if (alertType === '2' || String(payload.alertTypeFriendlyName).toLowerCase() === 'up') {
      this.lastState = 'up';
      this.downSince = null;
      await this.sendUpAlert(discordClient, 'UptimeRobot Alert (Up)', `${alertDetails} (URL: ${monitorUrl})`);
    }
  }

  /**
   * Dispatch the Down alert pinging the owner ID: 1210751095614476291
   */
  async sendDownAlert(discordClient, status, information) {
    const pingMention = `<@${this.targetUserId}>`;
    // User requested format: "raeno your website is fucking down {status} {information} "
    const alertMessage = `${pingMention} raeno your website is fucking down ${status} ${information} `;

    console.error(`🚨 [UPTIME ALERT] ${alertMessage}`);

    const embed = createBaseEmbed('🚨 Website Down Alert', undefined, config.EMBED_COLORS.DANGER)
      .addFields(
        { name: '🌐 Target URL', value: `[${this.targetUrl}](${this.targetUrl})`, inline: true },
        { name: '⚠️ Status', value: `\`${status}\``, inline: true },
        { name: '🕒 Time Detected', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true },
        { name: 'ℹ️ Diagnostics', value: `\`\`\`\n${information.slice(0, 500)}\n\`\`\``, inline: false }
      )
      .setThumbnail(config.BOT_LOGO_URL)
      .setFooter({ text: 'elirakeys.xyz • Developed by raeno', iconURL: config.BOT_LOGO_URL });

    // 1. Post directly from the bot to channel 1244315706057556028 (No Webhook, No DM)
    if (discordClient) {
      const channelId = config.UPTIME_ALERT_CHANNEL_ID || '1244315706057556028';
      let targetChannel = null;

      try {
        targetChannel = await discordClient.channels.fetch(channelId);
      } catch (err) {
        console.error(`[Uptime Monitor] Error fetching channel ${channelId}:`, err.message);
      }

      if (targetChannel && targetChannel.isTextBased()) {
        try {
          await targetChannel.send({ content: alertMessage, embeds: [embed] });
          console.log(`[Uptime Monitor] Successfully sent bot message to channel #${targetChannel.name} (${channelId})`);
        } catch (sendErr) {
          console.error(`[Uptime Monitor] Failed to post message in channel ${channelId}:`, sendErr.message);
        }
      } else {
        console.warn(`[Uptime Monitor] Target channel ${channelId} not accessible. Make sure the bot is invited to the server where channel ${channelId} exists.`);
      }
    }
  }

  /**
   * Dispatch the Recovery alert when the site comes back online
   */
  async sendUpAlert(discordClient, status, information) {
    const pingMention = `<@${this.targetUserId}>`;
    const recoveryMessage = `${pingMention} raeno your website is back up! ${status} ${information} `;

    console.log(`✅ [UPTIME RECOVERY] ${recoveryMessage}`);

    const embed = createBaseEmbed('✅ Website Restored', undefined, config.EMBED_COLORS.SUCCESS)
      .addFields(
        { name: '🌐 Target URL', value: `[${this.targetUrl}](${this.targetUrl})`, inline: true },
        { name: '📶 Status', value: `\`${status}\``, inline: true },
        { name: '🕒 Time Restored', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true },
        { name: 'ℹ️ Details', value: `\`\`\`\n${information.slice(0, 500)}\n\`\`\``, inline: false }
      )
      .setThumbnail(config.BOT_LOGO_URL)
      .setFooter({ text: 'elirakeys.xyz • Developed by raeno', iconURL: config.BOT_LOGO_URL });

    if (discordClient) {
      let targetChannel = null;
      const channelId = config.UPTIME_ALERT_CHANNEL_ID || '1244315706057556028';
      if (channelId) {
        targetChannel = await discordClient.channels.fetch(channelId).catch(err => {
          console.error(`[Uptime Monitor] Error fetching channel ${channelId}:`, err.message);
          return null;
        });
      }

      if (targetChannel && targetChannel.isTextBased()) {
        await targetChannel.send({ content: recoveryMessage, embeds: [embed] }).catch(err => {
          console.error('[Uptime Monitor] Failed to send channel recovery message:', err.message);
        });
      }
    }
  }

  /**
   * Get current monitoring status for `/uptime` command
   */
  getStatus() {
    return {
      targetUrl: this.targetUrl,
      isMonitoring: this.isMonitoring,
      lastState: this.lastState,
      lastChecked: this.lastChecked,
      lastStatus: this.lastStatus,
      lastInformation: this.lastInformation,
      downSince: this.downSince
    };
  }
}

module.exports = new UptimeService();
