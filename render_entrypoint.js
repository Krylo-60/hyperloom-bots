const { Client: RawPgClient } = require('pg');
class PgClient extends RawPgClient {
    constructor(opts) {
        super(opts);
        this.on('error', (err) => console.error('[PG Error]', err.message));
    }
}
const dbUrl = process.env.DATABASE_URL;
const http = require('http');
const { 
    Client, 
    GatewayIntentBits, 
    Partials, 
    SlashCommandBuilder, 
    REST, 
    Routes, 
    EmbedBuilder, 
    ActionRowBuilder, 
    ButtonBuilder, 
    ButtonStyle 
} = require('discord.js');
const ms = require('ms');

const PORT = process.env.PORT || 10000;
const GIVEAWAY_TOKEN = process.env.DISCORD_TOKEN;
const CORE_TOKEN = process.env.CORE_TOKEN;
const ADMIN_KEY = process.env.ADMIN_KEY;

console.log('🚀 [HyperLoom Cloud] Initializing 24/7 Dual-Bot Fleet...');
process.on('unhandledRejection', (err) => {
    console.error('[Unhandled Rejection]', err && err.message ? err.message : err);
});
process.on('uncaughtException', (err) => {
    console.error('[Uncaught Exception]', err && err.message ? err.message : err);
});

