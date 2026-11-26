import { applySettingsPatch } from '../lib/settings.js';
import { clearProjectCache } from '../lib/projects.js';
import { clearCredentialCache } from '../lib/credentials.js';
import { getState } from './state.js';

/** 改设置后直接回一份新状态，前端不用再发一次请求 */
export async function patchSettings(body = {}) {
  const touchingRoots =
    body.roots !== undefined ||
    body.addRoot !== undefined ||
    body.removeRoot !== undefined ||
    body.activeRoot !== undefined ||
    body.depth !== undefined;
  const settings = await applySettingsPatch(body);
  if (touchingRoots) clearProjectCache();
  if (body.refreshCredentials === true) clearCredentialCache();
  const state = await getState();
  return { settings, state };
}
