import discord
from discord import app_commands
from discord.ext import commands, tasks
import os
import json
import time
import random
import aiohttp
from aiohttp import web
from dotenv import load_dotenv

load_dotenv()

SHARED_DB_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "../shared_giveaways.json"))
HEARTBEAT_PORT = 34592
NODE_PORT = 34591

node_is_alive = True
heartbeat_server_started = False

intents = discord.Intents.default()
intents.message_content = True
intents.members = True

bot = commands.Bot(command_prefix="!", intents=intents)

def log(msg):
    print(msg, flush=True)

def load_giveaways():
    try:
        if os.path.exists(SHARED_DB_PATH):
            with open(SHARED_DB_PATH, "r", encoding="utf-8") as f:
                return json.load(f).get("giveaways", {})
    except Exception as e:
        log(f"[Python Bot] Error reading shared giveaways: {e}")
    return {}

def save_giveaways(data):
    try:
        with open(SHARED_DB_PATH, "w", encoding="utf-8") as f:
            json.dump({"giveaways": data}, f, indent=2)
    except Exception as e:
        log(f"[Python Bot] Error saving shared giveaways: {e}")

async def heartbeat_handler(request):
    return web.json_response({"status": "ok", "runtime": "python", "ready": bot.is_ready()})

async def start_heartbeat_server():
    global heartbeat_server_started
    if heartbeat_server_started:
        return
    try:
        app = web.Application()
        app.router.add_get("/", heartbeat_handler)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", HEARTBEAT_PORT)
        await site.start()
        heartbeat_server_started = True
        log(f"[Python Bot] Heartbeat server listening on port {HEARTBEAT_PORT}")
    except Exception as e:
        log(f"[Python Bot] Heartbeat bind warning: {e}")

@tasks.loop(seconds=5)
async def check_node_health():
    global node_is_alive
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=2)) as session:
            async with session.get(f"http://127.0.0.1:{NODE_PORT}/") as resp:
                if resp.status == 200:
                    if not node_is_alive:
                        log("[OK] [Python Bot] Node.js Bot came back ONLINE! Restoring normal duties.")
                        node_is_alive = True
    except Exception:
        if node_is_alive:
            log("[WARN] [Python Bot] Node.js Bot went OFFLINE! Python is now monitoring active giveaways as FAILOVER BACKUP!")
            node_is_alive = False

    if not node_is_alive and bot.is_ready():
        await check_expired_giveaways_failover()

async def check_expired_giveaways_failover():
    db = load_giveaways()
    now_ms = time.time() * 1000
    expired_ids = []

    for msg_id, g in db.items():
        if g.get("endTime", 0) <= now_ms and not g.get("finished", False):
            expired_ids.append(msg_id)

    for msg_id in expired_ids:
        g = db[msg_id]
        channel = bot.get_channel(int(g["channelId"]))
        if channel:
            entries = g.get("entries", [])
            if not entries:
                await channel.send(f"😢 [Failover] Giveaway for **{g['prize']}** finished with no entries.")
            else:
                winner_count = min(g.get("winnerCount", 1), len(entries))
                winners = random.sample(entries, winner_count)
                mentions = ", ".join([f"<@{w}>" for w in winners])
                await channel.send(f"🎉 **[FAILOVER WINNER PICKED]** Congratulations {mentions}! You won **{g['prize']}**! (Handled by Python Standby Engine)")
        g["finished"] = True
    
    if expired_ids:
        save_giveaways(db)

@bot.event
async def on_ready():
    log(f"[HyperLoom Bot] Logged in as {bot.user.name} ({bot.user.id})")
    await start_heartbeat_server()
    if not check_node_health.is_running():
        check_node_health.start()

    try:
        synced = await bot.tree.sync()
        log(f"[HyperLoom Bot] Synced {len(synced)} slash commands.")
    except Exception as e:
        log(f"[HyperLoom Bot] Command sync error: {e}")

    await bot.change_presence(
        activity=discord.Activity(type=discord.ActivityType.watching, name="HyperLoom Studios 🛡️ Failover Ready")
    )

# --- COMMANDS ---

@bot.tree.command(name="getcode", description="Generate your exclusive in-game reward code!")
async def getcode(interaction: discord.Interaction):
    # Generate unique 6-char code
    chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    suffix = "".join(random.choices(chars, k=6))
    reward_code = f"HYPER-{suffix}"

    embed = discord.Embed(
        title="💻 YOUR EXCLUSIVE REWARD CODE",
        description=f"Here is your unique Discord Member in-game code:\n\n### `{reward_code}`\n\n**How to redeem:**\n1. Open our upcoming game on Roblox\n2. Click on **Rewards ➔ Server Code**\n3. Paste `{reward_code}` to claim **+500 KC & Speed Trail**! 🎁",
        color=0x00FFCC
    )
    embed.set_footer(text="One-time use per player • HyperLoom Studios")

    # Ephemeral = only the user who typed /getcode can see it!
    await interaction.response.send_message(embed=embed, ephemeral=True)


