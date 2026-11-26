import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { anyMatch, expandGlobs, firstMatch, listNames, DETECT_SKIP, matchGlob, toPosix } from './glob.js';

/**
 * 语言档案：把「怎么认出这个项目、版本写在哪、怎么打包、产物在哪」全部变成数据。
 * 内置预设只是默认值，用户可以在界面里覆盖任意字段（settings.languages）。
 */

export const PLACEHOLDERS = [
  '{dir}',
  '{project}',
  '{version}',
  '{name}',
  '{out}',
  '{pkgBuildOutput}',
];

const JSON_SOURCE = { source: 'json', path: 'version' };

/** 内置语言预设（顺序即界面默认顺序） */
export const BUILTIN = [
  {
    id: 'node',
    title: 'Node / Electron',
    short: 'NODE',
    color: '#4ade80',
    priority: 50,
    detect: { any: ['package.json'], maxDepth: 0 },
    version: { source: 'json', file: 'package.json', path: 'version' },
    name: { source: 'json', path: ['productName', 'name'] },
    description: { source: 'json', path: 'description' },
    recipes: [
      {
        id: 'electron',
        label: '安装包（electron-builder）',
        when: { pkgPath: 'build' },
        commands: [
          { run: 'npm run typecheck', when: { script: 'typecheck' } },
          { run: 'npm run build', when: { script: 'build' } },
          'npx electron-builder --win nsis --publish never --config.npmRebuild=false',
        ],
        artifacts: [
          '{pkgBuildOutput}/*-{version}.exe',
          '{pkgBuildOutput}/*-{version}.exe.blockmap',
          '{pkgBuildOutput}/latest.yml',
        ],
      },
      {
        id: 'npm-build',
        label: '构建产物（npm run build）',
        when: { script: 'build' },
        commands: [{ run: 'npm run build', when: { script: 'build' } }],
        artifacts: ['dist/**/*'],
      },
      {
        // 兜底：没有构建脚本的 Node 项目也得能产出一个文件交给发布平台
        id: 'tarball',
        label: '源码包（npm pack）',
        commands: ['npm pack --pack-destination "{out}"'],
        artifacts: ['{out}/*.tgz'],
      },
    ],
  },
  {
    id: 'dotnet',
    title: '.NET',
    short: 'NET',
    color: '#818cf8',
    priority: 70,
    detect: { any: ['*.csproj', '*.sln', '*.slnx', '**/*.csproj'], maxDepth: 2 },
    version: {
      source: 'regex',
      file: ['**/*.csproj', '*.csproj'],
      patterns: ['<Version>([^<]+)</Version>', '<FileVersion>([^<]+)</FileVersion>'],
      fallback: '',
    },
    name: { pattern: '<AssemblyName>([^<]+)</AssemblyName>' },
    description: { pattern: '<Description>([^<]+)</Description>' },
    recipes: [
      {
        id: 'portable',
        label: '便携版 zip（dotnet publish）',
        commands: ['dotnet publish "{project}" -c Release -o "{out}"'],
        archive: { name: '{name}-{version}.zip', dir: '{out}' },
      },
      {
        id: 'project-script',
        label: '项目自带脚本（build.bat / pack-dist.ps1）',
        when: { file: ['build.bat', 'tools/pack-dist.ps1'] },
        commands: [
          { run: 'cmd /c build.bat', when: { file: 'build.bat' } },
          {
            run: 'powershell -NoProfile -ExecutionPolicy Bypass -File "tools/pack-dist.ps1"',
            when: { file: 'tools/pack-dist.ps1' },
          },
        ],
        artifacts: ['**/*.zip'],
      },
    ],
  },
  {
    id: 'java-maven',
    title: 'Java（Maven）',
    short: 'MVN',
    color: '#f97316',
    priority: 72,
    detect: { any: ['pom.xml'], maxDepth: 0 },
    version: {
      source: 'regex',
      file: 'pom.xml',
      patterns: ['<version>([^<]+)</version>'],
      ignore: ['<parent>[\\s\\S]*?</parent>', '<dependencies>[\\s\\S]*?</dependencies>'],
      fallback: '',
    },
    name: { pattern: '<artifactId>([^<]+)</artifactId>', ignore: ['<parent>[\\s\\S]*?</parent>'] },
    description: { pattern: '<description>([^<]+)</description>' },
    recipes: [
      {
        id: 'jar',
        label: 'JAR（mvn package）',
        commands: [
          { run: 'mvnw.cmd -B -DskipTests package', when: { file: 'mvnw.cmd' } },
          { run: 'mvn -B -DskipTests package', when: { none: ['mvnw.cmd', 'mvnw'] } },
        ],
        artifacts: ['target/*.jar', '!target/*-sources.jar', '!target/*-javadoc.jar'],
      },
    ],
  },
  {
    id: 'java-gradle',
    title: 'Java（Gradle）',
    short: 'GRD',
    color: '#fb7185',
    priority: 72,
    detect: { any: ['build.gradle', 'build.gradle.kts'], maxDepth: 0 },
    version: {
      source: 'regex',
      file: ['build.gradle', 'build.gradle.kts'],
      patterns: ["(?m)^\\s*version\\s*=\\s*['\"]([^'\"]+)['\"]", "(?m)^\\s*version\\s+['\"]([^'\"]+)['\"]"],
      fallback: '',
    },
    description: { pattern: "(?m)^\\s*description\\s*=\\s*['\"]([^'\"]+)['\"]" },
    recipes: [
      {
        id: 'jar',
        label: 'JAR（gradle build）',
        commands: [
          { run: 'gradlew.bat build -x test', when: { file: 'gradlew.bat' } },
          { run: 'gradle build -x test', when: { none: ['gradlew.bat', 'gradlew'] } },
        ],
        artifacts: ['build/libs/*.jar', '!build/libs/*-sources.jar'],
      },
    ],
  },
  {
    id: 'python',
    title: 'Python',
    short: 'PY',
    color: '#facc15',
    priority: 60,
    detect: { any: ['pyproject.toml', 'setup.py', 'requirements.txt', 'Pipfile'], maxDepth: 0 },
    version: {
      source: 'regex',
      file: ['pyproject.toml', 'setup.py'],
      patterns: [
        "(?m)^\\s*version\\s*=\\s*[\"']([^\"']+)[\"']",
        "(?m)^\\s*__version__\\s*=\\s*[\"']([^\"']+)[\"']",
      ],
      fallback: '',
    },
    name: { source: 'dir' },
    description: { pattern: "(?m)^\\s*description\\s*=\\s*[\"']([^\"']+)[\"']" },
    recipes: [
      {
        id: 'wheel',
        label: 'wheel / sdist（python -m build）',
        commands: ['python -m build'],
        artifacts: ['dist/*.whl', 'dist/*.tar.gz'],
      },
    ],
  },
  {
    id: 'rust',
    title: 'Rust',
    short: 'RS',
    color: '#fb923c',
    priority: 65,
    detect: { any: ['Cargo.toml'], maxDepth: 0 },
    version: {
      source: 'regex',
      file: 'Cargo.toml',
      patterns: ['(?m)^version\\s*=\\s*"([^"]+)"'],
      fallback: '',
    },
    name: { pattern: '(?m)^name\\s*=\\s*"([^"]+)"' },
    description: { pattern: '(?m)^description\\s*=\\s*"([^"]+)"' },
    recipes: [
      {
        id: 'release',
        label: 'release 可执行文件（cargo build）',
        commands: ['cargo build --release'],
        artifacts: ['target/release/{name}.exe', 'target/release/{name}'],
      },
    ],
  },
  {
    id: 'go',
    title: 'Go',
    short: 'GO',
    color: '#22d3ee',
    priority: 62,
    detect: { any: ['go.mod'], maxDepth: 0 },
    version: { source: 'git-tag', fallback: '' },
    name: { source: 'dir' },
    recipes: [
      {
        id: 'binary',
        label: '可执行文件（go build）',
        commands: ['go build -trimpath -o "{out}/{name}.exe" .'],
        artifacts: ['{out}/*'],
      },
    ],
  },
  {
    id: 'php',
    title: 'PHP（Composer）',
    short: 'PHP',
    color: '#a78bfa',
    priority: 55,
    detect: { any: ['composer.json'], maxDepth: 0 },
    version: { source: 'git-tag', fallback: '' },
    name: { source: 'json', path: 'name' },
    description: { source: 'json', path: 'description' },
    recipes: [
      {
        id: 'zip',
        label: '源码包 zip',
        commands: ['composer install --no-dev --optimize-autoloader'],
        archive: {
          name: '{name}-{version}.zip',
          dir: '{dir}',
          exclude: ['node_modules', '.git', 'vendor/bin', 'tests'],
        },
      },
    ],
  },
  {
    id: 'ruby',
    title: 'Ruby',
    short: 'RB',
    color: '#f472b6',
    priority: 55,
    detect: { any: ['*.gemspec', 'Gemfile'], maxDepth: 0 },
    version: {
      source: 'regex',
      file: '*.gemspec',
      patterns: ["(?m)^\\s*\\w+\\.version\\s*=\\s*['\"]([^'\"]+)['\"]"],
      fallback: '',
    },
    name: { source: 'dir' },
    recipes: [
      { id: 'gem', label: 'gem 包（gem build）', commands: ['gem build "{project}"'], artifacts: ['*.gem'] },
    ],
  },
  {
    id: 'cpp-cmake',
    title: 'C / C++（CMake）',
    short: 'C++',
    color: '#60a5fa',
    priority: 60,
    detect: { any: ['CMakeLists.txt'], maxDepth: 0 },
    version: {
      source: 'regex',
      file: 'CMakeLists.txt',
      patterns: ['(?i)project\\s*\\(\\s*[A-Za-z0-9_.-]+\\s+VERSION\\s+([0-9][0-9.]*)'],
      fallback: '',
    },
    name: { pattern: '(?i)project\\s*\\(\\s*([A-Za-z0-9_.-]+)' },
    recipes: [
      {
        id: 'release',
        label: 'Release 构建',
        commands: ['cmake -B build -DCMAKE_BUILD_TYPE=Release', 'cmake --build build --config Release'],
        artifacts: ['build/**/*.exe', 'build/**/*.dll', 'build/**/*.so', 'build/**/*.dylib'],
      },
    ],
  },
];

