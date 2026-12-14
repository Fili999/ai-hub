// Safe automatic sync helper for linked AI tools.
// Auto-sync runs ONLY when:
//   1. Settings -> providers.autoSync is enabled (default true);
//   2. At least one AI tool is enabled in Settings;
//   3. At least one AI tool on this machine already has an ai-hub.json pointing to THIS exact hub root
//      (so unlinked hubs and isolated test fixtures never touch real user home folders).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson } from './util.mjs';
import { loadProviders, providerPaths } from './providers.mjs';
import { readSettings } from './settings.mjs';

const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function canonicalPath(p) {
  if (!p) return '';
  const abs = path.resolve(String(p));
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * Inspects which AI tools are enabled and already linked (via ai-hub.json) to this hub root.
 * Returns { autoSyncEnabled, enabled, linked, eligible, reason }.
 */
export function autoSyncStatus(root, env = process.env) {
  const settings = readSettings(root);
  const autoSyncEnabled = settings['providers.autoSync'] !== false;
  const providers = loadProviders(root);
  const rootCanon = canonicalPath(root);

  const enabled = [];
  const linked = [];
  for (const [id, p] of Object.entries(providers)) {
    if (settings[`providers.${id}`]) enabled.push(id);
    const paths = providerPaths(p, env);
    let info = null;
    try {
      info = readJson(path.join(paths.home, 'ai-hub.json'), null);
    } catch {
      info = null;
    }
    if (info?.root && canonicalPath(info.root) === rootCanon) linked.push(id);
  }

  let reason = null;
  if (!autoSyncEnabled) reason = 'disabled';
  else if (!enabled.length) reason = 'no-provider';
  else if (!linked.length) reason = 'not-linked-yet';

  return {
    autoSyncEnabled,
    enabled,
    linked,
    eligible: reason === null,
    reason,
  };
}

/**
 * Runs scripts/sync.mjs synchronously when autoSyncStatus(root) is eligible.
 * Never uses a shell; safe across Windows, macOS and Linux.
 */
export function runAutoSyncSync(root, { env = process.env, quiet = true, timeout = 60000 } = {}) {
  const status = autoSyncStatus(root, env);
  if (!status.eligible) return { ran: false, skipped: true, reason: status.reason, providers: status.enabled };
  const args = [path.join(SCRIPTS_DIR, 'sync.mjs'), ...(quiet ? ['--quiet'] : [])];
  const r = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...env, AI_HUB_ROOT: root, NO_COLOR: '1' },
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });
  const output = [r.stdout, r.stderr].map((s) => String(s ?? '').trim()).filter(Boolean).join('\n');
  return {
    ran: true,
    skipped: false,
    ok: r.status === 0 && !r.error,
    providers: status.enabled,
    output: r.error ? r.error.message : output,
  };
}