// ==========================================
// 1. HTTP HEALTH & ROBLOX API SERVER
// ==========================================
const server = http.createServer(async (req, res) => {
    // CORS headers for secure API communication
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }

    let url;
    try {
        url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Invalid request URL' }));
    }

    // GET /: Health Check Endpoint for UptimeRobot
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/') {
        const payload = {
            status: 'online',
            fleet: 'HyperLoom Studios Discord Bots',
            uptime: process.uptime(),
            bots: {
                giveawayBot: typeof giveawayClient !== 'undefined' && giveawayClient.isReady() ? 'ONLINE' : 'CONNECTING',
                coreBot: typeof coreClient !== 'undefined' && coreClient.isReady() ? 'ONLINE' : 'CONNECTING'
            },
            timestamp: new Date().toISOString()
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return req.method === 'HEAD' ? res.end() : res.end(JSON.stringify(payload));
    }

    // POST /api/redeem: Called by Roblox to redeem a code
    if (req.method === 'POST' && url.pathname === '/api/redeem') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            try {
                const data = JSON.parse(body || '{}');
                const { code, robloxUserId, robloxUsername } = data;

                if (!code || !robloxUserId) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Missing code or robloxUserId' }));
                }

                if (!dbUrl) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Database not connected' }));
                }

                const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
                await pg.connect();

                const codeRes = await pg.query('SELECT * FROM studio_reward_codes WHERE UPPER(code) = UPPER($1) LIMIT 1;', [code.trim()]);
                if (codeRes.rows.length === 0) {
                    await pg.end();
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Invalid code!' }));
                }

                const row = codeRes.rows[0];
                if (row.is_claimed) {
                    await pg.end();
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Code already claimed!' }));
                }

                // Mark code claimed
                await pg.query('UPDATE studio_reward_codes SET is_claimed = TRUE, claimed_by_roblox_id = $1 WHERE code = $2;', [String(robloxUserId), row.code]);

                // Update or insert into studio_users with 300 seconds (5 active online minutes) of 2x boost
                await pg.query(`
                    INSERT INTO studio_users (roblox_user_id, roblox_username, kc_balance, has_discord_tag, boost_seconds_remaining)
                    VALUES ($1, $2, $3, TRUE, 300)
                    ON CONFLICT (roblox_user_id) DO UPDATE 
                    SET kc_balance = studio_users.kc_balance + EXCLUDED.kc_balance,
                        has_discord_tag = TRUE,
                        boost_seconds_remaining = studio_users.boost_seconds_remaining + 300,
                        roblox_username = EXCLUDED.roblox_username;
                `, [String(robloxUserId), robloxUsername || 'Unknown', Number(row.reward_kc) || 500]);

                await pg.end();

                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    success: true,
                    code: row.code,
                    rewardKc: Number(row.reward_kc),
                    rewardItem: row.reward_item,
                    onlineBoostSeconds: 300,
                    hasDiscordTag: true
                }));
            } catch (err) {
                console.error('API /api/redeem error:', err);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, message: 'Server error: ' + err.message }));
            }
        });
        return;
    }

    // POST /api/sync-boost: Called by Roblox to save/load online boost countdown
    if (req.method === 'POST' && url.pathname === '/api/sync-boost') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            try {
                const data = JSON.parse(body || '{}');
                const { robloxUserId, secondsRemaining } = data;

                if (!robloxUserId) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Missing robloxUserId' }));
                }

                if (!dbUrl) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Database not configured' }));
                }

                const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
                await pg.connect();

                if (typeof secondsRemaining === 'number') {
                    // Update remaining seconds in DB
                    await pg.query('UPDATE studio_users SET boost_seconds_remaining = $1 WHERE roblox_user_id = $2;', [Math.max(0, secondsRemaining), String(robloxUserId)]);
                }

                // Fetch current user status
                const userRes = await pg.query('SELECT has_discord_tag, boost_seconds_remaining, kc_balance FROM studio_users WHERE roblox_user_id = $1 LIMIT 1;', [String(robloxUserId)]);
                await pg.end();

                if (userRes.rows.length > 0) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({
                        success: true,
                        hasDiscordTag: userRes.rows[0].has_discord_tag,
                        boostSecondsRemaining: userRes.rows[0].boost_seconds_remaining,
                        kcBalance: userRes.rows[0].kc_balance
                    }));
                } else {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({
                        success: true,
                        hasDiscordTag: false,
                        boostSecondsRemaining: 0,
                        kcBalance: 0
                    }));
                }
            } catch (err) {
                console.error('API /api/sync-boost error:', err);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, message: 'Server error' }));
            }
        });
        return;
    }

    // POST /api/link-account: Called by Roblox when player inputs /link code in-game
    if (req.method === 'POST' && url.pathname === '/api/link-account') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            try {
                const data = JSON.parse(body || '{}');
                const { code, robloxUserId, robloxUsername } = data;

                if (!code || !robloxUserId) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Missing code or robloxUserId' }));
                }

                if (!dbUrl) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Database not connected' }));
                }

                const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
                await pg.connect();

                // Look up active link code that hasn't expired
                const linkRes = await pg.query(
                    'SELECT * FROM studio_link_codes WHERE UPPER(code) = UPPER($1) AND expires_at > NOW() LIMIT 1;',
                    [code.trim()]
                );

                if (linkRes.rows.length === 0) {
                    await pg.end();
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, message: 'Invalid or expired link code!' }));
                }

                const discordId = linkRes.rows[0].discord_id;

                // Update or insert into studio_users to permanently link Discord ID to Roblox User ID
                await pg.query(`
                    INSERT INTO studio_users (roblox_user_id, roblox_username, discord_id, has_discord_tag, boost_seconds_remaining)
                    VALUES ($1, $2, $3, TRUE, 300)
                    ON CONFLICT (roblox_user_id) DO UPDATE 
                    SET discord_id = EXCLUDED.discord_id,
                        roblox_username = EXCLUDED.roblox_username,
                        has_discord_tag = TRUE,
                        boost_seconds_remaining = studio_users.boost_seconds_remaining + 300;
                `, [String(robloxUserId), robloxUsername || 'Unknown', String(discordId)]);

                // Consume the code so it cannot be used again
                await pg.query('DELETE FROM studio_link_codes WHERE UPPER(code) = UPPER($1);', [code.trim()]);
                await pg.end();

                // Auto-assign Verified Member role in Discord & update nickname
                try {
                    const guild = coreClient.guilds.cache.get('1546229086274457610');
                    if (guild) {
                        const member = await guild.members.fetch(discordId).catch(() => null);
                        if (member) {
                            // Find or create 'Verified Member' role
                            let verifiedRole = guild.roles.cache.find(r => r.name.toLowerCase().includes('verified'));
                            if (!verifiedRole) {
                                verifiedRole = await guild.roles.create({
                                    name: '✅ Verified Member',
                                    color: 0x00FFCC,
                                    reason: 'Auto-created for verified Roblox players'
                                }).catch(() => null);
                            }
                            if (verifiedRole && !member.roles.cache.has(verifiedRole.id)) {
                                await member.roles.add(verifiedRole).catch(() => {});
                            }
                            // Try to update nickname to Roblox username
                            if (!member.permissions.has('Administrator')) {
                                await member.setNickname(`${robloxUsername}`).catch(() => {});
                            }
                            // Send confirmation DM if possible
                            await member.send(`🎉 **[HyperLoom Link]** Successfully linked your Discord to Roblox account **${robloxUsername}**! You now have the in-game **[💬 DISCORD MEMBER]** tag and active boosts!`).catch(() => {});
                        }
                    }
                } catch (discordErr) {
                    console.error('Discord role update error:', discordErr.message);
                }

                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    success: true,
                    discordId: discordId,
                    robloxUsername: robloxUsername,
                    onlineBoostSeconds: 300,
                    hasDiscordTag: true
                }));
            } catch (err) {
                console.error('API /api/link-account error:', err);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, message: 'Server error: ' + err.message }));
            }
        });
        return;
    }

    // ==========================================
    // PRIVATE CREATOR DASHBOARD: GET /admin
    // ==========================================
    if (req.method === 'GET' && url.pathname === '/admin') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>HyperLoom Studios • Creator Dashboard</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;800&family=JetBrains+Mono:wght@400;700&display=swap" rel="stylesheet">
    <style>
        :root {
            --bg: #090B10;
            --card: rgba(18, 22, 34, 0.75);
            --card-border: rgba(0, 255, 204, 0.15);
            --neon-cyan: #00FFCC;
            --neon-pink: #FF007F;
            --neon-green: #00FF88;
            --text-main: #FFFFFF;
            --text-muted: #8E99B0;
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            font-family: 'Outfit', sans-serif;
            background: radial-gradient(circle at top right, #111a2e, var(--bg) 65%);
            color: var(--text-main);
            min-height: 100vh;
            padding: 24px;
        }
        .container { max-width: 1200px; margin: 0 auto; }
        header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 20px 28px;
            background: var(--card);
            border: 1px solid var(--card-border);
            border-radius: 18px;
            backdrop-filter: blur(12px);
            margin-bottom: 24px;
            box-shadow: 0 10px 30px rgba(0,0,0,0.5);
        }
        .logo-wrap { display: flex; align-items: center; gap: 16px; }
        .logo-badge {
            width: 44px; height: 44px;
            background: linear-gradient(135deg, var(--neon-cyan), var(--neon-pink));
            border-radius: 12px;
            display: flex; align-items: center; justify-content: center;
            font-size: 22px; font-weight: 800; color: #000;
        }
        h1 { font-size: 22px; font-weight: 800; letter-spacing: 0.5px; }
        .creator-tag {
            background: rgba(0, 255, 204, 0.12);
            border: 1px solid var(--neon-cyan);
            color: var(--neon-cyan);
            padding: 6px 14px;
            border-radius: 30px;
            font-size: 13px;
            font-weight: 600;
        }
        .grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
            gap: 20px;
            margin-bottom: 24px;
        }
        .card {
            background: var(--card);
            border: 1px solid var(--card-border);
            border-radius: 16px;
            padding: 24px;
            backdrop-filter: blur(10px);
            position: relative;
            overflow: hidden;
        }
        .card::before {
            content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
            background: linear-gradient(90deg, var(--neon-cyan), transparent);
        }
        .stat-label { color: var(--text-muted); font-size: 13px; font-weight: 600; text-transform: uppercase; margin-bottom: 8px; }
        .stat-val { font-size: 32px; font-weight: 800; color: var(--text-main); font-family: 'JetBrains Mono', monospace; }
        .btn {
            background: linear-gradient(135deg, var(--neon-cyan), #00A2FF);
            color: #000; font-weight: 700; border: none; padding: 12px 20px;
            border-radius: 10px; cursor: pointer; font-size: 14px;
            transition: all 0.2s ease;
        }
        .btn:hover { transform: translateY(-2px); box-shadow: 0 6px 20px rgba(0,255,204,0.35); }
        .btn-danger {
            background: linear-gradient(135deg, var(--neon-pink), #FF4D4D);
            color: #fff;
        }
        .btn-danger:hover { box-shadow: 0 6px 20px rgba(255,0,127,0.4); }
        .panel {
            background: var(--card);
            border: 1px solid var(--card-border);
            border-radius: 18px;
            padding: 24px;
            margin-bottom: 24px;
        }
        .panel-title { font-size: 18px; font-weight: 700; margin-bottom: 16px; display: flex; align-items: center; gap: 10px; }
        table { width: 100%; border-collapse: collapse; margin-top: 12px; }
        th, td { text-align: left; padding: 12px 16px; font-size: 14px; border-bottom: 1px solid rgba(255,255,255,0.06); }
        th { color: var(--text-muted); font-weight: 600; text-transform: uppercase; font-size: 12px; }
        .tag-member { background: rgba(0,255,204,0.15); color: var(--neon-cyan); padding: 4px 8px; border-radius: 6px; font-weight: 600; font-size: 11px; }
        .tag-owner { background: linear-gradient(135deg, rgba(255,215,0,0.25), rgba(255,0,127,0.25)); color: #FFD700; border: 1px solid #FFD700; padding: 4px 10px; border-radius: 6px; font-weight: 800; font-size: 11px; box-shadow: 0 0 10px rgba(255,215,0,0.3); }
        .tag-dev { background: rgba(0,162,255,0.2); color: #00A2FF; border: 1px solid #00A2FF; padding: 4px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; }
        input, select {
            background: #0e1320; border: 1px solid rgba(255,255,255,0.15);
            color: #fff; padding: 10px 14px; border-radius: 8px; font-size: 14px; width: 100%;
            margin-bottom: 12px; font-family: inherit;
        }
        .flex-row { display: flex; gap: 12px; align-items: center; }
        #auth-overlay {
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(9, 11, 16, 0.95); backdrop-filter: blur(20px);
            display: flex; align-items: center; justify-content: center; z-index: 9999;
        }
        .auth-box {
            background: #121622; border: 1px solid var(--neon-cyan); border-radius: 20px;
            padding: 36px; width: 380px; text-align: center; box-shadow: 0 10px 40px rgba(0,255,204,0.25);
        }
    </style>
</head>
<body>
    <div id="auth-overlay">
        <div class="auth-box">
            <div class="logo-badge" style="margin: 0 auto 16px auto;">👑</div>
            <h2 style="margin-bottom: 8px; font-weight: 800;">Creator Access Only</h2>
            <p style="color: var(--text-muted); font-size: 13px; margin-bottom: 20px;">Welcome back, Krylo_BloxMC. Enter your Master Key to unlock.</p>
            <input type="password" id="auth-pass" placeholder="Enter Password" style="text-align: center; font-size: 18px; letter-spacing: 4px;" onkeydown="if(event.key==='Enter') verifyPass()">
            <button class="btn" style="width: 100%;" onclick="verifyPass()">UNLOCK CONSOLE</button>
            <div id="auth-err" style="color: #FF4D4D; font-size: 13px; margin-top: 12px; display: none;">❌ Invalid Password!</div>
        </div>
    </div>

    <div class="container" id="dashboard-content" style="filter: blur(10px); pointer-events: none;">
        <header>
            <div class="logo-wrap">
                <div class="logo-badge">HL</div>
                <div>
                    <h1>HyperLoom Studios • Master Console</h1>
                    <p style="color: var(--text-muted); font-size: 13px;">Creator Control Engine v2.0 • 24/7 Cloud</p>
                </div>
            </div>
            <div class="creator-tag">👑 Creator: Krylo_BloxMC</div>
        </header>

        <div class="grid">
            <div class="card">
                <div class="stat-label">Total Verified Players</div>
                <div class="stat-val" id="stat-players">Loading...</div>
            </div>
            <div class="card">
                <div class="stat-label">Total KC in Circulation</div>
                <div class="stat-val" id="stat-kc">Loading...</div>
            </div>
            <div class="card">
                <div class="stat-label">Active Reward Codes</div>
                <div class="stat-val" id="stat-codes">Loading...</div>
            </div>
            <div class="card">
                <div class="stat-label">Cloud Bot Status</div>
                <div class="stat-val" style="color: var(--neon-green); font-size: 24px;">● ONLINE (24/7)</div>
            </div>
        </div>

        <div class="panel" style="border: 1px solid var(--neon-pink);">
            <div class="panel-title" style="color: var(--neon-pink);">🔥 Admin Abuse Live Trigger</div>
            <p style="color: var(--text-muted); font-size: 14px; margin-bottom: 16px;">
                Trigger global Admin Abuse across all active Roblox game servers instantly without kicking a single player!
            </p>
            <div class="flex-row">
                <select id="abuse-mult" style="max-width: 180px; margin-bottom: 0;">
                    <option value="2">2x KC Multiplier</option>
                    <option value="3" selected>3x KC Multiplier (Standard)</option>
                    <option value="5">5x KC Frenzy (Super)</option>
                </select>
                <select id="abuse-time" style="max-width: 180px; margin-bottom: 0;">
                    <option value="300">5 Minutes</option>
                    <option value="900" selected>15 Minutes</option>
                    <option value="1800">30 Minutes</option>
                </select>
                <button class="btn btn-danger" onclick="triggerAdminAbuse()">🚀 LAUNCH ADMIN ABUSE</button>
            </div>
            <div id="abuse-msg" style="margin-top: 12px; font-weight: 600;"></div>
        </div>

        <div class="panel">
            <div class="panel-title">👥 Verified Players & Studio Members</div>
            <table>
                <thead>
                    <tr>
                        <th>Roblox Username</th>
                        <th>User ID</th>
                        <th>Discord ID</th>
                        <th>KC Balance</th>
                        <th>Online Boost</th>
                        <th>Tag</th>
                    </tr>
                </thead>
                <tbody id="players-table">
                    <tr><td colspan="6" style="text-align: center; color: var(--text-muted);">Loading live player database...</td></tr>
                </tbody>
            </table>
        </div>

        <div class="panel">
            <div class="panel-title">🎟️ Create Reward Code</div>
            <div class="flex-row" style="margin-bottom: 16px;">
                <input type="text" id="new-code" placeholder="Code Name (e.g. VIP-BOOST-500)" style="margin-bottom: 0;">
                <input type="number" id="new-kc" placeholder="KC Reward (e.g. 500)" style="margin-bottom: 0; max-width: 160px;">
                <input type="text" id="new-item" placeholder="Reward Item (e.g. Golden Trail)" style="margin-bottom: 0;">
                <button class="btn" onclick="createCode()">+ Add Code</button>
            </div>
            <table>
                <thead>
                    <tr>
                        <th>Code</th>
                        <th>KC Amount</th>
                        <th>Reward Item</th>
                        <th>Claimed Status</th>
                    </tr>
                </thead>
                <tbody id="codes-table">
                    <tr><td colspan="4" style="text-align: center; color: var(--text-muted);">Loading codes...</td></tr>
                </tbody>
            </table>
        </div>
    </div>

    <script>
        let adminKey = localStorage.getItem('hl_admin_key') || '';

     let statsInterval = null;
             function unlockDashboard() { document.getElementById('auth-overlay').style.display = 'none'; document.getElementById('dashboard-content').style.filter = 'none'; document.getElementById('dashboard-content').style.pointerEvents = 'auto'; if (!statsInterval) { statsInterval = setInterval(loadStats, 10000); } }
             async function verifyPass() { const val = document.getElementById('auth-pass').value.trim(); const errEl = document.getElementById('auth-err'); errEl.style.display = 'none'; if (!val) { errEl.style.display = 'block'; return; } try { const res = await fetch('/api/admin/stats', { headers: { 'Authorization': 'Bearer ' + val } }); if (!res.ok) { errEl.style.display = 'block'; return; } adminKey = val; localStorage.setItem('hl_admin_key', val); unlockDashboard(); loadStats(); } catch (e) { errEl.style.display = 'block'; } }
             if (adminKey) { fetch('/api/admin/stats', { headers: { 'Authorization': 'Bearer ' + adminKey } }).then(res => { if (res.ok) { unlockDashboard(); loadStats(); } else { localStorage.removeItem('hl_admin_key'); adminKey = ''; } }).catch(() => {}); }
             

        async function loadStats() {
            try {
                const res = await fetch('/api/admin/stats', {
                    headers: { 'Authorization': 'Bearer ' + adminKey }
                });
                const data = await res.json();
                if (data.success) {
                    document.getElementById('stat-players').innerText = data.totalUsers;
                    document.getElementById('stat-kc').innerText = Number(data.totalKc).toLocaleString() + ' KC';
                    document.getElementById('stat-codes').innerText = data.totalCodes;

                    // Populate players directly from Database
                    const pt = document.getElementById('players-table');
                    pt.innerHTML = data.users.map(u => {
                        const role = (u.studio_role || 'MEMBER').toUpperCase();
                        let tagHtml = '<span class="tag-member">STANDARD</span>';
                        let isOwner = false;

                        if (role === 'OWNER') {
                            isOwner = true;
                            tagHtml = '<span class="tag-owner">👑 STUDIO CREATOR</span>';
                        } else if (role === 'LEAD_DEV' || role === 'DEV') {
                            tagHtml = '<span class="tag-dev">🛠️ LEAD DEVELOPER</span>';
                        } else if (u.has_discord_tag) {
                            tagHtml = '<span class="tag-member">💬 DISCORD MEMBER</span>';
                        }

                        return \`
                        <tr>
                            <td style="font-weight: 700; color: \${isOwner ? '#FFD700' : 'var(--neon-cyan)'};">\${u.roblox_username || 'Unknown'}</td>
                            <td>\${u.roblox_user_id || 'N/A'}</td>
                            <td><span style="font-family: monospace;">\${u.discord_id || 'N/A'}</span></td>
                            <td style="font-weight: 700; color: #FFD700;">\${Number(u.kc_balance || 0).toLocaleString()} KC</td>
                            <td>\${isOwner ? '∞ PERMANENT' : Math.floor((u.boost_seconds_remaining || 0) / 60) + 'm ' + ((u.boost_seconds_remaining || 0) % 60) + 's'}</td>
                            <td>\${tagHtml}</td>
                        </tr>
                        \`;
                    }).join('');

                    // Populate codes
                    const ct = document.getElementById('codes-table');
                    ct.innerHTML = data.codes.map(c => \`
                        <tr>
                            <td style="font-family: monospace; font-weight: 700; color: var(--neon-cyan);">\${c.code}</td>
                            <td style="font-weight: 700;">+\${Number(c.reward_kc).toLocaleString()} KC</td>
                            <td>\${c.reward_item || 'None'}</td>
                            <td>\${c.is_claimed ? '<span style="color: #FF4D4D;">Claimed</span>' : '<span style="color: var(--neon-green);">Active</span>'}</td>
                        </tr>
                    \`).join('');
                }
            } catch (err) {
                console.error(err);
            }
        }

        async function triggerAdminAbuse() {
            const mult = document.getElementById('abuse-mult').value;
            const duration = document.getElementById('abuse-time').value;
            const msgEl = document.getElementById('abuse-msg');
            msgEl.innerText = '⚡ Broadcasting Admin Abuse to all Roblox servers...';
            msgEl.style.color = 'var(--neon-cyan)';

            const res = await fetch('/api/admin/trigger-abuse', {
                method: 'POST',
                headers: { 
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + adminKey
                },
                body: JSON.stringify({ multiplier: mult, durationSeconds: duration })
            });
            const data = await res.json();
            if (data.success) {
                msgEl.innerText = '🔥 ADMIN ABUSE ACTIVE! ' + mult + 'x KC Multiplier live across servers for ' + (duration / 60) + ' minutes!';
                msgEl.style.color = 'var(--neon-green)';
            }
        }

        async function createCode() {
            const code = document.getElementById('new-code').value.trim();
            const kc = document.getElementById('new-kc').value.trim() || 500;
            const item = document.getElementById('new-item').value.trim() || 'Exclusive Item';
            if (!code) return alert('Enter a code name!');

            await fetch('/api/admin/create-code', {
                method: 'POST',
                headers: { 
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + adminKey
                },
                body: JSON.stringify({ code, rewardKc: kc, rewardItem: item })
            });

            document.getElementById('new-code').value = '';
            loadStats();
        }
    </script>
</body>
</html>
        `);
    }

    // Helper: Verify ADMIN_KEY from environment for Admin APIs
    const checkAuth = (req, res) => { if (!ADMIN_KEY) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Server misconfigured: ADMIN_KEY not set' })); return false; } const auth = req.headers['authorization'] || ''; if (auth !== 'Bearer ' + ADMIN_KEY) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized: Invalid Creator Key' })); return false; } return true; };

    // API: GET /api/admin/stats
    if (req.method === 'GET' && url.pathname === '/api/admin/stats') {
        if (!checkAuth(req, res)) return;
        try {
            if (!dbUrl) throw new Error('Database not configured');
            const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
            await pg.connect();

            const usersRes = await pg.query('SELECT roblox_user_id, roblox_username, discord_id, kc_balance, has_discord_tag, boost_seconds_remaining, studio_role FROM studio_users ORDER BY created_at DESC LIMIT 50;');
            const codesRes = await pg.query('SELECT code, reward_kc, reward_item, is_claimed FROM studio_reward_codes ORDER BY created_at DESC LIMIT 50;');
            const kcSumRes = await pg.query('SELECT COALESCE(SUM(kc_balance), 0) as total_kc FROM studio_users;');
            await pg.end();

            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
                success: true,
                totalUsers: usersRes.rows.length,
                totalCodes: codesRes.rows.length,
                totalKc: kcSumRes.rows[0].total_kc,
                users: usersRes.rows,
                codes: codesRes.rows
            }));
        } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, message: err.message }));
        }
    }

    // API: POST /api/admin/create-code
    if (req.method === 'POST' && url.pathname === '/api/admin/create-code') {
        if (!checkAuth(req, res)) return;
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            try {
                const data = JSON.parse(body || '{}');
                const { code, rewardKc, rewardItem } = data;
                if (!code) throw new Error('Missing code');

                const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
                await pg.connect();
                await pg.query(
                    'INSERT INTO studio_reward_codes (code, reward_kc, reward_item) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING;',
                    [code.toUpperCase().trim(), Number(rewardKc) || 500, rewardItem || 'Exclusive Item']
                );
                await pg.end();

                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: true }));
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, message: err.message }));
            }
        });
        return;
    }

    // API: POST /api/admin/trigger-abuse
    if (req.method === 'POST' && url.pathname === '/api/admin/trigger-abuse') {
        if (!checkAuth(req, res)) return;
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            try {
                const data = JSON.parse(body || '{}');
                const { multiplier, durationSeconds } = data;

                const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
                await pg.connect();
                await pg.query(`
                    INSERT INTO studio_stats (stat_key, stat_value, updated_at) 
                    VALUES ('admin_abuse', $1, NOW())
                    ON CONFLICT (stat_key) DO UPDATE SET stat_value = EXCLUDED.stat_value, updated_at = NOW();
                `, [JSON.stringify({
                    active: true,
                    multiplier: Number(multiplier) || 3,
                    durationSeconds: Number(durationSeconds) || 900,
                    startedAt: Date.now()
                })]);
                await pg.end();

                // Send Discord announcement
                try {
                    const guild = coreClient.guilds.cache.get('1546229086274457610');
                    if (guild) {
                        const announceCh = guild.channels.cache.find(c => c.name.includes('announcements'));
                        if (announceCh) {
                            const embed = new EmbedBuilder()
                                .setTitle('🚨 STUDIO CREATOR ADMIN ABUSE COMMENCED!')
                                .setDescription(`👑 **Krylo_BloxMC** initiated a Studio-Wide Admin Abuse Event!\n\n**Multipliers:** \`${multiplier}x KC DROPS\`\n**Duration:** \`${Math.floor(durationSeconds/60)} Minutes\`\n**Servers:** ALL LIVE ROBLOX SERVERS\n\n*Join our game right now to catch the frenzy!*`)
                                .setColor(0xFF007F)
                                .setFooter({ text: 'HyperLoom Live Event Engine' });
                            await announceCh.send({ content: '@everyone', embeds: [embed] });
                        }
                    }
                } catch (dErr) {
                    console.error('Discord announcement error on abuse:', dErr.message);
                }

                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: true }));
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, message: err.message }));
            }
        });
        return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Endpoint not found' }));
});
server.on('error', (err) => {
    console.error('[HTTP Server Error]', err.message);
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Health Server & API] Listening on port ${PORT} (24/7 Cloud Ready)`);
});

// ==========================================
// 2. BOT #1: HYPERLOOM GIVEAWAYS
// ==========================================
const giveawayClient = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers
    ],
    partials: [Partials.Message, Partials.Channel]
});

const activeGiveaways = new Map();

const giveawayCommands = [
    new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('HyperLoom Giveaway Management')
        .addSubcommand(sub =>
            sub.setName('start')
                .setDescription('Start a new giveaway')
                .addStringOption(opt => opt.setName('duration').setDescription('E.g. 10m, 1h, 1d').setRequired(true))
                .addIntegerOption(opt => opt.setName('winners').setDescription('Number of winners').setRequired(true))
                .addStringOption(opt => opt.setName('prize').setDescription('Prize to give away').setRequired(true))
                .addChannelOption(opt => opt.setName('channel').setDescription('Channel to host giveaway').setRequired(false))
        )
        .addSubcommand(sub =>
            sub.setName('reroll')
                .setDescription('Reroll a winner for a giveaway')
                .addStringOption(opt => opt.setName('message_id').setDescription('ID of giveaway message').setRequired(true))
        )
].map(c => c.toJSON());

giveawayClient.once('ready', async () => {
    console.log(`🎁 [HyperLoom Giveaways] ONLINE as ${giveawayClient.user.tag}!`);
    giveawayClient.user.setActivity('+1 HyperspeedRobot Escape 🎁', { type: 0 });

    try {
        const rest = new REST({ version: '10' }).setToken(GIVEAWAY_TOKEN);
        await rest.put(Routes.applicationGuildCommands(giveawayClient.user.id, '1546229086274457610'), { body: giveawayCommands });
        console.log('🎁 [HyperLoom Giveaways] Commands synced.');
    } catch (e) {
        console.error('Giveaway command sync error:', e.message);
    }
});

giveawayClient.on('interactionCreate', async interaction => {
    if (interaction.isChatInputCommand() && interaction.commandName === 'giveaway') {
        const sub = interaction.options.getSubcommand();
        if (sub === 'start') {
            const durationStr = interaction.options.getString('duration');
            const winnerCount = interaction.options.getInteger('winners');
            const prize = interaction.options.getString('prize');
            const targetChannel = interaction.options.getChannel('channel') || interaction.channel;

            const durationMs = ms(durationStr);
            if (!durationMs || durationMs < 5000) {
                return interaction.reply({ content: '❌ Invalid duration (e.g. 30s, 5m, 1h, 1d).', ephemeral: true });
            }

            const endTime = Math.floor((Date.now() + durationMs) / 1000);
            const embed = new EmbedBuilder()
                .setTitle(`🎉 GIVEAWAY: ${prize}`)
                .setDescription(`Click below to enter!\n\n**Hosted by:** ${interaction.user}\n**Winners:** \`${winnerCount}\`\n**Ends:** <t:${endTime}:R>\n**Entries:** \`0\``)
                .setColor(0x00FF99)
                .setFooter({ text: 'HyperLoom 24/7 Cloud Giveaways' });

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('g_enter').setLabel('🎉 Enter Giveaway (0)').setStyle(ButtonStyle.Success)
            );

            const msg = await targetChannel.send({ embeds: [embed], components: [row] });
            const gData = { id: msg.id, channelId: targetChannel.id, prize, winnerCount, endTime: Date.now() + durationMs, hostId: interaction.user.id, entries: new Set() };
            activeGiveaways.set(msg.id, gData);

            await interaction.reply({ content: `✅ Giveaway started in ${targetChannel}!`, ephemeral: true });
            setTimeout(() => finishGiveaway(msg.id), durationMs);
        }
    }

    if (interaction.isButton() && interaction.customId === 'g_enter') {
        const g = activeGiveaways.get(interaction.message.id);
        if (!g) return interaction.reply({ content: '❌ Giveaway ended.', ephemeral: true });
        const uid = interaction.user.id;
        if (g.entries.has(uid)) {
            g.entries.delete(uid);
            await updateGMsg(interaction.message, g);
            return interaction.reply({ content: '🚪 You left the giveaway.', ephemeral: true });
        } else {
            g.entries.add(uid);
            await updateGMsg(interaction.message, g);
            return interaction.reply({ content: '🎟️ You entered! Good luck!', ephemeral: true });
        }
    }
});

