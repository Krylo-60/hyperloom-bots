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
const fs = require('fs');
const path = require('path');
const http = require('http');
require('dotenv').config();

const SHARED_DB_PATH = path.resolve(__dirname, '../shared_giveaways.json');
const HEARTBEAT_PORT = 34591;
const PYTHON_PORT = 34592;

let pythonIsAlive = true;

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers
    ],
    partials: [Partials.Message, Partials.Channel]
});

// Helper: load shared giveaways
function loadGiveaways() {
    try {
        if (fs.existsSync(SHARED_DB_PATH)) {
            const data = JSON.parse(fs.readFileSync(SHARED_DB_PATH, 'utf8'));
            return data.giveaways || {};
        }
    } catch (e) {
        console.error('[Node.js Bot] Error loading shared giveaways:', e);
    }
    return {};
}

// Helper: save shared giveaways
function saveGiveaways(giveaways) {
    try {
        fs.writeFileSync(SHARED_DB_PATH, JSON.stringify({ giveaways }, null, 2), 'utf8');
    } catch (e) {
        console.error('[Node.js Bot] Error saving shared giveaways:', e);
    }
}

// Local Heartbeat Server so Python can verify Node.js is healthy
http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', runtime: 'nodejs', ready: client.isReady() }));
}).listen(HEARTBEAT_PORT, '127.0.0.1', () => {
    console.log(`[Node.js Bot] Heartbeat service listening on port ${HEARTBEAT_PORT}`);
});

// Heartbeat client: checks if Python bot is alive
setInterval(() => {
    const req = http.get(`http://127.0.0.1:${PYTHON_PORT}/`, (res) => {
        if (res.statusCode === 200 && !pythonIsAlive) {
            console.log('💚 [Node.js Bot] Python Bot is back ONLINE! Handing Core tasks back to Python.');
            pythonIsAlive = true;
        }
    });
    req.on('error', () => {
        if (pythonIsAlive) {
            console.warn('⚠️ [Node.js Bot] Python Bot went OFFLINE! Node.js is now in FAILOVER mode (handling Core tools too)!');
            pythonIsAlive = false;
        }
    });
    req.setTimeout(2000, () => req.destroy());
}, 5000);

const commands = [
    // Giveaway commands
    new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('HyperLoom Giveaway Management (Active & Failover Protected)')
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
        ),
    // Core & Failover commands
    new SlashCommandBuilder()
        .setName('serverinfo')
        .setDescription('View HyperLoom Studios Discord statistics'),
    new SlashCommandBuilder()
        .setName('roblox-user')
        .setDescription('Lookup a Roblox player profile (Failover ready)')
        .addStringOption(opt => opt.setName('username').setDescription('Roblox username').setRequired(true)),
        new SlashCommandBuilder()
        .setName('getcode')
        .setDescription('Generate your exclusive in-game reward code'),
    new SlashCommandBuilder()
        .setName('bot-status')
        .setDescription('Check high-availability status of both Node.js and Python bots')
].map(cmd => cmd.toJSON());

client.once('ready', async () => {
    console.log(`[Node.js Bot] Logged in as ${client.user.tag}!`);
    client.user.setActivity('🎁 Giveaways & Failover Guard', { type: 3 });

    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        console.log('[Node.js Bot] Registering dual-stack commands...');
        await rest.put(
            Routes.applicationCommands(client.user.id),
            { body: commands }
        );
        console.log('[Node.js Bot] Slash commands successfully synced.');
    } catch (error) {
        console.error('[Node.js Bot] Command registration failed:', error);
    }
});

