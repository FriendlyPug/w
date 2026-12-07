# 🛒 Komerza Discord Bot (Node.js)

A production-ready Discord Bot built with **Node.js** and **Discord.js v14**, fully integrated with **[Komerza](https://komerza.com)** (`komerza.com`) for digital storefronts, automated role assignment, order management, and store webhooks.

---

## 🎯 Key Features & Configured Settings

- **Owner ID:** `1210751095614476291` (Full administrative command access)
- **Support Role ID:** `905223077313527829` (Staff & support privileges)
- **Customer Role ID:** `1244330143082741811` (Auto-assigned to verified buyers)
- **🌐 Full-Featured Web Panel (`http://localhost:3000`):**
  - **Discord OAuth2 Login:** Strictly gated so **only Bot Owner and verified Support Staff** can log in. Unauthorized users are blocked with an Access Denied guard.
  - **Live Bot & Server Status:** Real-time ping, uptime clock, RAM metrics, connected guilds, member count.
  - **Store & Order Operations:** Live order lookup, force deliver orders, issue refunds (owner-only), redeliver.
  - **Order Claims Registry:** View all claimed orders in SQLite/JSON database with search & delete.
  - **Product Inventory & Stock:** Browse store catalog, live stock badges, buy links, and 1-click Discord broadcast.
  - **Live Stock Monitor Manager:** View and auto-update live stock embeds in Discord channels.
  - **Discord Embed Broadcaster:** Real-time WYSIWYG Discord preview builder with channel picker and color themes.
  - **Discord Remote Control:** Set bot status (Online, Idle, DND) and activity text; instant slash command re-sync.
  - **Role Management:** Grant or revoke Customer Role / Support Role for any member ID.
  - **Website Diagnostics:** Live HTTP health probe for `https://elirakeys.xyz` with latency and Cloudflare WAF detection.
  - **Audit & Webhook Logs:** Real-time chronological activity feed with event filtering.
- **Modern Slash Commands (`/`):** Full support for interactive Discord slash commands with rich embeds, buttons, and error guards.
- **Komerza REST API Integration:** Browse live products, inspect orders, check licenses, force order delivery, and issue refunds directly from Discord.
- **Built-in Webhook Listener:** Automatically receives `order.completed` and `order.refunded` webhooks from Komerza with HMAC-SHA256 signature verification (`X-Signature`), granting or revoking customer roles in real time.
- **Self-Service Role Claiming:** Buyers can run `/claim_role [order_id] [email]` to securely claim their role with email verification and duplicate-claim prevention.

---

## 📁 Project Structure

```
komerza-discord-bot/
├── .env                  # Your private environment variables & API keys
├── .env.example          # Template configuration
├── config.js             # Central configuration loader
├── deploy-commands.js    # Slash command registration script
├── index.js              # Bot entry point & client initialiser
├── package.json          # Node.js dependencies & scripts
├── data/
│   └── storage.json      # Persistent claim & webhook idempotency data
└── src/
    ├── api/
    │   └── komerzaClient.js      # Komerza REST API client (api.komerza.com)
    ├── commands/
    │   ├── general/              # Public / customer slash commands
    │   │   ├── claim_role.js     # Verify order & claim customer role
    │   │   ├── help.js           # Interactive help menu
    │   │   ├── order_status.js   # Safe customer order tracking
    │   │   ├── ping.js           # Bot & Komerza API latency
    │   │   ├── products.js       # Browse store catalog & prices
    │   │   └── store.js          # Store details & direct visit button
    │   └── admin/                # Owner-only slash commands (Owner: 1210751095614476291)
    │       ├── admin_coupons.js      # View active coupons
    │       ├── admin_deliver.js      # Force manual order delivery
    │       ├── admin_give_role.js    # Manually grant customer role
    │       ├── admin_order.js        # View full order details & email
    │       ├── admin_refund.js       # Refund order via Komerza
    │       ├── admin_remove_role.js  # Manually revoke customer role
    │       ├── admin_setup_guide.js  # Interactive Komerza dashboard guide
    │       ├── admin_stats.js        # Store sales & metrics
    │       └── admin_sync.js         # Force slash command re-sync
    ├── events/
    │   ├── interactionCreate.js  # Slash command router
    │   └── ready.js              # Bot connection & presence
    ├── services/
    │   ├── storageService.js     # Persistent claim storage
    │   └── webhookServer.js      # Express server for Komerza webhooks
    └── utils/
        ├── embeds.js             # Branded Komerza embed builders
        └── permissions.js        # Owner & role authorization guards
```

---

## ⚡ Quick Start Guide

### 1. Prerequisites
- **Node.js** v18+ (tested on Node v24)
- **Discord Bot Token & Client ID** from [Discord Developer Portal](https://discord.com/developers/applications)
- **Komerza Account & Store** at [komerza.com](https://komerza.com)

### 2. Configure `.env`
Edit the `.env` file in the project root:

```env
# Discord Credentials
DISCORD_TOKEN=your_bot_token_here
CLIENT_ID=your_client_id_here
GUILD_ID=your_server_id_here   # Optional: set for instant command updates during dev

# Permissions & Roles
OWNER_ID=1210751095614476291
SUPPORT_ROLE_ID=1244316010107109446
CUSTOMER_ROLE_ID=

# Komerza Store & API Settings
KOMERZA_API_KEY=your_komerza_api_key_here
KOMERZA_STORE_ID=your_komerza_store_id_here
KOMERZA_STORE_URL=https://komerza.com

# Webhook Server Settings
ENABLE_WEBHOOK_SERVER=true
PORT=3000
KOMERZA_WEBHOOK_SECRET=your_webhook_signing_secret_here
WEBHOOK_CHANNEL_ID=your_notifications_channel_id_here
```

### 3. Deploy Slash Commands
Register the slash commands with Discord:
```powershell
npm run deploy
```

### 4. Start the Bot
```powershell
npm start
```
Or with auto-restart on changes:
```powershell
npm run dev
```

---

## 🔗 Connecting to Komerza.com

### Step 1: Discord Developer Portal Configuration
1. Go to **[Discord Developer Portal](https://discord.com/developers/applications)**.
2. Select your Application:
   - Navigate to **OAuth2** tab.
   - Under **Redirects**, click **Add Redirect** and paste this exact URL (no trailing slash):
     ```
     https://checkout.komerza.com/callback/discord
     ```
   - Click **Save Changes**.
3. Under the **Bot** tab:
   - Enable **Server Members Intent** under Privileged Gateway Intents.
   - Click **Save Changes**.

### Step 2: Role Hierarchy in Discord (Important)
1. Open your Discord server → **Server Settings** → **Roles**.
2. Locate your **Bot's role** (the role automatically given to your bot).
3. Drag the bot's role **ABOVE** the Support Role (<@&1244316010107109446>) and Customer Role.
   > *Note: Discord prevents any bot from assigning or managing roles that sit equal to or above the bot's highest role.*

### Step 3: Link in Komerza Dashboard (Custom Bot)
1. In your Komerza dashboard, go to **Discord** (`dashboard.komerza.com/discord`).
2. Click **Use Custom Bot**.
3. Enter your:
   - **Server (Guild) ID**
   - **Client ID**
   - **Client Secret**
   - **Bot Token**
4. Save the configuration. Komerza will verify connectivity with your guild.

### Step 4: Webhook Integration (Optional for Instant Logs & Auto-Roles)
1. In Komerza dashboard, go to **Developers → Webhooks**.
2. Click **Create Webhook**.
3. Enter your endpoint URL:
   ```
   http://YOUR_SERVER_IP_OR_DOMAIN:3000/webhook
   ```
4. Subscribe to events:
   - `order.completed`
   - `order.refunded`
5. Copy the **Signing Secret** and paste it into `KOMERZA_WEBHOOK_SECRET` in `.env`.
6. Set `WEBHOOK_CHANNEL_ID` in `.env` to the channel where order embeds should appear.

---

## 📜 Slash Commands Reference

### 👤 Customer & Community Commands (Everyone)
| Command | Arguments | Description |
|---|---|---|
| `/store` | *None* | View store info, description, and direct purchase link. |
| `/products` | *None* | Browse catalog, check product variants and prices with interactive selector. |
| `/stock view` | *None* | View real-time inventory and live stock across all products. |
| `/order_status` | `<order_id>` | Check the delivery status of an order safely. |
| `/claim_role` | `<order_id> <email>` | Verify a purchase and receive customer role. |
| `/uptime` | *None* | Check live status and latency of elirakeys.xyz. |
| `/ping` | *None* | Test Discord Gateway & Komerza REST API response latency. |
| `/help` | *None* | Display interactive guide with available commands based on user permissions. |

### 🛡️ Support Role Commands (Unharmful Staff Access: `1244316010107109446`)
| Command | Arguments | Description |
|---|---|---|
| `/stock send` | `[channel]` | Deploy auto-updating live stock monitor to a channel. |
| `/stock refresh` | *None* | Force immediate live sync across all stock monitors. |
| `/stock stop` | `[message_id]` | Stop monitoring live stock message in channel. |
| `/admin_order` | `<order_id>` | Inspect order details and customer status for tickets *(License keys protected from Support role)*. |

### 👑 Administrator & Owner Commands (Restricted / Harmful Actions Blocked from Support)
| Command | Arguments | Permissions | Description |
|---|---|---|---|
| `/admin_refund` | `<order_id>` | **Bot Owner Only** | Issue a financial refund for an order via Komerza API. |
| `/admin_deliver` | `<order_id>` | **Bot Owner Only** | Force manual key delivery of an order. |
| `/admin_coupons` | *None* | Admin / Owner | View active store discount codes and promotions. |
| `/admin_stats` | *None* | Admin / Owner | View store revenue analytics and order volume. |
| `/admin_give_role` | `<user>` | Admin / Owner | Manually grant Customer Role to a member. |
| `/admin_remove_role` | `<user>` | Admin / Owner | Manually revoke Customer Role from a member. |
| `/admin_sync` | `[guild_only]` | Bot Owner | Force re-sync all slash commands with Discord API. |
| `/admin_setup_guide` | *None* | Bot Owner | Display complete integration guide and secrets setup. |

---

## 🛡️ Security & Access Control
- **Three-Tier Permission System:**
  - **Public:** Community commands for customers and storefront browsing.
  - **Support Staff (`SUPPORT_ROLE_ID = 1244316010107109446`):** Access to non-harmful operational utilities (live stock monitors, ticket order lookup with protected keys). Blocked from any harmful/financial/role actions.
  - **Admin / Owner (`OWNER_ID = 1210751095614476291`):** Complete access to financial refunds, manual product delivery, coupons, and sync.
- **HMAC-SHA256 Signature Verification:** Incoming webhooks are verified with the `X-Signature` header before processing.
- **Idempotency Guard:** Webhook message IDs and claimed order IDs are tracked in `data/storage.json` to prevent duplicate processing or role claiming.
