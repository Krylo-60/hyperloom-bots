# 🚀 HyperLoom Studios — 24/7 Discord Bot Fleet

Official multi-bot high-availability infrastructure for **HyperLoom Studios** Roblox games community.

![HyperLoom Logo](HyperLoom_Master_Logo.png)

---

## 🌟 Architecture & Features

### 1. 🎁 HyperLoom Giveaways (`giveaway_bot/` — Node.js / discord.js v14)
* **Interactive Giveaways:** Slash command `/giveaway start` with real-time countdown embeds and interactive **[🎉 Enter Giveaway]** buttons.
* **Automatic Winner Selection:** Fair cryptographic winner selection with multi-winner support and `/giveaway reroll`.
* **Failover Engine:** Runs on port `34591` and monitors Python bot health.

### 2. ⚙️ HyperLoom Bot (`core_bot/` — Python / discord.py v2.7)
* **Roblox Player Lookup:** `/roblox-user username:<user>` directly pulls avatar headshots, UserIDs, and profile info from Roblox's API.
* **Reward Codes:** `/getcode` generates exclusive one-time redeem codes for in-game KC coins and speed trails!
* **Honeypot Anti-Bot Security:** Automatically kicks spammers and raid accounts who post in `❌-dont-chat-here`.
* **Server Management:** `/serverinfo`, `/announce`, `/clear`, and welcome greetings.

### 3. 🛡️ High-Availability Failover & Cloud Hosting
* **Mutual Failover:** If either bot process ever drops, the other automatically takes over commands and giveaway timers via `shared_giveaways.json`.
* **24/7 Cloud Engine:** Deployed on **Render** (`https://hyperloom-bots.onrender.com`) via `render_entrypoint.js`.
* **UptimeRobot Keep-Alive:** Pings the health endpoint every 5 minutes to prevent sleep.
* **Neon Cloud Database:** Connected to **Neon PostgreSQL 18** (`studio_users`, `studio_giveaways`, `studio_stats`).

---

## 🛠️ Slash Commands Reference

| Command | Description | Handler |
| :--- | :--- | :--- |
| `/getcode` | Generates a private exclusive in-game reward code | Primary: Python / Fallback: Node.js |
| `/giveaway start` | Hosts an automated giveaway with interactive buttons | Primary: Node.js / Fallback: Python |
| `/giveaway reroll` | Picks a new winner for an existing giveaway | Primary: Node.js |
| `/roblox-user` | Inspects any Roblox player's public profile card | Primary: Python / Fallback: Node.js |
| `/serverinfo` | Displays live community and guild stats | Both Engines |
| `/announce` | Sends an official HyperLoom Studios announcement embed | Primary: Python |
| `/clear` | Cleans up messages in moderation channels | Primary: Python |
| `/bot-status` | Real-time diagnostic check of cluster health | Both Engines |

---

## 💻 Local Running

To launch both bots locally on your PC:
```bash
# Double click:
start_all_bots.bat
```

Or run individually:
```bash
# Node.js Giveaway Bot:
start_giveaway_bot.bat

# Python Core Bot:
start_core_bot.bat
```

---

## ☁️ Environment Variables (`.env`)

```env
DISCORD_TOKEN=...          # HyperLoom Giveaways Token
CORE_TOKEN=...             # HyperLoom Bot Token
CLIENT_ID=...              # Application ID
DATABASE_URL=...           # Neon PostgreSQL 18 Connection String
UPTIMEROBOT_API_KEY=...    # UptimeRobot API Key
RENDER_API_KEY=...         # Render Cloud Key
BLOXLINK_API_KEY=...       # Bloxlink Community Verification Key
```

---

*Powered by HyperLoom Studios • Built with Node.js & Python*