/** 「自定义」语言的新建模板 */
export const BLANK_PROFILE = {
  id: 'custom',
  title: '自定义语言',
  short: 'NEW',
  color: '#94a3b8',
  priority: 40,
  detect: { any: ['*.sln'], maxDepth: 2 },
  version: { source: 'regex', file: '*.txt', patterns: ['version\\s*[:=]\\s*([0-9][0-9.]*)'], fallback: '1.0.0' },
  recipes: [
    {
      id: 'zip',
      label: '源码包 zip',
      commands: [],
      artifacts: [],
    },
  ],
};

export const COLORS = ['#4ade80', '#38bdf8', '#818cf8', '#f97316', '#f472b6', '#facc15', '#94a3b8'];

/* --------------------------------- 合并 / 校验 -------------------------------- */

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return [];
  return [value];
}

function mergeProfile(base, patch) {
  const out = { ...base, ...patch };
  out.detect = { ...(base.detect || {}), ...(patch.detect || {}) };
  out.version = { ...(base.version || {}), ...(patch.version || {}) };
  out.name = { ...(base.name || {}), ...(patch.name || {}) };
  out.description = { ...(base.description || {}), ...(patch.description || {}) };
  out.recipes = Array.isArray(patch.recipes) ? patch.recipes.map(normalizeRecipe) : (base.recipes || []).map(normalizeRecipe);
  return out;
}