client.on('interactionCreate', async interaction => {
    if (interaction.isChatInputCommand()) {
        const { commandName } = interaction;

        // BOT STATUS CHECK
                if (commandName === 'getcode') {
            const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
            let suffix = '';
            for (let i = 0; i < 6; i++) suffix += chars.charAt(Math.floor(Math.random() * chars.length));
            const rewardCode = 'HYPER-' + suffix;

            const embed = new EmbedBuilder()
                .setTitle('💻 YOUR EXCLUSIVE REWARD CODE')
                .setDescription('Here is your unique Discord Member in-game code:\n\n### `' + rewardCode + '`\n\n**How to redeem:**\n1. Open our upcoming game on Roblox\n2. Click on **Rewards ➔ Server Code**\n3. Paste `' + rewardCode + '` to claim **+500 KC & Speed Trail**! 🎁')
                .setColor(0x00FFCC)
                .setFooter({ text: 'One-time use per player • HyperLoom Studios' });

            return interaction.reply({ embeds: [embed], ephemeral: true });
        }

        if (commandName === 'bot-status') {
            const embed = new EmbedBuilder()
                .setTitle('🛡️ HyperLoom High-Availability Bot Cluster')
                .setDescription('Real-time redundancy status between Node.js and Python services:')
                .addFields(
                    { name: '🟢 Node.js Service (Giveaways & UI)', value: '`ONLINE` (Primary)', inline: true },
                    { name: pythonIsAlive ? '🟢 Python Service (Core & API)' : '🔴 Python Service (Core & API)', value: pythonIsAlive ? '`ONLINE` (Primary)' : '`OFFLINE` (Node.js taking over!)', inline: true }
                )
                .setColor(pythonIsAlive ? 0x57F287 : 0xFEE75C)
                .setFooter({ text: 'Dual-Engine Failover System • HyperLoom Studios' });
            return interaction.reply({ embeds: [embed] });
        }

        // GIVEAWAY COMMANDS (Node.js is Primary)
        if (commandName === 'giveaway') {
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
                    .setFooter({ text: 'HyperLoom Failover Giveaways' });

                const enterButton = new ButtonBuilder()
                    .setCustomId('giveaway_enter')
                    .setLabel('🎉 Enter Giveaway (0)')
                    .setStyle(ButtonStyle.Success);

                const row = new ActionRowBuilder().addComponents(enterButton);
                const giveawayMsg = await targetChannel.send({ embeds: [embed], components: [row] });

                const db = loadGiveaways();
                db[giveawayMsg.id] = {
                    messageId: giveawayMsg.id,
                    channelId: targetChannel.id,
                    prize,
                    winnerCount,
                    endTime: Date.now() + durationMs,
                    hostId: interaction.user.id,
                    entries: []
                };
                saveGiveaways(db);

                await interaction.reply({ content: `✅ Giveaway started in ${targetChannel}!`, ephemeral: true });
                setTimeout(() => finishGiveaway(giveawayMsg.id), durationMs);
            }

            if (sub === 'reroll') {
                const messageId = interaction.options.getString('message_id');
                const db = loadGiveaways();
                const g = db[messageId];

                if (!g || !g.entries || g.entries.length === 0) {
                    return interaction.reply({ content: '❌ No giveaway entries found to reroll.', ephemeral: true });
                }

                const winner = g.entries[Math.floor(Math.random() * g.entries.length)];
                const ch = client.channels.cache.get(g.channelId);
                if (ch) ch.send(`🎉 **REROLL!** Congratulations <@${winner}>! You won **${g.prize}**!`);
                return interaction.reply({ content: `✅ Rerolled new winner: <@${winner}>`, ephemeral: true });
            }
        }

        // FAILOVER HANDLER FOR ROBLOX LOOKUP & SERVERINFO
        if (commandName === 'roblox-user') {
            const username = interaction.options.getString('username');
            await interaction.deferReply();
            try {
                const res = await fetch('https://users.roblox.com/v1/usernames/users', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ usernames: [username], excludeBannedUsers: false })
                });
                const data = await res.json();
                if (!data.data || data.data.length === 0) {
                    return interaction.followup(`❌ User \`${username}\` not found on Roblox.`);
                }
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
                    .setFooter({ text: `Handled by Node.js Bot ${pythonIsAlive ? '' : '(Failover Active)'}` });
                if (avatar) embed.setThumbnail(avatar);
                await interaction.followup({ embeds: [embed] });
            } catch (err) {
                interaction.followup(`❌ Error querying Roblox API: ${err.message}`);
            }
        }

        if (commandName === 'serverinfo') {
            const g = interaction.guild;
            const embed = new EmbedBuilder()
                .setTitle(`🌐 ${g.name} Statistics`)
                .setColor(0x5865F2)
                .addFields(
                    { name: '👑 Owner', value: `<@${g.ownerId}>`, inline: true },
                    { name: '👥 Members', value: `${g.memberCount}`, inline: true },
                    { name: '💬 Channels', value: `${g.channels.cache.size}`, inline: true }
                )
                .setFooter({ text: `Handled by Node.js Bot ${pythonIsAlive ? '' : '(Failover Active)'}` });
            interaction.reply({ embeds: [embed] });
        }
    }

    if (interaction.isButton() && interaction.customId === 'giveaway_enter') {
        const db = loadGiveaways();
        const g = db[interaction.message.id];
        if (!g) return interaction.reply({ content: '❌ Giveaway is expired or inactive.', ephemeral: true });

        const userId = interaction.user.id;
        const idx = g.entries.indexOf(userId);
        if (idx !== -1) {
            g.entries.splice(idx, 1);
            saveGiveaways(db);
            await updateGiveawayMessage(interaction.message, g);
            return interaction.reply({ content: '🚪 You left the giveaway.', ephemeral: true });
        } else {
            g.entries.push(userId);
            saveGiveaways(db);
            await updateGiveawayMessage(interaction.message, g);
            return interaction.reply({ content: '🎟️ You entered the giveaway! Good luck!', ephemeral: true });
        }
    }
});

