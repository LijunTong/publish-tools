import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { globToRegExp, matchGlob, walkFiles, expandGlobs, firstMatch, anyMatch } from '../src/lib/glob.js';

async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-tools-glob-'));
  return dir;
}

test('glob：* 不跨目录，** 跨目录', () => {
  assert.equal(matchGlob('package.json', 'package.json'), true);
  assert.equal(matchGlob('src/app.js', '*.js'), false);
  assert.equal(matchGlob('dist/app.js', 'dist/*.js'), true);
  assert.equal(matchGlob('dist/sub/app.js', 'dist/*.js'), false);
  assert.equal(matchGlob('dist/sub/app.js', 'dist/**/*.js'), true);
  assert.equal(matchGlob('app.js', '**/*.js'), true);
  assert.equal(matchGlob('a/b/c.dll', '**/*.dll'), true);
  assert.equal(matchGlob('Setup-1.0.0.exe', '*.exe'), true);
});

test('glob：? 与字符组，大小写不敏感', () => {
  assert.equal(matchGlob('a1.txt', 'a?.txt'), true);
  assert.equal(matchGlob('a12.txt', 'a?.txt'), false);
  assert.equal(matchGlob('Cargo.toml', 'CARGO.toml'), true);
  assert.equal(matchGlob('v1.gz', 'v[0-9].gz'), true);
  assert.equal(matchGlob('vx.gz', 'v[0-9].gz'), false);
});

test('globToRegExp 不会把 . 当通配', () => {
  assert.equal(globToRegExp('a.txt').test('aXtxt'), false);
});

test('walkFiles 跳过 node_modules 与 .git', async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, 'node_modules', 'x'), { recursive: true });
    await writeFile(path.join(dir, 'node_modules', 'x', 'index.js'), '');
    await mkdir(path.join(dir, '.git'), { recursive: true });
    await writeFile(path.join(dir, '.git', 'config'), '');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'main.cs'), '');
    const files = await walkFiles(dir, { maxDepth: 3 });
    const rels = files.map((file) => file.rel).sort();
    assert.deepEqual(rels, ['src/main.cs']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('expandGlobs 支持排除项与多模式', async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, 'dist'), { recursive: true });
    await writeFile(path.join(dir, 'dist', 'a.jar'), '');
    await writeFile(path.join(dir, 'dist', 'a-sources.jar'), '');
    const found = await expandGlobs(dir, ['dist/*.jar', '!dist/*-sources.jar']);
    assert.equal(found.length, 1);
    assert.match(found[0], /a\.jar$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('firstMatch 取最浅的那份', async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, 'sub', 'deep'), { recursive: true });
    await writeFile(path.join(dir, 'sub', 'deep', 'App.csproj'), '');
    await writeFile(path.join(dir, 'App.csproj'), '');
    const hit = await firstMatch(dir, ['**/*.csproj'], { maxDepth: 3 });
    assert.equal(path.basename(hit), 'App.csproj');
    assert.equal(hit, path.join(dir, 'App.csproj'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('anyMatch 命中即返回', async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, 'go.mod'), 'module x\n');
    assert.equal(await anyMatch(dir, ['pom.xml', 'go.mod']), true);
    assert.equal(await anyMatch(dir, ['pom.xml', 'Cargo.toml']), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
