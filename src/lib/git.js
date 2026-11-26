import { execText } from './proc.js';

export function parseGitHubRemote(remote) {
  if (!remote) return null;
  const patterns = [
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
    /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
    /^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
  ];
  for (const re of patterns) {
    const m = re.exec(remote.trim());
    if (m) return { owner: m[1], repo: m[2], slug: `${m[1]}/${m[2]}` };
  }
  return null;
}

const GIT_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: 'echo',
  LC_ALL: 'C.UTF-8',
};

async function git(dir, args, timeoutMs = 15000) {
  return execText('git', ['-C', dir, ...args], { env: GIT_ENV, timeoutMs });
}

export async function readGit(dir) {
  const inside = await git(dir, ['rev-parse', '--is-inside-work-tree'], 8000);
  if (!inside.ok || inside.stdout !== 'true') {
    return { isRepo: false, remote: '', github: null, branch: '', defaultBranch: '', dirty: false };
  }

  const [top, remoteRes, branchRes, statusRes, headRes] = [
    await git(dir, ['rev-parse', '--show-toplevel']),
    await git(dir, ['config', '--get', 'remote.origin.url']),
    await git(dir, ['branch', '--show-current']),
    await git(dir, ['status', '--porcelain']),
    await git(dir, ['rev-parse', 'HEAD']),
  ];

  const topLevel = top.ok ? top.stdout : dir;
  const remote = remoteRes.ok ? remoteRes.stdout : '';
  const branch = branchRes.ok ? branchRes.stdout : '';
  const dirty = statusRes.ok ? statusRes.stdout.length > 0 : false;
  const head = headRes.ok ? headRes.stdout : '';

  const upstreamRes = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 8000);
  const upstream = upstreamRes.ok ? upstreamRes.stdout : '';

  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const counts = await git(dir, ['rev-list', '--left-right', '--count', '@{u}...HEAD'], 8000);
    if (counts.ok) {
      const [b, a] = counts.stdout.split(/\s+/).map((n) => Number(n) || 0);
      behind = b;
      ahead = a;
    }
  }

  let defaultBranch = '';
  const symref = await git(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', '--short'], 8000);
  if (symref.ok && symref.stdout) defaultBranch = symref.stdout.replace(/^origin\//, '');
  if (!defaultBranch) {
    for (const candidate of ['main', 'master']) {
      const exists = await git(dir, ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`], 8000);
      if (exists.ok) {
        defaultBranch = candidate;
        break;
      }
    }
  }
  if (!defaultBranch) defaultBranch = branch || 'main';

  const branchList = await git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], 8000);
  const branches = branchList.ok
    ? branchList.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : [];

  const lastTagRes = await git(dir, ['describe', '--tags', '--abbrev=0', '--match', 'v*'], 8000);
  const lastTag = lastTagRes.ok ? lastTagRes.stdout : '';

  return {
    isRepo: true,
    topLevel,
    remote,
    github: parseGitHubRemote(remote),
    branch,
    defaultBranch,
    branches,
    dirty,
    dirtyCount: dirty ? statusRes.stdout.split(/\r?\n/).filter(Boolean).length : 0,
    head,
    upstream,
    ahead,
    behind,
    lastTag,
    isRepoSelf: samePath(topLevel, dir),
  };
}

export function samePath(a, b) {
  if (!a || !b) return false;
  const norm = (p) => {
    let out = String(p).replace(/[\\/]+$/, '');
    if (process.platform === 'win32') out = out.toLowerCase().replace(/\//g, '\\');
    return out;
  };
  return norm(a) === norm(b);
}

/** tag 现在指向哪里：'head' | 'other' | ''（不存在） */
export async function tagState(dir, tag) {
  const res = await git(dir, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], 8000);
  if (!res.ok || !res.stdout) return { exists: false, pointsTo: '' };
  const headRes = await git(dir, ['rev-parse', 'HEAD'], 8000);
  return { exists: true, pointsTo: res.stdout, isHead: res.stdout === headRes.stdout };
}
