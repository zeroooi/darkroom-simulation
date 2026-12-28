const { app, BrowserWindow, shell } = require('electron');
const http = require('node:http');
const path = require('node:path');

const port = Number(process.env.PORT || 8765);
const discoveryPort = Number(process.env.DISCOVERY_PORT || 8766);
const url = `http://127.0.0.1:${port}`;

process.env.HOST = '0.0.0.0';
process.env.PORT = String(port);
process.env.DISCOVERY_PORT = String(discoveryPort);
process.env.STATE_FILE = path.join(app.getPath('userData'), 'state.json');

function waitForController(timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      const request = http.get(`${url}/api/state`, response => {
        response.resume();
        if (response.statusCode >= 200 && response.statusCode < 500) return resolve();
        retry();
      });
      request.setTimeout(700, () => request.destroy());
      request.once('error', retry);
    };
    const retry = () => {
      if (Date.now() >= deadline) return reject(new Error(`Controller did not start at ${url}`));
      setTimeout(check, 150);
    };
    check();
  });
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 980,
    minWidth: 900,
    minHeight: 680,
    backgroundColor: '#101212',
    title: 'Darkroom Controller',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('http://') || target.startsWith('https://')) shell.openExternal(target);
    return { action: 'deny' };
  });
  return window;
}

app.whenReady().then(async () => {
  require(path.join(__dirname, '..', 'control', 'server.js'));
  const window = createWindow();
  try {
    await waitForController();
    await window.loadURL(url);
  } catch (error) {
    const message = encodeURIComponent(error.message);
    await window.loadURL(`data:text/html;charset=utf-8,<meta charset="utf-8"><title>Darkroom Controller</title><body style="font:16px sans-serif;background:%23101212;color:%23eee;padding:40px"><h2>控制端启动失败</h2><p>${message}</p><p>请关闭占用端口 ${port} 或 UDP ${discoveryPort} 的程序后重试。</p></body>`);
  }
});

app.on('window-all-closed', () => app.quit());