function normalizeRecipe(recipe, index) {
  const item = recipe && typeof recipe === 'object' ? recipe : {};
  return {
    id: String(item.id || `recipe-${index + 1}`),
    label: String(item.label || `打包方式 ${index + 1}`),
    when: item.when && typeof item.when === 'object' ? item.when : undefined,
    commands: asArray(item.commands)
      .map((entry) => (typeof entry === 'string' ? { run: entry } : entry))
      .filter((entry) => entry && typeof entry.run === 'string' && entry.run.trim())
      .map((entry) => ({ run: String(entry.run), when: entry.when || undefined })),
    artifacts: asArray(item.artifacts).filter((entry) => typeof entry === 'string' && entry.trim()),
    archive: item.archive && typeof item.archive === 'object' ? item.archive : undefined,
  };
}

/** 内置 ← overrides ← custom，再去掉 disabled */
export function mergeProfiles(languages = {}) {
  const overrides = languages.overrides && typeof languages.overrides === 'object' ? languages.overrides : {};
  const custom = Array.isArray(languages.custom) ? languages.custom : [];
  const disabled = new Set(asArray(languages.disabled).map((id) => String(id)));
  const map = new Map();

  for (const preset of BUILTIN) {
    const patch = overrides[preset.id];
    const merged = patch ? mergeProfile(preset, patch) : mergeProfile(preset, {});
    map.set(merged.id, { ...merged, builtin: true, overridden: Boolean(patch) });
  }
  for (const raw of custom) {
    if (!raw || typeof raw !== 'object' || !raw.id) continue;
    const id = String(raw.id);
    const base = map.get(id) || { ...BLANK_PROFILE, custom: true };
    const merged = mergeProfile(base, raw);
    map.set(id, { ...merged, id, builtin: Boolean(base.builtin), overridden: true, custom: true });
  }
  return [...map.values()]
    .filter((profile) => !disabled.has(profile.id))
    .sort((a, b) => (b.priority || 0) - (a.priority || 0) || BUILTIN.findIndex((p) => p.id === b.id) - BUILTIN.findIndex((p) => p.id === a.id));
}

