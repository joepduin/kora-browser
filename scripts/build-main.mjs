import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function resolveGitSha() {
  if (process.env.KORA_BUILD_COMMIT) {
    return process.env.KORA_BUILD_COMMIT.trim();
  }
  try {
    return execSync('git rev-parse HEAD', { cwd: rootDir, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return 'dev';
  }
}

async function buildMain() {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const commitSha = resolveGitSha();
  const buildInfo = {
    version: process.env.KORA_BUILD_VERSION || pkg.version || '1.0.0',
    commitSha,
    shortSha: commitSha === 'dev' ? 'dev' : commitSha.slice(0, 7),
    builtAt: new Date().toISOString(),
    repoOwner: process.env.KORA_REPO_OWNER || 'joepduin',
    repoName: process.env.KORA_REPO_NAME || 'kora-browser',
  };

  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/main/index.ts')],
    outfile: path.join(rootDir, 'dist/main/index.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    define: {
      __KORA_BUILD_INFO__: JSON.stringify(buildInfo),
    },
    sourcemap: false,
    logLevel: 'info',
  });

  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/main/preload.ts')],
    outfile: path.join(rootDir, 'dist/preload/index.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: false,
    logLevel: 'info',
  });
}

buildMain().catch((err) => {
  console.error(err);
  process.exit(1);
});
