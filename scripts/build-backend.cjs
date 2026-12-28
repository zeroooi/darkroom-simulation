const { spawnSync } = require('node:child_process');

const candidates = process.env.PYTHON_BIN
  ? [process.env.PYTHON_BIN]
  : process.platform === 'win32' ? ['python'] : ['python3', 'python'];
let result = null;
for (const command of candidates) {
  result = spawnSync(command, [
    '-m', 'PyInstaller', '--clean', '--noconfirm', 'backend/darkroom-api.spec',
    '--distpath', 'backend/dist', '--workpath', 'backend/build',
  ], { stdio: 'inherit', shell: false });
  if (!result.error) break;
}
if (!result || result.error || result.status !== 0) process.exit(result?.status || 1);
