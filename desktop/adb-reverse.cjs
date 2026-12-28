const { execFile } = require('node:child_process');
const { constants, accessSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const DEVICE_ENDPOINT = 'tcp:8765';

function findAdb(env = process.env, platform = process.platform, home = homedir()) {
  const executable = platform === 'win32' ? 'adb.exe' : 'adb';
  const sdkPaths = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    platform === 'darwin' && path.join(home, 'Library', 'Android', 'sdk'),
    platform === 'win32' && env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk'),
    path.join(home, 'Android', 'Sdk'),
  ].filter(Boolean).map(sdk => path.join(sdk, 'platform-tools', executable));
  const candidates = env.DARKROOM_ADB ? [env.DARKROOM_ADB] : [
    ...(env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, executable)),
    ...sdkPaths,
    path.join(home, 'platform-tools', executable),
    path.join(home, 'software', 'platform-tools', executable),
    ...(['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map(dir => path.join(dir, executable))),
  ];
  return candidates.find(candidate => {
    if (!path.isAbsolute(candidate)) return false;
    try { accessSync(candidate, constants.X_OK); return true; } catch { return false; }
  });
}

async function ensureUsbReverse(adb, port, run = execute) {
  const options = { timeout: 2500, windowsHide: true };
  const hostEndpoint = `tcp:${port}`;
  const { stdout } = await run(adb, ['devices', '-l'], options);
  const devices = stdout.split(/\r?\n/).flatMap(line => {
    const [serial, state, ...metadata] = line.trim().split(/\s+/);
    return state === 'device' && metadata.some(item => item.startsWith('usb:')) ? [serial] : [];
  });
  for (const serial of devices) {
    const target = ['-s', serial, 'reverse'];
    try {
      const { stdout: mappings } = await run(adb, [...target, '--list'], options);
      const assigned = mappings.split(/\r?\n/).some(line =>
        line.trim().split(/\s+/).slice(-2)[0] === DEVICE_ENDPOINT);
      if (!assigned) await run(adb, [...target, '--no-rebind', DEVICE_ENDPOINT, hostEndpoint], options);
    } catch {
      // A device can be unplugged between enumeration and setting the reverse port.
    }
  }
}

function watchUsbReverse(port) {
  let busy = false;
  const check = async () => {
    if (busy) return;
    const adb = findAdb();
    if (!adb) return;
    busy = true;
    try { await ensureUsbReverse(adb, port); } catch {
      // ADB is optional and LAN auto-discovery works independently.
    } finally { busy = false; }
  };
  void check();
  const timer = setInterval(check, 3000);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { findAdb, ensureUsbReverse, watchUsbReverse };
