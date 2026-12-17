// Relay between: controller (your phone), phone (on robot), esp (ESP8266)
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');

const KEY = process.env.ROBOT_KEY || 'change-me';
const app = express();
app.use(express.static('public'));
app.get('/health', (req, res) => res.send('ok'));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://localhost');
  const role = u.searchParams.get('role');
  if (u.pathname !== '/ws' || u.searchParams.get('key') !== KEY ||
      !['esp', 'phone', 'controller'].includes(role)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.role = role;
    wss.emit('connection', ws);
  });
});

const by = (role) => [...wss.clients].filter((c) => c.role === role && c.readyState === 1);
const toRole = (role, data, binary = false) => by(role).forEach((c) => c.send(data, { binary }));

function broadcastStatus() {
  toRole('controller', JSON.stringify({
    type: 'status', esp: by('esp').length > 0, phone: by('phone').length > 0,
  }));
}

const CMDS = { forward: 1, back: 1, left: 1, right: 1, stop: 1 };

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  broadcastStatus();

  ws.on('message', (data, isBinary) => {
    // Camera frames: phone -> controllers
    if (isBinary) {
      if (ws.role === 'phone') toRole('controller', data, true);
      return;
    }
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }

    if (m.type === 'drive' && CMDS[m.cmd] && (ws.role === 'controller' || ws.role === 'phone')) {
      const speed = Math.max(0, Math.min(255, parseInt(m.speed) || 0));
      toRole('esp', JSON.stringify({ cmd: m.cmd, speed }));
    } else if (ws.role === 'controller' && (m.type === 'goto' || m.type === 'cancel')) {
      toRole('phone', JSON.stringify(m));
    } else if (ws.role === 'phone' && (m.type === 'gps' || m.type === 'auto')) {
      toRole('controller', JSON.stringify(m));
    } else if (ws.role === 'esp' && m.type === 'dist') {
      toRole('controller', JSON.stringify(m));
    }
  });

  ws.on('close', broadcastStatus);
});

// Keep connections alive through Render's proxy and drop dead ones
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);

server.listen(process.env.PORT || 3000, () => console.log('Robot server running'));