export function listLanguages(languages) {
  const active = mergeProfiles(languages);
  const disabled = new Set(asArray(languages?.disabled).map(String));
  const all = [...BUILTIN.map((p) => ({ id: p.id, title: p.title, builtin: true }))];
  const custom = Array.isArray(languages?.custom) ? languages.custom : [];
  for (const item of custom) {
    if (!item?.id || all.some((p) => p.id === String(item.id))) continue;
    all.push({ id: String(item.id), title: String(item.title || item.id), builtin: false });
  }
  return all.map((entry) => {
    const profile = active.find((p) => p.id === entry.id);
    return {
      ...(profile || { id: entry.id, title: entry.title, short: '?', color: '#94a3b8', detect: { any: [] }, recipes: [] }),
      builtin: entry.builtin,
      enabled: Boolean(profile) && !disabled.has(entry.id),
      disabled: disabled.has(entry.id),
    };
  });
}

/** 校验档案，返回人能看懂的字段级错误 */
export function validateProfile(input) {
  const errors = [];
  const profile = input && typeof input === 'object' ? input : {};
  const id = String(profile.id || '').trim();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
    errors.push({ field: 'id', message: '标识只能是小写字母、数字和短横线（1-32 位），例如 my-lang' });
  }
  if (!String(profile.title || '').trim()) errors.push({ field: 'title', message: '显示名不能为空' });
  const shorts = String(profile.short || '').trim();
  if (shorts.length > 6) errors.push({ field: 'short', message: '缩写最多 6 个字符' });

  const detectAny = asArray(profile.detect?.any).filter((item) => String(item || '').trim());
  if (!detectAny.length) errors.push({ field: 'detect.any', message: '至少要有一条识别规则（文件名或 glob）' });
  for (const pattern of detectAny) {
    if (String(pattern).includes('..')) errors.push({ field: 'detect.any', message: `识别规则不能包含 ..：${pattern}` });
  }

  const versionSource = String(profile.version?.source || 'none');
  if (!['json', 'regex', 'git-tag', 'fixed', 'none'].includes(versionSource)) {
    errors.push({ field: 'version.source', message: '版本来源只能是 json / regex / git-tag / fixed / none' });
  }
  if (versionSource === 'json' || versionSource === 'regex') {
    if (!asArray(profile.version?.file).filter(Boolean).length) {
      errors.push({ field: 'version.file', message: '要读版本就必须指定版本文件（glob）' });
    }
    if (versionSource === 'regex') {
      const patterns = asArray(profile.version?.patterns).filter(Boolean);
      if (!patterns.length) errors.push({ field: 'version.patterns', message: '正则至少一条，且要有一个捕获组' });
      for (const pattern of patterns) {
        try {
          const re = compileRegex(pattern);
          if (!re.source.includes('(')) errors.push({ field: 'version.patterns', message: `正则里要有捕获组：${pattern}` });
        } catch (err) {
          errors.push({ field: 'version.patterns', message: `正则写错了（${err.message}）：${pattern}` });
        }
      }
      for (const pattern of asArray(profile.version?.ignore)) {
        try {
          compileRegex(pattern, 'gi');
        } catch (err) {
          errors.push({ field: 'version.ignore', message: `忽略正则写错了（${err.message}）：${pattern}` });
        }
      }
    }
  }

  for (const recipe of asArray(profile.recipes)) {
    const label = String(recipe?.label || recipe?.id || '(未命名)');
    for (const command of asArray(recipe?.commands)) {
      const run = typeof command === 'string' ? command : command?.run;
      if (!run || !String(run).trim()) continue;
      const unknown = String(run).match(/\{[\w]+[^}]*\}/g) || [];
      for (const token of unknown) {
        if (!PLACEHOLDERS.includes(token)) {
          errors.push({ field: 'recipes', message: `打包方式「${label}」里的 ${token} 不是可用变量，可用：${PLACEHOLDERS.join(' ')}` });
        }
      }
    }
  }
  return { ok: errors.length === 0, errors, profile };
}

/* -------------------------------- 识别 / 读信息 ------------------------------- */

function profileDepth(profile) {
  const depth = Number(profile?.detect?.maxDepth);
  return Number.isFinite(depth) && depth >= 0 ? Math.min(depth, 4) : 2;
}