async function updateGMsg(msg, g) {
    const count = g.entries.size;
    const end = Math.floor(g.endTime / 1000);
    const emb = EmbedBuilder.from(msg.embeds[0])
        .setDescription(`Click below to enter!\n\n**Hosted by:** <@${g.hostId}>\n**Winners:** \`${g.winnerCount}\`\n**Ends:** <t:${end}:R>\n**Entries:** \`${count}\``);
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('g_enter').setLabel(`🎉 Enter Giveaway (${count})`).setStyle(ButtonStyle.Success)
    );
    await msg.edit({ embeds: [emb], components: [row] }).catch(() => {});
}

async function finishGiveaway(id) {
    const g = activeGiveaways.get(id);
    if (!g) return;
    const ch = giveawayClient.channels.cache.get(g.channelId);
    if (!ch) return;
    try {
        const msg = await ch.messages.fetch(id);
        const entries = Array.from(g.entries);
        if (entries.length === 0) {
            const ended = EmbedBuilder.from(msg.embeds[0]).setTitle(`🎉 GIVEAWAY ENDED: ${g.prize}`).setDescription(`**Winner:** No entries.`).setColor(0x808080);
            return msg.edit({ embeds: [ended], components: [] });
        }
        const winners = [];
        const pool = [...entries];
        for (let i = 0; i < Math.min(g.winnerCount, pool.length); i++) {
            winners.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
        }
        const mentions = winners.map(w => `<@${w}>`).join(', ');
        const ended = EmbedBuilder.from(msg.embeds[0])
            .setTitle(`🎉 GIVEAWAY ENDED: ${g.prize}`)
            .setDescription(`**Winner(s):** ${mentions}\n**Hosted by:** <@${g.hostId}>\n**Total Entries:** \`${entries.length}\``)
            .setColor(0xFFD700);
        await msg.edit({ embeds: [ended], components: [] });
        ch.send(`🎊 Congratulations ${mentions}! You won **${g.prize}**! 🎁`);
    } catch (e) {
        console.error('Error ending giveaway:', e.message);
    }
}

