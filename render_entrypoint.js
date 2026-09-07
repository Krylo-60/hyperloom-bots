const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const PORT = process.env.PORT || 10000;

// 1. Lightweight HTTP Health Check Server for Render & UptimeRobot
const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        status: 'online',
        service: 'HyperLoom Discord Bot Fleet',
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
    }));
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Render Web Service] Health endpoint listening on port ${PORT}`);
});

// 2. Start Giveaway Bot (Node.js)
console.log('[Runner] Starting HyperLoom Giveaways (Node.js)...');
const giveawayProcess = spawn('node', ['giveaway_bot/index.js'], {
    stdio: 'inherit',
    env: process.env
});

giveawayProcess.on('exit', (code) => {
    console.log(`[Runner] Giveaway bot exited with code ${code}. Restarting in 5s...`);
    setTimeout(() => spawn('node', ['giveaway_bot/index.js'], { stdio: 'inherit', env: process.env }), 5000);
});

console.log('🚀 [Runner] HyperLoom 24/7 Cloud Engine Active!');