/**
 * 编译用户写的正则：把开头 `(?m)` / `(?i)` / `(?im)` 这种内联开关转成 JS 的 flags。
 * （JS 不支持内联模式修饰符，但用户习惯这么写，所以这里做一次翻译。）
 */
export function compileRegex(pattern, extraFlags = '') {
  let text = String(pattern ?? '');
  let flags = `${extraFlags}`;
  const prefix = text.match(/^\(\?([ims]+)\)/);
  if (prefix) {
    for (const flag of prefix[1]) {
      if (!flags.includes(flag)) flags += flag;
    }
    text = text.slice(prefix[0].length);
  }
  if (!flags.includes('m') && !flags.includes('s')) flags += 'm';
  return new RegExp(text, flags);
}

/** 一个目录命中了哪些语言（按优先级排序） */
export async function detectCandidates(dir, profiles, options = {}) {
  const deepAllowed = options.deep !== false;
  const names = await listNames(dir);
  if (!names.length) return [];
  const hits = [];
  const maxDepth = Math.max(0, ...profiles.map((profile) => profileDepth(profile)));
  for (const profile of profiles) {
    const patterns = asArray(profile.detect?.any).filter(Boolean);
    if (!patterns.length) continue;
    let evidence = '';
    for (const pattern of patterns) {
      const hit = names.find((entry) => {
        if (pattern.includes('/')) return false;
        return matchGlob(entry.name, pattern);
      });
      if (hit) {
        evidence = hit.name;
        break;
      }
    }
    if (!evidence && deepAllowed && maxDepth > 0) {
      const deep = patterns.filter((pattern) => pattern.includes('/'));
      if (deep.length) {
        const found = await firstMatch(dir, deep, { maxDepth: profileDepth(profile), skip: DETECT_SKIP });
        if (found) evidence = toPosix(path.relative(dir, found));
      }
    }
    if (evidence) hits.push({ profile, evidence });
  }
  return hits;
}

export async function detectLanguage(dir, profiles, options = {}) {
  const hits = await detectCandidates(dir, profiles, options);
  return hits.length ? hits[0] : null;
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

function stripBom(text) {
  return text.replace(/^\uFEFF/, '');
}

function getPath(data, keys) {
  for (const key of asArray(keys)) {
    if (!key) continue;
    const value = String(key)
      .split('.')
      .reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), data);
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return '';
}

function maskIgnored(text, ignores) {
  let masked = text;
  for (const pattern of ignores) {
    try {
      masked = masked.replace(compileRegex(pattern, 'gi'), (match) => ' '.repeat(match.length));
    } catch {
      /* 非法正则已在校验阶段拦下 */
    }
  }
  return masked;
}

function firstRegexHit(text, patterns, ignores) {
  const masked = maskIgnored(text, ignores);
  for (const pattern of patterns) {
    let re;
    try {
      re = compileRegex(pattern);
    } catch {
      continue;
    }
    const match = re.exec(masked);
    if (!match) continue;
    const group = match[1] !== undefined ? match[1] : match[0];
    const offsetInMatch = match[1] !== undefined ? match[0].indexOf(match[1]) : 0;
    if (String(group).trim()) {
      return {
        value: String(group).trim(),
        index: match.index,
        matchText: match[0],
        groupText: match[1] !== undefined ? match[1] : '',
        groupOffset: offsetInMatch >= 0 ? offsetInMatch : 0,
        pattern,
      };
    }
  }
  return null;
}

function readField(dir, spec, { text, jsonData, profile }) {
  if (!spec) return '';
  const source = String(spec.source || (spec.pattern ? 'regex' : spec.path ? 'json' : 'dir'));
  if (source === 'dir') return path.basename(dir);
  if (source === 'json') return jsonData ? getPath(jsonData, spec.path) : '';
  if (source === 'regex') {
    if (!spec.pattern) return '';
    const hit = firstRegexHit(text, [spec.pattern], asArray(spec.ignore));
    return hit ? hit.value : '';
  }
  return '';
}

/**
 * 读一个项目的语言信息。
 * @param {{lastTag?:string}} opts git tag 用于 git-tag 版本来源
 */