// ==========================================
// 3. BOT #2: HYPERLOOM BOT (CORE & SECURITY)
// ==========================================
const coreClient = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent
    ],
    partials: [Partials.Message, Partials.Channel]
});

const coreCommands = [
    new SlashCommandBuilder().setName('link').setDescription('Link your Discord account to your Roblox avatar!'),
    new SlashCommandBuilder().setName('getcode').setDescription('Generate your exclusive in-game reward code!'),
    new SlashCommandBuilder().setName('serverinfo').setDescription('View HyperLoom Studios Discord statistics'),
    new SlashCommandBuilder().setName('roblox-user').setDescription('Lookup a Roblox player public profile')
        .addStringOption(o => o.setName('username').setDescription('Roblox username').setRequired(true)),
    new SlashCommandBuilder().setName('announce').setDescription('Post official studio announcement')
        .addStringOption(o => o.setName('title').setDescription('Headline').setRequired(true))
        .addStringOption(o => o.setName('message').setDescription('Message').setRequired(true)),
    new SlashCommandBuilder().setName('clear').setDescription('Purge messages')
        .addIntegerOption(o => o.setName('amount').setDescription('1-100').setRequired(true))
].map(c => c.toJSON());

coreClient.once('ready', async () => {
    console.log(`⚙️ [HyperLoom Bot] ONLINE as ${coreClient.user.tag}!`);
    coreClient.user.setActivity('+1 HyperspeedRobot Escape 🤖', { type: 0 });

    try {
        const rest = new REST({ version: '10' }).setToken(CORE_TOKEN);
        await rest.put(Routes.applicationGuildCommands(coreClient.user.id, '1546229086274457610'), { body: coreCommands });
        console.log('⚙️ [HyperLoom Bot] Commands synced.');
    } catch (e) {
        console.error('Core command sync error:', e.message);
    }
});

