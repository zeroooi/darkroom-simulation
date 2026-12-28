const { spawnSync } = require('node:child_process');

const candidates = process.env.PYTHON_BIN
  ? [process.env.PYTHON_BIN]
  : process.platform === 'win32'
    ? ['backend/.venv/Scripts/python.exe', 'python']
    : ['backend/.venv/bin/python', 'python3', 'python'];
let result = null;
for (const command of candidates) {
  result = spawnSync(command, ['-m', 'pytest', 'backend/tests', '-q'], { stdio: 'inherit' });
  if (!result.error) break;
}
if (!result || result.error || result.status !== 0) process.exit(result?.status || 1);