export async function readProjectInfo(dir, profile, opts = {}) {
  const info = {
    name: path.basename(dir),
    version: '',
    description: '',
    file: '',
    source: profile?.version?.source || 'none',
  };
  if (!profile) return info;

  const filePatterns = asArray(profile.version?.file).filter(Boolean);
  if (filePatterns.length) {
    info.file = await firstMatch(dir, filePatterns, { maxDepth: profileDepth(profile), skip: DETECT_SKIP });
  }
  const text = info.file ? stripBom(await readText(info.file)) : '';

  let jsonData = null;
  if (text) {
    try {
      jsonData = JSON.parse(text);
    } catch {
      jsonData = null;
    }
  }

  const versionSpec = profile.version || {};
  if (versionSpec.source === 'json') {
    if (jsonData) info.version = getPath(jsonData, versionSpec.path || 'version');
  } else if (versionSpec.source === 'regex') {
    const hit = firstRegexHit(text, asArray(versionSpec.patterns), asArray(versionSpec.ignore));
    if (hit) info.version = hit.value;
  } else if (versionSpec.source === 'git-tag') {
    info.version = tagToVersion(opts.lastTag);
  } else if (versionSpec.source === 'fixed') {
    info.version = String(versionSpec.value || versionSpec.fallback || '');
  }
  if (!info.version) info.version = String(versionSpec.fallback || '');

  info.name = readField(dir, profile.name, { text, jsonData, profile }) || path.basename(dir);
  info.description = readField(dir, profile.description, { text, jsonData, profile });
  return info;
}

export function tagToVersion(tag) {
  const text = String(tag || '').trim();
  if (!text) return '';
  const match = text.match(/(\d+(?:\.\d+)*)/);
  return match ? match[1] : '';
}

/* --------------------------------- 版本号升级 -------------------------------- */

/** 按当前版本形态升一级：三段升到 3 位，.NET 那种四段升第 4 位 */
export function bumpVersionString(current, level) {
  const text = String(current || '').trim();
  const core = text.split(/[-+]/)[0];
  const parts = core.split('.').filter((part) => /^\d+$/.test(part)).map(Number);
  if (!parts.length) return { ok: false, reason: `版本号「${text || '(空)'}」不是数字版本，改不了` };
  const wide = parts.length >= 4;
  const target = wide ? 4 : 3;
  const nums = parts.slice(0, target);
  while (nums.length < target) nums.push(0);
  if (level === 'major') {
    nums[0] += 1;
    for (let i = 1; i < nums.length; i += 1) nums[i] = 0;
  } else if (level === 'minor') {
    nums[1] += 1;
    for (let i = 2; i < nums.length; i += 1) nums[i] = 0;
  } else {
    nums[nums.length - 1] += 1;
  }
  return { ok: true, version: nums.join('.'), wide };
}

/** 把新版本写回版本文件；git-tag / fixed 来源不改文件 */
export async function writeVersion(dir, profile, nextVersion) {
  const source = String(profile?.version?.source || 'none');
  if (source === 'git-tag' || source === 'fixed' || source === 'none') {
    return { ok: true, file: '', changed: false, reason: '这个语言不把版本写在文件里' };
  }
  const file = await firstMatch(dir, asArray(profile?.version?.file).filter(Boolean), {
    maxDepth: profileDepth(profile),
    skip: DETECT_SKIP,
  });
  if (!file) return { ok: false, file: '', changed: false, reason: '找不到版本文件' };
  const raw = await readFile(file, 'utf8');
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = stripBom(raw);

  if (source === 'json') {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, file, changed: false, reason: `${path.basename(file)} 不是合法 JSON` };
    }
    const keys = String(profile.version.path || 'version').split('.');
    let cursor = data;
    for (const key of keys.slice(0, -1)) {
      if (!cursor[key] || typeof cursor[key] !== 'object') return { ok: false, file, changed: false, reason: `JSON 里没有 ${profile.version.path}` };
      cursor = cursor[key];
    }
    cursor[keys[keys.length - 1]] = nextVersion;
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const body = JSON.stringify(data, null, 2).replace(/\n/g, eol) + eol;
    await writeFile(file, bom + body, 'utf8');
    return { ok: true, file, changed: true };
  }

  const hit = firstRegexHit(text, asArray(profile.version.patterns), asArray(profile.version.ignore));
  if (!hit || !hit.groupText) {
    return { ok: false, file, changed: false, reason: `${path.basename(file)} 里的版本正则没匹配到（或没有捕获组），改不了` };
  }
  const start = hit.index + hit.groupOffset;
  const updated = `${text.slice(0, start)}${nextVersion}${text.slice(start + hit.groupText.length)}`;
  await writeFile(file, bom + updated, 'utf8');
  return { ok: true, file, changed: true };
}

/* ------------------------------- 命令与产物展开 ------------------------------- */

export function expandPlaceholders(template, vars) {
  let text = String(template || '');
  for (const [key, value] of Object.entries(vars || {})) {
    text = text.split(`{${key}}`).join(String(value ?? ''));
  }
  return text;
}