// Honeypot Trap
coreClient.on('messageCreate', async message => {
    if (message.author.bot) return;
    if (message.channel.name === '❌-dont-chat-here') {
        try {
            await message.delete();
            const member = message.member;
            if (member && !member.permissions.has('Administrator')) {
                await member.kick('Triggered Honeypot Bot Trap');
                console.log(`🚨 [HONEYPOT TRAP] Kicked spammer: ${message.author.tag}`);
            }
        } catch (err) {
            console.error('[Honeypot Error]:', err.message);
        }
    }
});

// Slash command handlers
coreClient.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === 'link') {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let code = 'HL-';
        for (let i = 0; i < 4; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));

        try {
            if (dbUrl) {
                const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
                await pg.connect();
                // Check if user already has a linked Roblox account
                const userCheck = await pg.query('SELECT roblox_username FROM studio_users WHERE discord_id = $1 LIMIT 1;', [interaction.user.id]);
                if (userCheck.rows.length > 0 && userCheck.rows[0].roblox_username) {
                    await pg.end();
                    const embed = new EmbedBuilder()
                        .setTitle('✅ ALREADY LINKED')
                        .setDescription(`Your Discord is already linked to Roblox user **${userCheck.rows[0].roblox_username}**!\n\nYou have the in-game **[💬 DISCORD MEMBER]** tag active!`)
                        .setColor(0x00FFCC);
                    return interaction.reply({ embeds: [embed], ephemeral: true });
                }

                // Delete old pending codes for this user
                await pg.query('DELETE FROM studio_link_codes WHERE discord_id = $1;', [interaction.user.id]);
                // Insert new 15-min code
                await pg.query(
                    'INSERT INTO studio_link_codes (code, discord_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'15 minutes\');',
                    [code, interaction.user.id]
                );
                await pg.end();
            }
        } catch (dbErr) {
            console.error('DB error on /link:', dbErr.message);
        }

        const embed = new EmbedBuilder()
            .setTitle('🔗 LINK YOUR ROBLOX ACCOUNT')
            .setDescription(`Here is your temporary link code:\n\n# \`${code}\`\n\n**How to verify:**\n1. Open our upcoming game on Roblox\n2. Click on **🔗 Link Discord** in the game menu\n3. Enter \`${code}\` and press **Confirm**!\n\n**🎁 Instant Rewards:**\n• **[💬 DISCORD MEMBER]** In-Game Overhead Tag\n• **+10% KC Multiplier** Permanent Boost\n• **5 Minutes 2x Active Boost Frenzy**\n• Verified Member Role in Discord\n\n*Code expires in 15 minutes*`)
            .setColor(0x00FF99)
            .setFooter({ text: 'HyperLoom Secure Link Engine • HyperLoom Studios' });

        return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    if (interaction.commandName === 'getcode') {
        let code = '';
        let rewardKc = 500;
        let rewardItem = 'Speed Trail';

        try {
            if (dbUrl) {
                const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
                await pg.connect();
                // Check if user already has an assigned code
                const existing = await pg.query('SELECT code, reward_kc, reward_item FROM studio_reward_codes WHERE discord_user_id = $1 LIMIT 1;', [interaction.user.id]);
                if (existing.rows.length > 0) {
                    code = existing.rows[0].code;
                    rewardKc = existing.rows[0].reward_kc;
                    rewardItem = existing.rows[0].reward_item;
                } else {
                    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
                    let suffix = '';
                    for (let i = 0; i < 6; i++) suffix += chars.charAt(Math.floor(Math.random() * chars.length));
                    code = `HYPER-${suffix}`;
                    await pg.query('INSERT INTO studio_reward_codes (code, reward_kc, reward_item, discord_user_id) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING;', [code, rewardKc, rewardItem, interaction.user.id]);
                }
                await pg.end();
            }
        } catch (dbErr) {
            console.error('DB error on /getcode:', dbErr.message);
        }

        if (!code) {
            const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
            let suffix = '';
            for (let i = 0; i < 6; i++) suffix += chars.charAt(Math.floor(Math.random() * chars.length));
            code = `HYPER-${suffix}`;
        }

        const embed = new EmbedBuilder()
            .setTitle('💻 YOUR EXCLUSIVE REWARD CODE')
            .setDescription(`Here is your unique Discord Member in-game code:\n\n### \`${code}\`\n\n**How to redeem:**\n1. Open our upcoming game on Roblox\n2. Click on **Rewards ➔ Server Code**\n3. Paste \`${code}\` to claim **+${rewardKc} KC & ${rewardItem}**! 🎁\n\n*Verified in HyperLoom Cloud Database*`)
            .setColor(0x00FFCC)
            .setFooter({ text: 'One-time use per player • HyperLoom Studios' });

        return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    if (interaction.commandName === 'roblox-user') {
        const username = interaction.options.getString('username');
        await interaction.deferReply();
        try {
            const res = await fetch('https://users.roblox.com/v1/usernames/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ usernames: [username], excludeBannedUsers: false })
            });
            const data = await res.json();
            if (!data.data || data.data.length === 0) return interaction.followup(`❌ User \`${username}\` not found on Roblox.`);
            const user = data.data[0];

            const thumbRes = await fetch(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${user.id}&size=150x150&format=Png&isCircular=false`);
            const thumbData = await thumbRes.json();
            const avatar = thumbData.data?.[0]?.imageUrl || '';

            const embed = new EmbedBuilder()
                .setTitle(`👤 Roblox Profile: ${user.displayName} (@${user.name})`)
                .setURL(`https://www.roblox.com/users/${user.id}/profile`)
                .setColor(0x00A2FF)
                .addFields(
                    { name: 'User ID', value: `\`${user.id}\``, inline: true },
                    { name: 'Username', value: `\`${user.name}\``, inline: true },
                    { name: 'Display Name', value: `\`${user.displayName}\``, inline: true }
                )
                .setFooter({ text: 'HyperLoom 24/7 Cloud Verification' });
            if (avatar) embed.setThumbnail(avatar);
            await interaction.followup({ embeds: [embed] });
        } catch (e) {
            interaction.followup(`❌ Error: ${e.message}`);
        }
    }

    if (interaction.commandName === 'serverinfo') {
        const g = interaction.guild;
        const embed = new EmbedBuilder()
            .setTitle(`🌐 ${g.name} Statistics`)
            .setColor(0x5865F2)
            .addFields(
                { name: '👑 Owner', value: `<@${g.ownerId}>`, inline: true },
                { name: '👥 Members', value: `${g.memberCount}`, inline: true },
                { name: '💬 Channels', value: `${g.channels.cache.size}`, inline: true }
            )
            .setFooter({ text: 'HyperLoom Studios Cloud Engine' });
        return interaction.reply({ embeds: [embed] });
    }

    if (interaction.commandName === 'announce') {
        const title = interaction.options.getString('title');
        const msg = interaction.options.getString('message');
        const embed = new EmbedBuilder().setTitle(`📢 ${title}`).setDescription(msg).setColor(0xFEE75C).setFooter({ text: 'HyperLoom Studios' });
        await interaction.channel.send({ embeds: [embed] });
        return interaction.reply({ content: '✅ Announcement posted!', ephemeral: true });
    }

    if (interaction.commandName === 'clear') {
        const amt = interaction.options.getInteger('amount');
        const deleted = await interaction.channel.purge(amt);
        return interaction.reply({ content: `🧹 Cleared ${deleted.size} messages.`, ephemeral: true });
    }
});

// ==========================================
// 4. LAUNCH BOTH BOTS
// ==========================================
giveawayClient.on('error', (err) => console.error('[Giveaway Client Error]', err.message));
coreClient.on('error', (err) => console.error('[Core Client Error]', err.message));
if (GIVEAWAY_TOKEN) giveawayClient.login(GIVEAWAY_TOKEN).catch(e => console.error('Giveaway login error:', e.message));
if (CORE_TOKEN) coreClient.login(CORE_TOKEN).catch(e => console.error('Core login error:', e.message));
