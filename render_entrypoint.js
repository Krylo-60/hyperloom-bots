const { Client: PgClient } = require('pg');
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

console.log('🚀 [HyperLoom Cloud] Initializing 24/7 Dual-Bot Fleet...');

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

    const url = new URL(req.url, `http://${req.headers.host}`);

    // GET /: Health Check Endpoint for UptimeRobot
    if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            status: 'online',
            fleet: 'HyperLoom Studios Discord Bots',
            uptime: process.uptime(),
            bots: {
                giveawayBot: giveawayClient.isReady() ? 'ONLINE' : 'CONNECTING',
                coreBot: coreClient.isReady() ? 'ONLINE' : 'CONNECTING'
            },
            timestamp: new Date().toISOString()
        }));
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

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Endpoint not found' }));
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
    giveawayClient.user.setActivity('🎁 Giveaways for HyperLoom Studios', { type: 3 });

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
    coreClient.user.setActivity('HyperLoom Studios 🛡️ 24/7 Cloud', { type: 3 });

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
if (GIVEAWAY_TOKEN) giveawayClient.login(GIVEAWAY_TOKEN).catch(e => console.error('Giveaway login error:', e.message));
if (CORE_TOKEN) coreClient.login(CORE_TOKEN).catch(e => console.error('Core login error:', e.message));
