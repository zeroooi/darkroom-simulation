const { app, BrowserWindow, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { watchUsbReverse } = require('./adb-reverse.cjs');

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();

const port = Number(process.env.PORT || 8765);
const discoveryPort = Number(process.env.DISCOVERY_PORT || 8766);
const url = `http://127.0.0.1:${port}`;
const frontendUrl = process.env.FRONTEND_URL || 'http://127.0.0.1:5173';
const projectRoot = path.resolve(__dirname, '..');
let backendProcess = null;
let mainWindow = null;
let quitting = false;
let stopWatchingUsb = null;

function requestJson(target, timeoutMs = 700) {
  return new Promise((resolve, reject) => {
    const request = http.get(target, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(body || '{}') }); }
        catch (error) { reject(error); }
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('request timed out')));
    request.once('error', reject);
  });
}

async function waitForEndpoint(target, predicate = response => response.status >= 200 && response.status < 500, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (backendProcess?.exitCode !== null && backendProcess?.exitCode !== undefined) {
      throw new Error(`FastAPI process exited with code ${backendProcess.exitCode}`);
    }
    try {
      const response = await requestJson(target);
      if (predicate(response)) return response;
      lastError = new Error(`Unexpected response from ${target}`);
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 180));
  }
  throw new Error(`${target} did not become ready${lastError ? `: ${lastError.message}` : ''}`);
}

function startBackend() {
  const environment = {
    ...process.env,
    HOST: '0.0.0.0',
    PORT: String(port),
    DISCOVERY_PORT: String(discoveryPort),
    STATE_FILE: path.join(app.getPath('userData'), 'state.json'),
  };
  let command;
  let args;
  let cwd = projectRoot;
  if (app.isPackaged) {
    const executableName = process.platform === 'win32' ? 'darkroom-api.exe' : 'darkroom-api';
    command = path.join(process.resourcesPath, 'backend', executableName);
    if (!fs.existsSync(command)) throw new Error(`找不到打包后的 FastAPI 服务：${command}`);
    environment.FRONTEND_DIST = path.join(process.resourcesPath, 'frontend-dist');
    args = [];
    cwd = process.resourcesPath;
  } else {
    const virtualEnvPython = process.platform === 'win32'
      ? path.join(projectRoot, 'backend', '.venv', 'Scripts', 'python.exe')
      : path.join(projectRoot, 'backend', '.venv', 'bin', 'python');
    command = process.env.PYTHON || (fs.existsSync(virtualEnvPython) ? virtualEnvPython : (process.platform === 'win32' ? 'python' : 'python3'));
    args = ['-m', 'uvicorn', 'backend.main:app', '--host', '0.0.0.0', '--port', String(port), '--no-access-log'];
  }
  backendProcess = spawn(command, args, { cwd, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  backendProcess.stdout.on('data', data => process.stdout.write(`[FastAPI] ${data}`));
  backendProcess.stderr.on('data', data => process.stderr.write(`[FastAPI] ${data}`));
  backendProcess.once('error', error => console.error('Unable to start FastAPI:', error));
  backendProcess.once('close', (code, signal) => {
    if (!quitting) console.error(`FastAPI stopped unexpectedly (code ${code}, signal ${signal})`);
  });
}

function stopBackend() {
  if (!backendProcess || backendProcess.killed) return;
  backendProcess.kill();
  backendProcess = null;
}

function showStartupFailure(error) {
  const message = String(error?.message || error).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const failureWindow = mainWindow || createWindow();
  failureWindow.loadURL(`data:text/html;charset=utf-8,<meta charset="utf-8"><title>Darkroom Controller</title><body style="font:16px sans-serif;background:%23101212;color:%23eee;padding:40px"><h2>控制端启动失败</h2><p>${message}</p><p>请检查 Python 依赖以及本机 TCP ${port} 和 UDP ${discoveryPort} 端口。</p></body>`);
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 980,
    minWidth: 900,
    minHeight: 680,
    backgroundColor: '#101212',
    title: 'Darkroom Controller',
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset',
      // Keep the close button's center equally inset from the left and top
      // window edges. Electron positions the traffic-light group from this
      // point, and the native buttons remain on one shared horizontal line.
      trafficLightPosition: { x: 20, y: 20 },
    } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'window-preload.cjs'),
    },
  });
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('http://') || target.startsWith('https://')) shell.openExternal(target);
    return { action: 'deny' };
  });
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  mainWindow = window;
  return window;
}

if (singleInstance) {
  app.whenReady().then(async () => {
    app.setAppUserModelId('org.darkroomsimulation.controller');
    const window = createWindow();
    try {
      startBackend();
      const response = await waitForEndpoint(`${url}/api/health`, result => result.status === 200 && result.body.service === 'darkroom-controller');
      if (response.body.ok !== true) throw new Error('FastAPI health check failed');
      if (!app.isPackaged) await waitForEndpoint(frontendUrl, result => result.status === 200);
      await window.loadURL(app.isPackaged ? url : frontendUrl);
      // The installed Android app first probes its own TCP 8765 over ADB.
      if (port === 8765 && !quitting) stopWatchingUsb = watchUsbReverse(port);
    } catch (error) {
      showStartupFailure(error);
    }
  });

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('before-quit', () => {
    quitting = true;
    stopWatchingUsb?.();
    stopBackend();
  });

  app.on('window-all-closed', () => app.quit());
}
