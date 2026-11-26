import { readSettings, writeSettings } from '../lib/settings.js';
import { clearProjectCache } from '../lib/projects.js';
import {
  BLANK_PROFILE,
  BUILTIN,
  COLORS,
  PLACEHOLDERS,
  detectCandidates,
  listLanguages,
  mergeProfiles,
  readProjectInfo,
  resolveRecipeCommands,
  resolveRecipes,
  validateProfile,
} from '../lib/languages.js';
import { buildContext } from '../lib/context.js';

const BUILTIN_IDS = new Set(BUILTIN.map((profile) => profile.id));

function languagesOf(settings) {
  const value = settings?.languages;
  return {
    overrides: value?.overrides && typeof value.overrides === 'object' ? value.overrides : {},
    custom: Array.isArray(value?.custom) ? value.custom : [],
    disabled: Array.isArray(value?.disabled) ? value.disabled : [],
  };
}

/** 只保留档案本身的字段，别把 builtin/overridden 之类的运行时标记写进配置 */
function cleanProfile(profile) {
  const source = profile && typeof profile === 'object' ? profile : {};
  const recipes = Array.isArray(source.recipes) ? source.recipes : [];
  return {
    id: String(source.id || '').trim(),
    title: String(source.title || '').trim(),
    short: String(source.short || '').trim(),
    color: String(source.color || '').trim() || COLORS[0],
    priority: Number.isFinite(Number(source.priority)) ? Number(source.priority) : 50,
    detect: { any: (source.detect?.any || []).map(String).filter(Boolean), maxDepth: Number(source.detect?.maxDepth) || 0 },
    version: { ...(source.version || {}) },
    name: { ...(source.name || {}) },
    description: { ...(source.description || {}) },
    recipes: recipes.map((recipe, index) => ({
      id: String(recipe?.id || `recipe-${index + 1}`),
      label: String(recipe?.label || `打包方式 ${index + 1}`),
      ...(recipe?.when ? { when: recipe.when } : {}),
      commands: (recipe?.commands || [])
        .map((entry) => (typeof entry === 'string' ? { run: entry } : entry))
        .filter((entry) => entry && String(entry.run || '').trim())
        .map((entry) => ({ run: String(entry.run), ...(entry.when ? { when: entry.when } : {}) })),
      artifacts: (recipe?.artifacts || []).map(String).filter(Boolean),
      ...(recipe?.archive ? { archive: { ...recipe.archive } } : {}),
    })),
  };
}

export function listLanguagesPayload() {
  const settings = readSettings();
  const languages = languagesOf(settings);
  const items = listLanguages(languages).map((profile) => ({
    id: profile.id,
    title: profile.title,
    short: profile.short,
    color: profile.color,
    builtin: Boolean(profile.builtin),
    overridden: Boolean(profile.overridden),
    custom: Boolean(profile.custom),
    enabled: profile.enabled !== false,
    detect: profile.detect?.any || [],
    version: profile.version || {},
    recipes: (profile.recipes || []).map((recipe) => ({ id: recipe.id, label: recipe.label })),
    profile: cleanProfile(profile),
  }));
  return {
    items,
    colors: COLORS,
    placeholders: PLACEHOLDERS,
    blank: cleanProfile({ ...BLANK_PROFILE, color: COLORS[0] }),
  };
}

export function saveLanguage(body) {
  const profile = cleanProfile(body?.profile || body);
  const check = validateProfile(profile);
  if (!check.ok) return { ok: false, errors: check.errors };

  const settings = readSettings();
  const languages = languagesOf(settings);
  const isBuiltin = BUILTIN_IDS.has(profile.id);

  if (isBuiltin) {
    languages.overrides[profile.id] = profile;
  } else {
    const index = languages.custom.findIndex((item) => String(item?.id) === profile.id);
    if (index >= 0) languages.custom[index] = profile;
    else languages.custom.push(profile);
  }
  languages.disabled = languages.disabled.filter((id) => String(id) !== profile.id);

  writeSettings({ ...settings, languages });
  clearProjectCache();
  return { ok: true, profile, ...listLanguagesPayload() };
}

export function resetLanguage(body) {
  const id = String(body?.id || '').trim();
  if (!id) return { ok: false, error: '缺少语言标识' };
  const settings = readSettings();
  const languages = languagesOf(settings);
  if (languages.overrides[id]) delete languages.overrides[id];
  languages.custom = languages.custom.filter((item) => String(item?.id) !== id);
  languages.disabled = languages.disabled.filter((item) => String(item) !== id);
  writeSettings({ ...settings, languages });
  clearProjectCache();
  return { ok: true, ...listLanguagesPayload() };
}

export function toggleLanguage(body) {
  const id = String(body?.id || '').trim();
  if (!id) return { ok: false, error: '缺少语言标识' };
  const settings = readSettings();
  const languages = languagesOf(settings);
  const disabled = new Set(languages.disabled.map(String));
  if (body?.enabled === false) disabled.add(id);
  else disabled.delete(id);
  languages.disabled = [...disabled];
  writeSettings({ ...settings, languages });
  clearProjectCache();
  return { ok: true, ...listLanguagesPayload() };
}

/** 拿真正的项目目录试一试这个档案：认出什么名字、版本、能用哪些打包方式 */
export async function testLanguage(body) {
  const dir = String(body?.dir || '').trim();
  if (!dir) return { ok: false, error: '先选一个项目目录' };
  const profile = body?.profile ? cleanProfile(body.profile) : null;
  const check = profile ? validateProfile(profile) : { ok: true };
  if (!check.ok) return { ok: false, errors: check.errors };

  const settings = readSettings();
  const profiles = profile ? [profile] : mergeProfiles(languagesOf(settings));
  const hits = await detectCandidates(dir, profiles);
  const ctx = await buildContext(dir);
  const target = profile || hits[0]?.profile || null;

  if (profile && !hits.length) {
    return { ok: true, matched: false, reason: '这个目录没有命中识别规则', dir };
  }

  const info = target ? await readProjectInfo(dir, target, { lastTag: ctx.git?.lastTag }) : null;
  const recipes = target ? await resolveRecipes(target, ctx) : [];
  const recipeList = [];
  for (const recipe of recipes) {
    const commands = await resolveRecipeCommands(recipe, ctx, { dir, out: '.data/build/<运行 id>', name: info?.name || '', version: info?.version || '', project: info?.file || '', pkgBuildOutput: '' }).catch(() => []);
    recipeList.push({
      id: recipe.id,
      label: recipe.label,
      commands,
      artifacts: recipe.artifacts || [],
      archive: recipe.archive || null,
    });
  }

  return {
    ok: true,
    matched: Boolean(target),
    dir,
    detected: ctx.lang?.id || hits[0]?.profile?.id || '',
    language: target ? { id: target.id, title: target.title } : null,
    name: info?.name || '',
    version: info?.version || '',
    versionFile: info?.file || '',
    recipes: recipeList,
  };
}