@bot.tree.command(name="bot-status", description="Check cluster redundancy status")
async def bot_status(interaction: discord.Interaction):
    embed = discord.Embed(
        title="🛡️ HyperLoom High-Availability Cluster",
        description="Failover status between Python and Node.js engines:",
        color=0x57F287 if node_is_alive else 0xFEE75C
    )
    embed.add_field(
        name="[ONLINE] Python Service (Core & Roblox API)", 
        value="`ONLINE` (Primary)", 
        inline=True
    )
    embed.add_field(
        name="[ONLINE] Node.js Service (Giveaways)" if node_is_alive else "[OFFLINE] Node.js Service (Giveaways)",
        value="`ONLINE` (Primary)" if node_is_alive else "`OFFLINE` (Python is Standby Active!)",
        inline=True
    )
    embed.set_footer(text="Redundant Failover Architecture • HyperLoom Studios")
    await interaction.response.send_message(embed=embed)

@bot.tree.command(name="roblox-user", description="Lookup a Roblox player's public profile")
@app_commands.describe(username="Roblox username")
async def roblox_user(interaction: discord.Interaction, username: str):
    await interaction.response.defer()
    async with aiohttp.ClientSession() as session:
        payload = {"usernames": [username], "excludeBannedUsers": False}
        async with session.post("https://users.roblox.com/v1/usernames/users", json=payload) as resp:
            data = await resp.json()
            if not data.get("data"):
                return await interaction.followup.send(f"❌ User `{username}` not found on Roblox.")
            user_info = data["data"][0]
            user_id = user_info["id"]
            display_name = user_info.get("displayName", username)

        thumb_url = f"https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds={user_id}&size=150x150&format=Png&isCircular=false"
        async with session.get(thumb_url) as resp:
            headshot = ""
            if resp.status == 200:
                tdata = await resp.json()
                if tdata.get("data"):
                    headshot = tdata["data"][0]["imageUrl"]

    embed = discord.Embed(
        title=f"👤 Roblox Profile: {display_name} (@{username})",
        url=f"https://www.roblox.com/users/{user_id}/profile",
        color=0x00A2FF
    )
    embed.add_field(name="User ID", value=f"`{user_id}`", inline=True)
    embed.add_field(name="Username", value=f"`{username}`", inline=True)
    embed.add_field(name="Display Name", value=f"`{display_name}`", inline=True)
    if headshot:
        embed.set_thumbnail(url=headshot)
    embed.set_footer(text="Handled by Python Engine (Primary)")
    await interaction.followup.send(embed=embed)

@bot.tree.command(name="serverinfo", description="View HyperLoom Discord statistics")
async def serverinfo(interaction: discord.Interaction):
    guild = interaction.guild
    embed = discord.Embed(title=f"🌐 {guild.name} Statistics", color=0x5865F2)
    if guild.icon:
        embed.set_thumbnail(url=guild.icon.url)
    embed.add_field(name="👑 Owner", value=f"<@{guild.owner_id}>", inline=True)
    embed.add_field(name="👥 Members", value=f"{guild.member_count}", inline=True)
    embed.add_field(name="💬 Channels", value=f"{len(guild.channels)}", inline=True)
    embed.set_footer(text="Handled by Python Engine (Primary)")
    await interaction.response.send_message(embed=embed)

@bot.tree.command(name="announce", description="Post a professional studio announcement")
@app_commands.describe(title="Headline", message="Details", channel="Channel")
@app_commands.default_permissions(manage_messages=True)
async def announce(interaction: discord.Interaction, title: str, message: str, channel: discord.TextChannel = None):
    target_channel = channel or interaction.channel
    embed = discord.Embed(title=f"📢 {title}", description=message.replace("\\n", "\n"), color=0xFEE75C)
    embed.set_author(name=f"HyperLoom Studios • Announced by {interaction.user.display_name}", icon_url=interaction.user.display_avatar.url)
    embed.set_footer(text="HyperLoom Studios Official Update")
    await target_channel.send(embed=embed)
    await interaction.response.send_message(f"✅ Announcement sent in {target_channel.mention}!", ephemeral=True)

@bot.tree.command(name="clear", description="Purge messages")
@app_commands.describe(amount="Number of messages to delete (1-100)")
@app_commands.default_permissions(manage_messages=True)
async def clear(interaction: discord.Interaction, amount: int):
    if amount < 1 or amount > 100:
        return await interaction.response.send_message("❌ Amount must be 1-100.", ephemeral=True)
    deleted = await interaction.channel.purge(limit=amount)
    await interaction.response.send_message(f"🧹 Deleted {len(deleted)} messages.", ephemeral=True)

@bot.event
async def on_member_join(member):
    channel = member.guild.system_channel
    if channel:
        embed = discord.Embed(
            title="👋 Welcome to HyperLoom Studios!",
            description=f"Welcome {member.mention}! Explore our games, join active giveaways, and chat with the team!",
            color=0x57F287
        )
        embed.set_thumbnail(url=member.display_avatar.url)
        embed.set_footer(text=f"Member #{member.guild.member_count}")
        await channel.send(embed=embed)


@bot.event
async def on_message(message):
    if message.author.bot:
        return
    if message.channel.name == "❌-dont-chat-here":
        try:
            await message.delete()
            if not message.author.guild_permissions.administrator:
                await message.author.kick(reason="Triggered Honeypot Bot Trap")
                log(f"[HONEYPOT TRAP] Kicked spammer/bot: {message.author.name} ({message.author.id})")
        except Exception as e:
            log(f"[Honeypot Error] {e}")
    await bot.process_commands(message)

token = os.getenv("DISCORD_TOKEN")
if token:
    bot.run(token)
else:
    log("[WARN] [Python Bot] DISCORD_TOKEN not set in .env")
