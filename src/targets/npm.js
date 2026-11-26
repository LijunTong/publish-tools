import { inspectNpmPackage, versionExists, publishToNpm, REGISTRY } from '../vendor/market/npm.js';
import { humanBytes } from '../lib/proc.js';
import { withDefaults } from './shared.js';

export function npmFields(ctx) {
  const scoped = String(ctx.pkg?.name || '').startsWith('@');
  return [
    {
      key: 'access',
      label: '可见性',
      type: 'select',
      default: 'public',
      options: [
        { value: 'public', label: 'public · 所有人可见' },
        { value: 'restricted', label: 'restricted · 仅授权者（需付费账号）' },
      ],
      hint: scoped ? '这是 scoped 包，默认公开' : '非 scoped 包只能是 public',
    },
  ];
}

async function checkVersion(name, version) {
  try {
    const exists = await versionExists(name, version);
    return { ok: true, exists };
  } catch (err) {
    return { ok: false, exists: false, error: err?.message || String(err) };
  }
}

const target = {
  id: 'npm',
  title: '发布到 npm',
  blurb: '把当前版本推到 npm registry，一条命令的输出会实时显示。',
  requires: ['npm'],

  detect(ctx) {
    if (!ctx.pkg) return { ok: false, reason: '不是 Node 项目（没有 package.json）' };
    const pkg = ctx.pkg;
    if (pkg.private === true) return { ok: false, reason: 'package.json 标了 "private": true，不能发布' };
    if (!pkg.name || !pkg.version) return { ok: false, reason: 'package.json 缺少 name 或 version' };
    if (String(pkg.name).startsWith('@') && !pkg.publishConfig) {
      return { ok: true };
    }
    return { ok: true };
  },

  fields(ctx) {
    return npmFields(ctx);
  },

  async inspect(ctx, options) {
    const resolved = withDefaults(npmFields(ctx), options);
    const items = [];
    const push = (level, title, detail) => items.push({ level, title, ...(detail ? { detail } : {}) });

    const pkg = ctx.pkg || {};
    push('ok', `包名 ${pkg.name}`);
    push('ok', `版本 ${pkg.version}`);

    let pack = null;
    try {
      pack = await inspectNpmPackage(ctx.dir);
      push('ok', `打包内容 ${pack.files} 个文件，约 ${humanBytes(pack.size)}`);
    } catch (err) {
      push('block', 'npm pack 预演失败', err?.message || String(err));
    }

    if (pack) {
      const check = await checkVersion(pack.name, pack.version);
      if (!check.ok) push('warn', '查不到 npm registry', check.error);
      else if (check.exists) push('block', `${pack.name}@${pack.version} 已经发布过了`, '改个版本号再发，或换个版本');
      else push('ok', '这个版本号在 npm 上还没被占用');
    }

    if (pkg.private === true) push('block', 'package.json 是 private，不能发布');
    if (resolved.access === 'restricted' && !String(pkg.name || '').startsWith('@')) {
      push('block', '非 scoped 包不能设为 restricted');
    }

    return { items, ready: !items.some((item) => item.level === 'block'), options: resolved };
  },

  async steps(ctx, options) {
    const resolved = withDefaults(npmFields(ctx), options);

    return [
      {
        key: 'npm/preflight',
        title: '核对包内容',
        async run(innerCtx, api) {
          const pack = await inspectNpmPackage(innerCtx.dir);
          api.log(`${pack.name}@${pack.version} · ${pack.files} 个文件 · ${humanBytes(pack.size)}`);
          const check = await checkVersion(pack.name, pack.version);
          if (!check.ok) {
            api.log(`查不到 registry（${check.error}），继续发布`, 'warn');
          } else if (check.exists) {
            throw new Error(`${pack.name}@${pack.version} 已经发布过，先改版本号`);
          }
          innerCtx.npmPack = pack;
        },
      },
      {
        key: 'npm/publish',
        title: '上传到 npm',
        async run(innerCtx, api) {
          const info = innerCtx.npmPack || (await inspectNpmPackage(innerCtx.dir));
          api.log(`npm publish --access ${resolved.access}`);
          const result = await publishToNpm({
            dir: innerCtx.dir,
            access: resolved.access === 'restricted' ? 'restricted' : 'public',
            registry: REGISTRY,
          });
          const text = `${result.stdout}\n${result.stderr}`.trim();
          if (text) {
            for (const line of text.split(/\r?\n/)) {
              if (line.trim()) api.log(line);
            }
          }
          api.link(`https://www.npmjs.com/package/${info.name}/v/${info.version}`, '查看 npm 包');
          api.undo({ kind: 'npm-publish', name: info.name, version: info.version });
        },
      },
    ];
  },

  /**
   * 回滚：npm 没有「撤销发布」的接口，只能 unpublish；
   * 它有 72 小时限制、还可能被别的包依赖，所以只给命令，不自动执行。
   */
  rollback({ records = [] }) {
    const manual = [];
    for (const record of records) {
      if (record.kind !== 'npm-publish') continue;
      manual.push(
        `npm unpublish ${record.name}@${record.version} —— 发布后 72 小时内、且没有别的包依赖这个版本才允许删；`,
        `不确定就先打标记：npm deprecate ${record.name}@${record.version} "这个版本有问题，请用新版本"`,
      );
    }
    return {
      canAuto: false,
      auto: [],
      manual,
      note: 'npm 的包一旦发出去就撤不干净，只能 unpublish 或 deprecate，必须你自己执行。',
    };
  },

  summary() {
    return '已发布到 npm';
  },
};

export default target;