async function updateGiveawayMessage(message, g) {
    const count = g.entries.length;
    const endTime = Math.floor(g.endTime / 1000);
    const embed = EmbedBuilder.from(message.embeds[0])
        .setDescription(`Click below to enter!\n\n**Hosted by:** <@${g.hostId}>\n**Winners:** \`${g.winnerCount}\`\n**Ends:** <t:${endTime}:R>\n**Entries:** \`${count}\``);
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('giveaway_enter').setLabel(`🎉 Enter Giveaway (${count})`).setStyle(ButtonStyle.Success)
    );
    await message.edit({ embeds: [embed], components: [row] }).catch(() => {});
}

async function finishGiveaway(messageId) {
    const db = loadGiveaways();
    const g = db[messageId];
    if (!g) return;

    const channel = client.channels.cache.get(g.channelId);
    if (!channel) return;

    try {
        const message = await channel.messages.fetch(messageId);
        if (g.entries.length === 0) {
            const ended = EmbedBuilder.from(message.embeds[0])
                .setTitle(`🎉 GIVEAWAY ENDED: ${g.prize}`)
                .setDescription(`**Winner:** No entries.\n**Hosted by:** <@${g.hostId}>`)
                .setColor(0x808080);
            await message.edit({ embeds: [ended], components: [] });
            return channel.send(`😢 Giveaway for **${g.prize}** ended with no entries.`);
        }

        const pool = [...g.entries];
        const winners = [];
        for (let i = 0; i < Math.min(g.winnerCount, pool.length); i++) {
            const idx = Math.floor(Math.random() * pool.length);
            winners.push(pool.splice(idx, 1)[0]);
        }
        const mentions = winners.map(w => `<@${w}>`).join(', ');
        const ended = EmbedBuilder.from(message.embeds[0])
            .setTitle(`🎉 GIVEAWAY ENDED: ${g.prize}`)
            .setDescription(`**Winner(s):** ${mentions}\n**Hosted by:** <@${g.hostId}>\n**Total Entries:** \`${g.entries.length}\``)
            .setColor(0xFFD700);

        await message.edit({ embeds: [ended], components: [] });
        channel.send(`🎊 Congratulations ${mentions}! You won **${g.prize}**! 🎁`);
    } catch (e) {
        console.error('Error closing giveaway:', e);
    }
}


// --- HONEYPOT BOT TRAP ---
client.on('messageCreate', async message => {
    if (message.author.bot) return;
    if (message.channel.name === '❌-dont-chat-here') {
        try {
            await message.delete();
            const member = message.member;
            if (member && !member.permissions.has('Administrator')) {
                await member.kick('Triggered Honeypot Bot Trap');
                console.log('[HONEYPOT TRAP] Kicked spammer/bot: ' + message.author.tag);
            }
        } catch (err) {
            console.error('[Honeypot]: ' + err.message);
        }
    }
});

if (process.env.DISCORD_TOKEN) {
    client.login(process.env.DISCORD_TOKEN);
} else {
    console.log('⚠️ [Node.js Bot] DISCORD_TOKEN is not defined in .env');
}