/** 打包方式的「when」条件：script / file / pkgPath / none */
export async function conditionHolds(when, dir, pkg) {
  if (!when || typeof when !== 'object') return true;
  if (when.script) {
    const scripts = pkg?.scripts;
    if (!scripts || typeof scripts !== 'object' || !scripts[when.script]) return false;
  }
  if (when.pkgPath) {
    if (!pkg) return false;
    const value = String(when.pkgPath)
      .split('.')
      .reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), pkg);
    if (!value) return false;
  }
  if (when.file) {
    const hit = await firstMatch(dir, asArray(when.file), { maxDepth: 2, skip: DETECT_SKIP });
    if (!hit) return false;
  }
  if (Array.isArray(when.none) && when.none.length) {
    const hit = await firstMatch(dir, when.none, { maxDepth: 1, skip: DETECT_SKIP });
    if (hit) return false;
  }
  return true;
}

/** 拆出命令行里的可执行程序与参数，避免一律套 shell（Windows 下 npm/electron-builder 必须经 cmd） */
export function splitCommand(run) {
  const text = String(run || '').trim();
  const match = text.match(/^"([^"]+)"\s*(.*)$/) || text.match(/^(\S+)\s*(.*)$/);
  if (!match) return { command: text, args: [] };
  const rest = match[2] || '';
  const args = [];
  const re = /"([^"]*)"|(\S+)/g;
  let hit;
  while ((hit = re.exec(rest))) args.push(hit[1] !== undefined ? hit[1] : hit[2]);
  return { command: match[1], args };
}

/** 展开一个打包方式的命令（条件不满足的跳过） */
export async function resolveRecipeCommands(recipe, ctx, vars) {
  const out = [];
  for (const entry of recipe?.commands || []) {
    const run = typeof entry === 'string' ? entry : entry?.run;
    if (!run) continue;
    const ok = await conditionHolds(typeof entry === 'string' ? null : entry.when, ctx.dir, ctx.pkg);
    if (!ok) continue;
    out.push(expandPlaceholders(run, vars));
  }
  return out;
}

/**
 * 文件名里带的版本号（1.2 / 1.2.3 / 1.2.3.4）。
 *
 * 用它把上一次打包留下的旧安装包挑出去：electron-builder 的 release/ 目录
 * 会一直攒着历史版本，只按 *.exe 匹配就会把 1.0.0~1.0.4 全当成本次产物。
 */
const VERSION_TOKEN = /(?:^|[^\d.])(\d+\.\d+(?:\.\d+){0,3})(?!\d)/g;

export function versionTokensOf(file) {
  const tokens = [];
  for (const match of path.basename(String(file || '')).matchAll(VERSION_TOKEN)) tokens.push(match[1]);
  return tokens;
}

/**
 * 产物按版本过滤：
 * - 一个文件里没有版本号（latest.yml、通用名字）→ 保留；
 * - 文件里带着当前版本 → 保留；
 * - 文件里只有别的版本号 → 丢掉（那是以前打出来的东西）。
 * 一个「当前版本」的都没匹配上时不过滤，免得版本号写法不一致时把产物全清空。
 */
export function filterArtifactsByVersion(files, version) {
  const list = Array.isArray(files) ? files : [];
  const current = String(version || '').trim();
  if (!current || !list.length) return { files: list, dropped: [] };
  const tokens = new Map(list.map((file) => [file, versionTokensOf(file)]));
  if (![...tokens.values()].some((items) => items.includes(current))) return { files: list, dropped: [] };

  const filesKept = [];
  const dropped = [];
  for (const file of list) {
    const items = tokens.get(file) || [];
    if (!items.length || items.includes(current)) filesKept.push(file);
    else dropped.push(file);
  }
  return { files: filesKept, dropped };
}

/** 展开产物 glob（不存在的按空处理），并按当前版本把旧产物滤掉 */
export async function resolveArtifactCandidates(recipe, ctx, vars) {
  const patterns = (recipe?.artifacts || []).map((pattern) => expandPlaceholders(pattern, vars));
  if (!patterns.length) return { files: [], dropped: [] };
  const found = await expandGlobs(ctx.dir, patterns, { maxDepth: 6 });
  return filterArtifactsByVersion([...new Set(found)].sort(), vars?.version);
}

export async function resolveRecipeArtifacts(recipe, ctx, vars) {
  const { files } = await resolveArtifactCandidates(recipe, ctx, vars);
  return files;
}

