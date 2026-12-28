const http = require('node:http');
const dgram = require('node:dgram');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA_FILE = process.env.STATE_FILE || path.join(ROOT, 'data', 'state.json');
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 8765);
const DISCOVERY_PORT = Number(process.env.DISCOVERY_PORT || 8766);
const HEARTBEAT_TIMEOUT = 7000;
const KEYS = ['brightness', 'yellow', 'magenta', 'cyan'];
const DEFAULTS = { brightness: 70, yellow: 0, magenta: 0, cyan: 0 };
const DEFAULT_VIDEO_SOURCE = 'http://127.0.0.1:8787';

function normalizeVideoSource(source) {
  const baseUrl = String(source?.baseUrl || DEFAULT_VIDEO_SOURCE).trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(baseUrl); } catch { throw new Error('视频源地址格式无效'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('视频源地址必须是有效的 HTTP 或 HTTPS 地址');
  }
  if (parsed.search || parsed.hash) throw new Error('视频源地址不能包含查询参数或片段');
  return { baseUrl };
}

function normalizeConfig(source = {}) {
  if (!source || typeof source !== 'object') source = {};
  const input = {
    brightness: source.brightness,
    yellow: source.yellow ?? source.green,
    magenta: source.magenta,
    cyan: source.cyan ?? source.blue,
  };
  const result = {};
  for (const key of KEYS) {
    const value = Number(input[key] ?? DEFAULTS[key]);
    result[key] = Math.round(Math.min(100, Math.max(0, Number.isFinite(value) ? value : DEFAULTS[key])) * 10) / 10;
  }
  return result;
}

function loadData() {
  try {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      config: normalizeConfig(saved.config),
      videoSource: normalizeVideoSource(saved.videoSource || { baseUrl: DEFAULT_VIDEO_SOURCE }),
      presets: Array.isArray(saved.presets) ? saved.presets.map(p => ({
        id: String(p.id || crypto.randomUUID()),
        name: String(p.name || '新增预设'),
        config: normalizeConfig(p.config),
      })) : [],
      device: saved.device && typeof saved.device === 'object' ? saved.device : { id: null, model: null, lastSeen: null },
    };
  } catch {
    return { config: { ...DEFAULTS }, videoSource: { baseUrl: DEFAULT_VIDEO_SOURCE }, presets: [], device: { id: null, model: null, lastSeen: null } };
  }
}

let data = loadData();
let version = 1;
let previousConnected = false;
const streams = new Set();

function persist() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const temp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(temp, DATA_FILE);
}

function connected() {
  return Number.isFinite(data.device.lastSeen) && Date.now() - data.device.lastSeen < HEARTBEAT_TIMEOUT;
}

function publicState() {
  return {
    config: { ...data.config },
    videoSource: { ...data.videoSource },
    device: { connected: connected(), lastSeen: data.device.lastSeen, id: data.device.id, model: data.device.model },
    presets: data.presets.map(p => ({ ...p, config: { ...p.config } })),
    version,
  };
}

function broadcast() {
  const payload = `event: state\ndata: ${JSON.stringify(publicState())}\n\n`;
  for (const res of streams) res.write(payload);
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 100_000) reject(new Error('Request body too large'));
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function serveFile(req, res, pathname) {
  const file = pathname === '/' ? path.join(ROOT, 'public', 'index.html') : path.join(ROOT, 'public', pathname.replace(/^\/+/, ''));
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.join(ROOT, 'public') + path.sep) && resolved !== path.join(ROOT, 'public', 'index.html')) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }
  fs.readFile(resolved, (err, content) => {
    if (err) return sendJson(res, 404, { error: 'Not found' });
    const ext = path.extname(resolved);
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }

  if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, publicState());
  if (req.method === 'GET' && url.pathname === '/api/video-source') return sendJson(res, 200, { videoSource: { ...data.videoSource } });

  if (req.method === 'POST' && url.pathname === '/api/video-source') {
    try {
      const body = await readJson(req);
      data.videoSource = normalizeVideoSource(body.videoSource || body);
      persist();
      broadcast();
      return sendJson(res, 200, { ok: true, videoSource: data.videoSource });
    } catch (error) { return sendJson(res, 400, { error: error.message }); }
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
    res.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
    streams.add(res);
    req.on('close', () => streams.delete(res));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/heartbeat') {
    try {
      const body = await readJson(req);
      data.device = { id: String(body.deviceId || 'android-device'), model: String(body.model || 'Android device'), lastSeen: Date.now() };
      persist();
      broadcast();
      return sendJson(res, 200, { ok: true, connected: true, serverTime: Date.now() });
    } catch (error) { return sendJson(res, 400, { error: error.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/api/config') {
    try {
      const body = await readJson(req);
      data.config = normalizeConfig({ ...data.config, ...(body.config || body) });
      version += 1;
      persist();
      broadcast();
      return sendJson(res, 200, { ok: true, config: data.config, version });
    } catch (error) { return sendJson(res, 400, { error: error.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/api/presets') {
    try {
      const body = await readJson(req);
      const name = String(body.name || `新增预设${data.presets.length + 1}`).trim() || `新增预设${data.presets.length + 1}`;
      const preset = { id: crypto.randomUUID(), name, config: normalizeConfig(body.config || data.config) };
      data.presets.push(preset);
      persist();
      broadcast();
      return sendJson(res, 201, preset);
    } catch (error) { return sendJson(res, 400, { error: error.message }); }
  }

  const presetRoute = url.pathname.match(/^\/api\/presets\/([^/]+)(?:\/(load))?$/);
  if (presetRoute) {
    const [, id, action] = presetRoute;
    const index = data.presets.findIndex(p => p.id === decodeURIComponent(id));
    if (index < 0) return sendJson(res, 404, { error: 'Preset not found' });
    if (req.method === 'POST' && action === 'load') {
      data.config = normalizeConfig(data.presets[index].config);
      version += 1;
      persist();
      broadcast();
      return sendJson(res, 200, { ok: true, config: data.config, version });
    }
    if (req.method === 'PUT' && !action) {
      try {
        const body = await readJson(req);
        data.presets[index].name = String(body.name || '新增预设').trim() || '新增预设';
        persist();
        broadcast();
        return sendJson(res, 200, data.presets[index]);
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (req.method === 'DELETE' && !action) {
      data.presets.splice(index, 1);
      persist();
      broadcast();
      return sendJson(res, 200, { ok: true });
    }
  }

  if (req.method === 'GET' || req.method === 'HEAD') return serveFile(req, res, url.pathname);
  return sendJson(res, 404, { error: 'Not found' });
});

setInterval(() => {
  const isConnected = connected();
  if (isConnected !== previousConnected) {
    previousConnected = isConnected;
    broadcast();
  }
}, 1000).unref();

server.listen(PORT, HOST, () => console.log(`Darkroom control listening at http://${HOST}:${PORT}`));

const discovery = dgram.createSocket('udp4');
discovery.on('message', (message, remote) => {
  if (message.toString('utf8').trim() !== 'DARKROOM_DISCOVER') return;
  const response = Buffer.from(`DARKROOM_CONTROLLER ${PORT}`);
  discovery.send(response, remote.port, remote.address);
});
discovery.on('error', error => console.error('UDP discovery error:', error.message));
discovery.bind(DISCOVERY_PORT, HOST, () => console.log(`Android discovery listening on UDP ${DISCOVERY_PORT}`));
