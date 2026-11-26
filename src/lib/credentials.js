import { existsSync } from 'node:fs';
import path from 'node:path';
import { execText } from './proc.js';
import { parseGitHubRemote, readGit } from './git.js';
import { DATA_DIR } from './paths.js';

const cache = new Map();
const TTL = { github: 5 * 60_000, npm: 60_000 };

function cached(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value);
  return producer().then((value) => {
    cache.set(key, { at: Date.now(), value });
    return value;
  });
}

export function clearCredentialCache() {
  cache.clear();
}

/** GitHub：环境变量 → GH_TOKEN → gh CLI → git credential */
export async function githubCredentials() {
  return cached('github', TTL.github, async () => {
    const fromEnv = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (fromEnv) {
      const login = await ghLogin(fromEnv);
      return { ok: true, source: process.env.GITHUB_TOKEN ? 'GITHUB_TOKEN' : 'GH_TOKEN', login: login || '', token: fromEnv };
    }

    const ghToken = await execText('gh', ['auth', 'token'], { timeoutMs: 12000 });
    if (ghToken.ok && ghToken.stdout) {
      const login = await ghLogin(ghToken.stdout);
      return { ok: true, source: 'gh', login: login || '', token: ghToken.stdout };
    }

    const filled = await execText('git', ['credential', 'fill'], {
      timeoutMs: 12000,
      input: 'protocol=https\nhost=github.com\n\n',
    });
    if (filled.ok && filled.stdout) {
      const line = filled.stdout.split(/\r?\n/).find((l) => l.startsWith('password='));
      const user = filled.stdout.split(/\r?\n/).find((l) => l.startsWith('username='));
      if (line) {
        return {
          ok: true,
          source: 'git-credential',
          login: user ? user.slice('username='.length) : '',
          token: line.slice('password='.length),
        };
      }
    }

    return {
      ok: false,
      source: '',
      login: '',
      token: '',
      error: '没有找到 GitHub 凭据',
      hint: '安装 GitHub CLI 并执行 gh auth login，或设置 GITHUB_TOKEN 环境变量',
    };
  });
}

async function ghLogin(token) {
  const res = await execText('gh', ['api', 'user', '--jq', '.login'], {
    timeoutMs: 12000,
    env: { GH_TOKEN: token },
  });
  return res.ok ? res.stdout : '';
}

/** npm：npm whoami；未登录时给"去终端登录"的指引 */
export async function npmCredentials() {
  return cached('npm', TTL.npm, async () => {
    const who = await execText('npm', ['whoami'], {
      timeoutMs: 20000,
      env: { npm_config_update_notifier: 'false', npm_config_fund: 'false' },
    });
    if (who.ok && who.stdout) {
      return { ok: true, source: 'npm-cli', login: who.stdout.split(/\r?\n/)[0].trim(), token: '' };
    }
    return {
      ok: false,
      source: '',
      login: '',
      token: '',
      error: 'npm 还没有登录',
      hint: '在终端执行 npm login，然后点"重新检测"',
      needsTerminal: true,
    };
  });
}

export async function credentialStatus() {
  const [github, npm] = await Promise.all([githubCredentials(), npmCredentials()]);
  return {
    github: { ok: github.ok, source: github.source, login: github.login, hint: github.hint || '', error: github.error || '' },
    npm: { ok: npm.ok, source: npm.source, login: npm.login, hint: npm.hint || '', error: npm.error || '' },
  };
}

export async function tokenFor(provider) {
  if (provider === 'github') {
    const cred = await githubCredentials();
    return cred.ok ? cred.token : '';
  }
  if (provider === 'npm') {
    const cred = await npmCredentials();
    return cred.ok ? cred.token : '';
  }
  const custom = process.env[`PUBLISH_TOOLS_TOKEN_${String(provider).toUpperCase()}`];
  return custom || '';
}

/** 找项目里的图标文件（相对项目根的 POSIX 路径） */
export function findIconFile(dir) {
  const candidates = [
    'build/icon.png',
    'public/icon.png',
    'assets/icon.png',
    'icon.png',
    'build/icon.ico',
    'public/favicon.png',
  ];
  for (const rel of candidates) {
    if (existsSync(path.join(dir, rel))) return rel;
  }
  return '';
}

/** npm/gh 都在子进程里跑，DATA_DIR 作为它们的 cwd，避免污染项目目录 */
export function neutralCwd() {
  return DATA_DIR;
}

export { parseGitHubRemote, readGit };