/** 选中的打包方式（条件不成立的 recipe 不进候选） */
/**
 * 从命令文本里猜「这条命令会产出什么」。
 * 目的不是精确，而是让用户在「编辑打包脚本」弹窗里改命令时，立刻看到产物大概是什么样。
 */
export function inferArtifacts(commands) {
  const patterns = new Set();
  const notes = [];
  const list = (commands || []).map((entry) => (typeof entry === 'string' ? entry : entry?.run || '')).filter(Boolean);

  for (const raw of list) {
    const text = String(raw);
    const lower = text.toLowerCase();

    // 显式输出目录：-o / --output / --pack-destination 后面跟的路径
    const explicit = text.match(/(?:^|\s)(?:-o|--output(?:-dir)?|--pack-destination)\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
    if (explicit) {
      const value = explicit[1] || explicit[2] || explicit[3] || '';
      const cleaned = value.replace(/^["']|["']$/g, '').replace(/\\/g, '/');
      if (cleaned && !cleaned.startsWith('-')) {
        const trimmed = cleaned.replace(/\/+$/, '');
        // 像文件（带扩展名）就按文件算，像目录才补 /*
        const looksLikeFile = /\/[^/]+\.[A-Za-z0-9]{1,8}$/.test(cleaned) && !trimmed.endsWith('/');
        patterns.add(cleaned.includes('*') ? cleaned : looksLikeFile ? trimmed : `${trimmed}/*`);
      }
    }

    if (/\bnpm\s+pack\b/.test(lower)) patterns.add('{out}/*.tgz');
    if (/electron-builder/.test(lower)) patterns.add('{out}/**/*');
    if (/dotnet\s+publish/.test(lower)) patterns.add('{out}/**/*');
    if (/\b(cargo|rustc)\b/.test(lower) && /(build|rustc)/.test(lower)) patterns.add('target/release/*');
    if (/\(dotnet build|dotnet build\)/.test(lower)) patterns.add('bin/**/*');
    if (/\bgo\s+build\b/.test(lower) && !/(^|\s)-o\s/.test(lower)) notes.push('go build 没写 -o：默认产物在项目根目录，建议加 -o "{out}/{name}"');
    if (/\bmvn\b/.test(lower)) patterns.add('target/*.jar');
    if (/\bgradlew?\b/.test(lower)) patterns.add('build/libs/*');
    if (/\bcmake\b/.test(lower)) patterns.add('{out}/**/*');
    if (/\bpython\s+-m\s+build\b/.test(lower)) patterns.add('dist/*');
    if (/\bgem\s+build\b/.test(lower)) patterns.add('*.gem');
    if (/\bzip\b|compress-archive/.test(lower)) notes.push('命令里已经在压缩：一般把压缩包本身写进产物就行');
  }

  // {out}/* 已经被 {out}/**/* 覆盖了，去掉重复项
  const merged = [...patterns];
  const supers = merged.filter((item) => item.endsWith('/**/*'));
  const kept = merged.filter(
    (item) => !supers.some((sup) => sup !== item && item.startsWith(sup.slice(0, -4))),
  );
  return { patterns: [...new Set(kept)], notes };
}

/** 把「这个项目自己的脚本」包成和语言档案 recipe 一样的形状 */
export function scriptRecipe(script, ctx) {
  if (!script) return null;
  return {
    id: 'project',
    label: '这个项目的打包脚本',
    project: true,
    commands: script.commands || [],
    artifacts: script.artifacts || [],
    archive: script.archive || null,
    when: null,
    ctxLabel: ctx?.name || '',
  };
}

export async function resolveRecipes(profile, ctx) {
  const list = [];
  for (const recipe of profile?.recipes || []) {
    const ok = await conditionHolds(recipe.when, ctx.dir, ctx.pkg);
    if (!ok) continue;
    list.push(recipe);
  }
  return list;
}

export async function resolveRecipe(profile, ctx, id) {
  const recipes = await resolveRecipes(profile, ctx);
  if (!id) return recipes[0] || null;
  return recipes.find((recipe) => recipe.id === id) || null;
}

export function defaultVars(ctx, extra = {}) {
  const pkg = ctx.pkg || {};
  const pkgBuildOutput = String(pkg.build?.directories?.output || 'dist');
  return {
    dir: ctx.dir,
    project: ctx.info?.file || ctx.projectFile || ctx.dir,
    version: ctx.version || ctx.info?.version || '',
    name: ctx.name || path.basename(ctx.dir),
    out: extra.out || '',
    pkgBuildOutput: path.isAbsolute(pkgBuildOutput) ? pkgBuildOutput : path.join(ctx.dir, pkgBuildOutput),
    ...extra,
  };
}
