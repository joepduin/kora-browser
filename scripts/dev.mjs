import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function run(cmd, args, env = {}) {
  return spawn(cmd, args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  });
}

async function waitForPort(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const buildMain = run('node', ['scripts/build-main.mjs']);
  await new Promise((resolve, reject) => {
    buildMain.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`build-main exited ${code}`))));
  });

  const viteProc = run('npx', ['vite', '--port', '5173']);
  await waitForPort('http://localhost:5173');

  const electronBin = path.join(
    rootDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron'
  );
  const electronProc = run(electronBin, ['.'], {
    KORA_DEV_URL: 'http://localhost:5173',
  });

  const cleanup = () => {
    viteProc.kill();
    electronProc.kill();
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  electronProc.on('exit', (code) => {
    viteProc.kill();
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
