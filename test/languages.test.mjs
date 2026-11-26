import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  BUILTIN,
  mergeProfiles,
  listLanguages,
  validateProfile,
  detectLanguage,
  detectCandidates,
  readProjectInfo,
  bumpVersionString,
  writeVersion,
  resolveRecipeCommands,
  resolveRecipe,
  defaultVars,
} from '../src/lib/languages.js';

async function tempDir() {
  return mkdtemp(path.join(tmpdir(), 'publish-tools-lang-'));
}

function profiles() {
  return mergeProfiles({});
}

test('识别：.NET 目录命中 dotnet，Node 目录命中 node', async () => {
  const root = await tempDir();
  try {
    const cs = path.join(root, 'Mes');
    await mkdir(path.join(cs, 'src', 'Api'), { recursive: true });
    await writeFile(path.join(cs, 'Mes.slnx'), '<Solution />');
    await writeFile(path.join(cs, 'src', 'Api', 'Api.csproj'), '<Project><PropertyGroup><Version>2.1.0</Version></PropertyGroup></Project>');

    const node = path.join(root, 'tool');
    await mkdir(node, { recursive: true });
    await writeFile(path.join(node, 'package.json'), JSON.stringify({ name: 'tool', version: '1.2.3' }));

    const csHit = await detectLanguage(cs, profiles());
    assert.equal(csHit.profile.id, 'dotnet');
    const nodeHit = await detectLanguage(node, profiles());
    assert.equal(nodeHit.profile.id, 'node');

    const info = await readProjectInfo(cs, csHit.profile, {});
    assert.equal(info.version, '2.1.0');
    assert.match(info.file, /Api\.csproj$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('识别：同时有 package.json 与 Cargo.toml 时 Rust 优先（priority 更高）', async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.1.0' }));
    await writeFile(path.join(dir, 'Cargo.toml'), '[package]\nname = "x"\nversion = "0.1.0"\n');
    const hits = await detectCandidates(dir, profiles());
    assert.ok(hits.length >= 2);
    assert.equal(hits[0].profile.id, 'rust');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('读版本：Maven 跳过 <parent> 段', async () => {
  const dir = await tempDir();
  try {
    const pom = `<?xml version="1.0"?>
<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.2.0</version>
  </parent>
  <artifactId>mes-api</artifactId>
  <description>车间接口服务</description>
  <version>0.4.1</version>
</project>`;
    await writeFile(path.join(dir, 'pom.xml'), pom);
    const hit = await detectLanguage(dir, profiles());
    assert.equal(hit.profile.id, 'java-maven');
    const info = await readProjectInfo(dir, hit.profile, {});
    assert.equal(info.version, '0.4.1');
    assert.equal(info.name, 'mes-api');
    assert.equal(info.description, '车间接口服务');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('读版本：git-tag 来源取 tag 里的数字', async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, 'go.mod'), 'module example.com/x\n');
    const hit = await detectLanguage(dir, profiles());
    assert.equal(hit.profile.id, 'go');
    assert.equal((await readProjectInfo(dir, hit.profile, { lastTag: 'v0.3.2' })).version, '0.3.2');
    // 没有 tag 时不给假版本：空字符串，界面会提示「没读到版本号」
    assert.equal((await readProjectInfo(dir, hit.profile, {})).version, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('bumpVersionString：三段与 .NET 四段', () => {
  assert.deepEqual(bumpVersionString('1.2.3', 'patch'), { ok: true, version: '1.2.4', wide: false });
  assert.equal(bumpVersionString('1.2.3', 'minor').version, '1.3.0');
  assert.equal(bumpVersionString('1.2.3', 'major').version, '2.0.0');
  assert.deepEqual(bumpVersionString('1.0.0.0', 'patch'), { ok: true, version: '1.0.0.1', wide: true });
  assert.equal(bumpVersionString('1.0.0.0', 'major').version, '2.0.0.0');
  assert.equal(bumpVersionString('1.2', 'patch').version, '1.2.1');
  assert.equal(bumpVersionString('abc', 'patch').ok, false);
});

test('writeVersion：JSON 来源改 package.json，正则来源改 csproj', async () => {
  const root = await tempDir();
  try {
    const node = path.join(root, 'node');
    await mkdir(node, { recursive: true });
    const pkgFile = path.join(node, 'package.json');
    await writeFile(pkgFile, '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n');
    const nodeProfile = BUILTIN.find((item) => item.id === 'node');
    const jsonWrite = await writeVersion(node, nodeProfile, '1.0.1');
    assert.equal(jsonWrite.ok, true);
    const parsed = JSON.parse(await readFile(pkgFile, 'utf8'));
    assert.equal(parsed.version, '1.0.1');
    assert.equal(parsed.name, 'demo');

    const dotnet = path.join(root, 'app');
    await mkdir(dotnet, { recursive: true });
    const csproj = path.join(dotnet, 'App.csproj');
    await writeFile(csproj, '<Project>\n  <PropertyGroup>\n    <Version>1.0.0.0</Version>\n  </PropertyGroup>\n</Project>\n');
    const dotnetProfile = BUILTIN.find((item) => item.id === 'dotnet');
    const textWrite = await writeVersion(dotnet, dotnetProfile, '1.0.0.1');
    assert.equal(textWrite.ok, true);
    assert.match(await readFile(csproj, 'utf8'), /<Version>1\.0\.0\.1<\/Version>/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('合并：override 覆盖内置字段，disabled 被过滤，custom 追加', () => {
  const merged = mergeProfiles({
    overrides: { dotnet: { title: '我的 .NET', detect: { any: ['*.csproj'] } } },
    custom: [
      {
        id: 'kotlin',
        title: 'Kotlin',
        short: 'KT',
        detect: { any: ['build.gradle.kts'], maxDepth: 0 },
        version: { source: 'regex', file: 'build.gradle.kts', patterns: ['version = "([^"]+)"'] },
        recipes: [],
      },
    ],
    disabled: ['ruby'],
  });
  const dotnet = merged.find((item) => item.id === 'dotnet');
  assert.equal(dotnet.title, '我的 .NET');
  assert.equal(dotnet.overridden, true);
  assert.deepEqual(dotnet.detect.any, ['*.csproj']);
  assert.ok(merged.find((item) => item.id === 'kotlin'));
  assert.equal(merged.find((item) => item.id === 'ruby'), undefined);
});

test('listLanguages：保留被禁用的语言并给出 enabled=false', () => {
  const items = listLanguages({ disabled: ['ruby'] });
  const ruby = items.find((item) => item.id === 'ruby');
  assert.ok(ruby);
  assert.equal(ruby.enabled, false);
  assert.equal(items.find((item) => item.id === 'dotnet').enabled, true);
});

test('校验：id / 识别规则 / 正则 / 未知变量都会报错', () => {
  const bad = validateProfile({
    id: 'Bad Id',
    title: '',
    detect: { any: [] },
    version: { source: 'regex', patterns: ['no-group'] },
    recipes: [{ label: 'x', commands: ['dotnet publish {projct}'] }],
  });
  assert.equal(bad.ok, false);
  const fields = bad.errors.map((item) => item.field);
  assert.ok(fields.includes('id'));
  assert.ok(fields.includes('title'));
  assert.ok(fields.includes('detect.any'));
  assert.ok(fields.includes('version.file'));
  assert.ok(fields.includes('version.patterns'));
  assert.ok(fields.includes('recipes'));

  const good = validateProfile(BUILTIN.find((item) => item.id === 'dotnet'));
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  const allGood = BUILTIN.map((profile) => validateProfile(profile)).filter((item) => !item.ok);
  assert.deepEqual(allGood, []);
});

test('recipe：Node 有 build 配置时跑 typecheck/build/electron-builder', async () => {
  const dir = await tempDir();
  try {
    const pkg = {
      name: 'something',
      version: '1.0.4',
      scripts: { typecheck: 'vue-tsc --noEmit', build: 'vite build' },
      build: { directories: { output: 'release' } },
    };
    await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
    const profile = BUILTIN.find((item) => item.id === 'node');
    const ctx = { dir, pkg, name: 'something', version: '1.0.4', info: { file: path.join(dir, 'package.json'), version: '1.0.4' } };
    const recipe = await resolveRecipe(profile, ctx, 'electron');
    assert.ok(recipe);
    const vars = defaultVars(ctx, { out: path.join(dir, '.out') });
    const commands = await resolveRecipeCommands(recipe, ctx, vars);
    assert.equal(commands.length, 3);
    assert.match(commands[2], /electron-builder --win nsis/);
    assert.equal(vars.pkgBuildOutput, path.join(dir, 'release'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recipe：没有 build 字段时 electron 方式不可选，只剩 npm-build', async () => {
  const dir = await tempDir();
  try {
    const pkg = { name: 'plain', version: '0.1.0', scripts: { build: 'vite build' } };
    await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
    const profile = BUILTIN.find((item) => item.id === 'node');
    const ctx = { dir, pkg, name: 'plain', version: '0.1.0' };
    assert.equal(await resolveRecipe(profile, ctx, 'electron'), null);
    const fallback = await resolveRecipe(profile, ctx, '');
    assert.equal(fallback.id, 'npm-build');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('inferArtifacts：从命令文本猜产物', async () => {
  const { inferArtifacts } = await import('../src/lib/languages.js');
  assert.deepEqual(inferArtifacts(['dotnet publish -c Release -o "{out}"']).patterns, ['{out}/**/*']);
  assert.deepEqual(inferArtifacts(['npm pack --pack-destination "{out}"']).patterns, ['{out}/*', '{out}/*.tgz']);
  assert.deepEqual(inferArtifacts(['cargo build --release']).patterns, ['target/release/*']);
  assert.deepEqual(inferArtifacts(['go build -o "{out}/app.exe" .']).patterns, ['{out}/app.exe']);
  // 猜不出来就空着，别乱给
  assert.deepEqual(inferArtifacts(['echo hello']).patterns, []);
});

test('产物按版本过滤：旧安装包不会被当成本次产物', async () => {
  const { filterArtifactsByVersion, versionTokensOf } = await import('../src/lib/languages.js');
  const files = [
    'release/Something-Setup-1.0.0.exe',
    'release/Something-Setup-1.0.3.exe',
    'release/Something-Setup-1.0.4.exe',
    'release/Something-Setup-1.0.4.exe.blockmap',
    'release/latest.yml',
  ];
  const { files: kept, dropped } = filterArtifactsByVersion(files, '1.0.4');
  assert.deepEqual(kept, [
    'release/Something-Setup-1.0.4.exe',
    'release/Something-Setup-1.0.4.exe.blockmap',
    'release/latest.yml',
  ]);
  assert.deepEqual(dropped, ['release/Something-Setup-1.0.0.exe', 'release/Something-Setup-1.0.3.exe']);
  assert.deepEqual(versionTokensOf('Something-Setup-1.0.4.exe'), ['1.0.4']);
  // 版本号写法完全对不上时不过滤，免得把产物全清空
  assert.deepEqual(filterArtifactsByVersion(files, '9.9.9').files, files);
  assert.deepEqual(filterArtifactsByVersion(files, '').files, files);
});

test('electron 打包方式的产物 glob 带版本号占位符', async () => {
  const profile = BUILTIN.find((item) => item.id === 'node');
  const electron = profile.recipes.find((item) => item.id === 'electron');
  assert.ok(electron.artifacts.some((pattern) => pattern.includes('{version}')));
  assert.ok(!electron.artifacts.includes('{pkgBuildOutput}/*.exe'));
});

test('resolveArtifactCandidates：只留下当前版本的文件', async () => {
  const { resolveArtifactCandidates } = await import('../src/lib/languages.js');
  const dir = await tempDir();
  try {
    const release = path.join(dir, 'release');
    await mkdir(release, { recursive: true });
    for (const name of ['App-Setup-1.0.2.exe', 'App-Setup-1.0.3.exe', 'latest.yml']) {
      await writeFile(path.join(release, name), 'x');
    }
    const recipe = { artifacts: ['{out}/*.exe', '{out}/latest.yml'] };
    const vars = { out: release, version: '1.0.3' };
    const { files, dropped } = await resolveArtifactCandidates(recipe, { dir }, vars);
    assert.deepEqual(files.map((file) => path.basename(file)), ['App-Setup-1.0.3.exe', 'latest.yml']);
    assert.deepEqual(dropped.map((file) => path.basename(file)), ['App-Setup-1.0.2.exe']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
