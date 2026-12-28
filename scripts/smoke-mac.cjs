const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, writeFile } = require('node:fs/promises');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAMABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEBSAf/9k=', 'base64');
const frame = Buffer.concat([Buffer.from(`--jpeg-frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`), jpeg, Buffer.from('\r\n')]);
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const unusedPort = async () => {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
};
async function waitFor(check, description, timeout = 12000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try { const result = await check(); if (result) return result; } catch (error) { lastError = error; }
    await delay(120);
  }
  throw new Error(`Timed out: ${description}`, { cause: lastError });
}

async function connectToPage(endpoint) {
  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
  });
  async function send(method, params = {}) {
    const requestId = ++id;
    const message = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`CDP command timed out: ${method}`));
      }, 5000);
      pending.set(requestId, result => {
        clearTimeout(timeout);
        pending.delete(requestId);
        resolve(result);
      });
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
    if (message.error) throw new Error(message.error.message);
    return message.result;
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  return { socket, send, evaluate };
}

async function smoke(appBundle) {
  assert(appBundle, 'Pass the path to the packaged Darkroom Controller.app');
  let streamWanted = false;
  let framesAvailable = false;
  const bridge = http.createServer((request, response) => {
    const status = { streaming: streamWanted && framesAvailable, streamWanted, streamRetryScheduled: streamWanted && !framesAvailable, framesThisStream: framesAvailable ? 1 : 0 };
    response.setHeader('Access-Control-Allow-Origin', '*');
    if (request.url.startsWith('/stream.mjpg')) {
      response.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=jpeg-frame' });
      response.write(frame);
      const ticker = setInterval(() => response.write(frame), 150);
      response.on('close', () => clearInterval(ticker));
      return;
    }
    const capabilities = { stream: { start: true, stop: true } };
    let body;
    if (request.url === '/api/status') body = status;
    else if (request.url === '/api/capabilities') body = { capabilities };
    else if (request.method === 'POST' && request.url === '/api/stream/start') {
      streamWanted = true;
      body = { status: { ...status, streamWanted: true, streamRetryScheduled: true } };
    } else if (request.method === 'POST' && request.url === '/api/stream/stop') {
      streamWanted = false;
      body = { status: { ...status, streamWanted: false, streaming: false } };
    } else {
      response.writeHead(404);
      response.end();
      return;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(body));
  });
  const dir = await mkdtemp(path.join(tmpdir(), 'darkroom-smoke-'));
  const bridgePort = await listen(bridge);
  await writeFile(path.join(dir, 'state.json'), JSON.stringify({ videoSource: { baseUrl: `http://127.0.0.1:${bridgePort}` } }));
  const port = await unusedPort();
  const debuggingPort = await unusedPort();
  const backend = `http://127.0.0.1:${port}`;
  const child = spawn(path.join(appBundle, 'Contents', 'MacOS', 'Darkroom Controller'), [
    `--user-data-dir=${dir}`, `--remote-debugging-port=${debuggingPort}`,
  ], {
    env: { ...process.env, PORT: String(port), DISCOVERY_PORT: '0' },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  let cdp;
  try {
    const endpoint = await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`App exited with code ${child.exitCode}`);
      const targets = await fetch(`http://127.0.0.1:${debuggingPort}/json/list`).then(r => r.json());
      return targets.find(target => target.url === backend + '/')?.webSocketDebuggerUrl;
    }, 'packaged Electron window', 25000);
    cdp = await connectToPage(endpoint);
    const { evaluate, send } = cdp;
    await waitFor(() => evaluate('!!document.querySelector(".channel-card")'), 'Vue rendering');
    for (const width of [900, 1440, 1720]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 980, deviceScaleFactor: 1, mobile: false });
      const layout = await evaluate(`(() => {
        const get = selector => document.querySelector(selector);
        return {
          workspace: getComputedStyle(get('.workspace')).display,
          left: get('.left-column').getBoundingClientRect().right,
          right: get('.right-column').getBoundingClientRect().left,
          header: getComputedStyle(get('.topbar')).display,
          drag: getComputedStyle(get('.topbar')).getPropertyValue('-webkit-app-region'),
          dial: get('.dial').getBoundingClientRect().height,
          knobs: [...document.querySelectorAll('.channel-card')].map(card => getComputedStyle(card).display),
          preview: getComputedStyle(get('.preview-frame')).display,
        };
      })()`);
      assert.equal(layout.workspace, 'grid');
      assert(layout.left < layout.right, `Expected two columns at ${width}px`);
      assert.equal(layout.header, 'flex');
      assert.equal(layout.drag, 'drag');
      assert(layout.dial >= 45);
      assert.deepEqual(layout.knobs, ['grid', 'grid', 'grid', 'grid']);
      assert.equal(layout.preview, 'grid');
    }
    console.log('PASS: native title bar layout and four styled dials at 900, 1440 and 1720 CSS px');
    await waitFor(() => evaluate('document.querySelector(".empty-title").textContent === "等待相机视频帧" && document.querySelector("details").open'), 'preview automatically opens and waits for frames');
    framesAvailable = true;
    await waitFor(() => evaluate('document.querySelector(".video-source").classList.contains("active")'), 'MJPEG playback');
    await evaluate(`(() => {
      document.querySelector('.sample-region-button').click();
      const p = document.querySelector('.preview-frame');
      const b = p.getBoundingClientRect();
      for (const [type, dx, dy] of [['pointerdown', .35, .35], ['pointermove', .65, .65], ['pointerup', .65, .65]]) {
        p.dispatchEvent(new PointerEvent(type, { clientX: b.x + b.width * dx, clientY: b.y + b.height * dy, bubbles: true }));
      }
    })()`);
    await waitFor(() => evaluate('document.querySelector(".sample-status").textContent.includes("5Hz")'), 'asynchronous video sampling');
    console.log('PASS: waiting state, decoded MJPEG and video sampling worker');
    const heartbeat = await fetch(backend + '/api/heartbeat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'smoke-test', model: 'Simulated Android' }),
    });
    assert.equal(heartbeat.status, 200);
    await waitFor(() => evaluate('document.querySelector(".device-status").classList.contains("online")'), 'heartbeat SSE online state');
    await evaluate('document.querySelector(".add-button").click()');
    await waitFor(() => evaluate('!!document.querySelector(".preset-dialog-input")'), 'add preset dialog');
    await evaluate('document.querySelector(".preset-dialog-confirm").click()');
    await waitFor(() => evaluate('document.querySelector(".preset-name")?.value === "新增预设1"'), 'saved preset');
    console.log('PASS: FastAPI heartbeat updates the window and saving a preset adds it to the list');
  } finally {
    cdp?.socket.close();
    child.kill('SIGTERM');
    bridge.closeAllConnections();
    bridge.close();
  }
}

smoke(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
