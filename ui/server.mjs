#!/usr/bin/env node
// Local web interface for the hub. Zero dependencies: Node built-in modules only.
//   node ui/server.mjs [--port 4173] [--no-open] [--allow-local]
//
// Security (the server can modify files on your computer, so it is not a plain static site):
//  - listens ONLY on 127.0.0.1 (never across the network);
//  - verifies Host header (against DNS rebinding);
//  - every /api request requires a session token, generated on each launch and delivered only to the page;
//  - state changes (POST) also require Origin identical to the server and JSON Content-Type (against CSRF);
//  - no shell execution: hub scripts are invoked with validated arguments;
//  - local folders as installation sources are rejected (except --allow-local, used in tests);
//  - creation wizard (/api/create*) writes only new files in skills/own and agents/own, never overwrites;
//  - GitHub sync uses only git with fixed arguments, pulls only if fast-forward,
//    never forces, and pushes only with explicit confirmation in the request;
//  - settings accept only keys and values declared in scripts/lib/settings.mjs.
import { DEFAULT_LANGUAGE, hubLanguage, messages, tFor } from '../scripts/lib/i18n.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HUB_ROOT, commandExists, isSafeName, parseArgs, readJson } from '../scripts/lib/util.mjs';
import { ensureIndex, fingerprint } from '../scripts/lib/scan.mjs';
import { searchIndex } from '../scripts/lib/search.mjs';
import { HubError, addCategory, categorize, linkAdd, linkRemove, removeCategory, updateCategory } from '../scripts/lib/ops.mjs';
import { DEFAULT_ROLES, LIMITS as TEAM_LIMITS, TeamError, deleteTeam, loadTeams, saveTeam, suggestMembers, teamProblems } from '../scripts/lib/teams.mjs';
import { parseSource } from '../scripts/lib/source.mjs';
import { refreshGuideSafe, renderGuide } from '../scripts/lib/guide.mjs';
import { checkAll, installPlan, loadDependencies, missingSkillCommands } from '../scripts/lib/deps.mjs';
import { availableManagers, machineInfo } from '../scripts/lib/machine.mjs';
import { loadLock, loadRegistry } from '../scripts/lib/registry.mjs';
import { readAllUsage, updateMachineUsage, usageReport } from '../scripts/lib/usage.mjs';
import { pullUpdates, pushChanges, repoStatus } from '../scripts/lib/repo.mjs';
import { buildTree, treeText } from '../scripts/lib/tree.mjs';
import { BODY_MAX, createItem, createOptions, previewItem } from '../scripts/lib/create.mjs';
import { checkPatch, readSettings, settingsView, writeSettings } from '../scripts/lib/settings.mjs';
import { resolveScanner, scannerVersion } from '../scripts/lib/spector.mjs';
import { verifyEntry } from '../scripts/lib/approval.mjs';
import { contextBudgetPolicy, savingRules } from '../scripts/lib/budget.mjs';
import { MemoryError, addNote } from '../scripts/lib/memory.mjs';
import { RamError, answerRamQuestion, appendRamEntry, askRamQuestion, cleanupRam, readRetrievalMetrics, updateRamStatus, writeRamEntry } from '../scripts/lib/ram.mjs';
import { inspectMemoryArchitecture, lockRomFiles, recordRomBaseline, unlockRomFiles } from '../scripts/lib/memory-manager.mjs';
import { deleteModelProfile, resolveModelMatrix, saveModelConfig, setActiveModelProfile } from '../scripts/lib/model-config.mjs';
import { inspectAgentMonitor } from '../scripts/lib/monitor.mjs';
import { PermissionError } from '../scripts/lib/permissions.mjs';
import { VfsError, cat as vfsCat, find as vfsFind, grep as vfsGrep, ls as vfsLs, tree as vfsTree } from '../scripts/lib/vfs.mjs';
import { buildContextPlan } from '../scripts/lib/context.mjs';
import { autoSyncStatus } from '../scripts/lib/autosync.mjs';

const UI_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(UI_DIR, 'public');
const SCRIPTS = path.join(UI_DIR, '..', 'scripts');
const MAX_BODY = 256 * 1024;
const MAX_OUTPUT = 200 * 1024;
// preview of a repo with hundreds of skills is JSON of several hundred KB: do not truncate
const MAX_PREVIEW_OUTPUT = 32 * 1024 * 1024;
const MAX_EVENT_CLIENTS = 16; // a few tabs; beyond this the stream is refused so open connections cannot pile up
const MAX_SCAN_ITEMS = 20;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const REF_RE = /^[\w./@+-]{1,100}$/;
const SUBPATH_RE = /^[\w.@ +/-]{1,200}$/;
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const REF_ITEM_RE = /^(?:(?:skill|agent):)?[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const trMain = tFor(HUB_ROOT); // messages printed when the file is run directly

export async function startServer({ root = HUB_ROOT, port = 4173, strictPort = false, allowLocal = false, open = false, quiet = false, idleExitMs = 0, onIdle = null, updater = null, watchMs = 1500, syncEnv = null } = {}) {
  const tr = tFor(root); // the hub language is re-read on every message
  const token = crypto.randomBytes(24).toString('base64url');
  let hosts = new Set();
  let origins = new Set();
  const clients = new Set();
  const cache = new Map();
  let lastAutoSync = null;
  let autoSyncTimer = null;
  const effectiveEnv = () => (syncEnv ? { ...process.env, ...syncEnv } : process.env);

  // ---------------------------------------------------------------- utilities
  const statListKey = (files) =>
    files
      .map((f) => {
        try {
          const st = fs.statSync(path.join(root, f));
          return `${f}:${st.size}:${Math.round(st.mtimeMs)}`;
        } catch {
          return `${f}:-`;
        }
      })
      .join('|');

  const ramWatchKey = () => {
    const base = path.join(root, '.tmp', 'ram');
    try {
      const ents = fs.readdirSync(base, { withFileTypes: true });
      const parts = [];
      for (const ent of ents) {
        if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
        try {
          const st = fs.lstatSync(path.join(base, ent.name, '_meta.json'));
          if (!st.isSymbolicLink() && st.isFile()) parts.push(`${ent.name}:${st.size}:${Math.round(st.mtimeMs)}`);
        } catch {
          /* session without meta */
        }
      }
      return parts.sort().join(',');
    } catch {
      return '';
    }
  };

  const watchKey = () => `${fingerprint(root)}|${statListKey(['dependencies.json', 'docs/guide.md', 'docs/guide.it.md', 'package.json', 'settings.json', 'teams.json', 'hub.config.json', 'providers.json'])}|ram:${ramWatchKey()}`;
  const syncWatchKey = () => `${fingerprint(root)}|${statListKey(['settings.json', 'providers.json'])}`;

  const cached = (name, ttlMs, compute, { force = false } = {}) => {
    const key = watchKey();
    const hit = cache.get(name);
    if (!force && hit && hit.key === key && Date.now() - hit.at < ttlMs) return hit.value;
    const value = compute();
    cache.set(name, { key, at: Date.now(), value });
    return value;
  };

  let chain = Promise.resolve();
  const exclusive = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  function runScript(script, args, { timeout = 150000, maxOutput = MAX_OUTPUT } = {}) {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(SCRIPTS, script), ...args], {
        cwd: root,
        env: { ...effectiveEnv(), AI_HUB_ROOT: root, NO_COLOR: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      let err = '';
      const cap = (s) => (s.length > maxOutput ? s.slice(0, maxOutput) + '\n…(output truncated)' : s);
      child.stdout.on('data', (d) => (out = cap(out + d)));
      child.stderr.on('data', (d) => (err = cap(err + d)));
      const timer = setTimeout(() => {
        err += '\nTimed out: operation aborted.';
        child.kill();
      }, timeout);
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ code: 1, out, err: err + e.message });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, out: out.trim(), err: err.trim() });
      });
    });
  }

  const combine = (r) => [r.out, r.err].filter(Boolean).join('\n');
  const parseInstaller = (r) => {
    try {
      return JSON.parse(r.out);
    } catch {
      throw new HubError(`Installer response unreadable: ${(r.err || r.out).slice(-300)}`, 502);
    }
  };

  // ---------------------------------------------------------------- SSE & auto-sync
  let lastKey = watchKey();
  let lastSyncKey = syncWatchKey();
  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };

  async function maybeAutoSync(reason = 'change') {
    const status = autoSyncStatus(root, effectiveEnv());
    if (!status.eligible) return { ran: false, skipped: true, reason: status.reason, providers: status.enabled };
    const r = await exclusive(() => runScript('sync.mjs', ['--quiet'], { timeout: 60000 }));
    lastSyncKey = syncWatchKey();
    cache.delete('system');
    cache.delete('guide');
    const summary = {
      ran: true,
      skipped: false,
      ok: r.code === 0,
      reason,
      at: new Date().toISOString(),
      providers: status.enabled,
      output: combine(r),
    };
    lastAutoSync = summary;
    broadcast('autosync', summary);
    return summary;
  }

  const scheduleAutoSync = (reason) => {
    if (autoSyncTimer) clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      maybeAutoSync(reason).catch(() => {});
    }, Math.min(400, Math.max(80, Math.floor(watchMs / 3))));
    autoSyncTimer.unref();
  };

  const tick = ({ skipAutoSync = false } = {}) => {
    let key;
    let sKey;
    try {
      key = watchKey();
      sKey = syncWatchKey();
    } catch {
      return;
    }
    if (sKey !== lastSyncKey) {
      lastSyncKey = sKey;
      if (!skipAutoSync) scheduleAutoSync('watch');
    }
    if (key !== lastKey) {
      lastKey = key;
      broadcast('change', { at: new Date().toISOString() });
    }
  };
  const poller = setInterval(() => tick(), watchMs);
  poller.unref();
  const keepAlive = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 25000);
  keepAlive.unref();

  // ---------------------------------------------------------------- validation
  const str = (v, name, { max = 300, optional = false } = {}) => {
    if (v === undefined || v === null || v === '') {
      if (optional) return undefined;
      throw new HubError(`Missing field "${name}".`);
    }
    if (typeof v !== 'string' || v.length > max) throw new HubError(`Invalid field "${name}".`);
    return v;
  };
  const list = (v, name, test, { max = 50 } = {}) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !test(x))) throw new HubError(`Invalid field "${name}".`);
    return v;
  };

  function sourceArgs(body) {
    const source = str(body.source, 'source');
    const ref = str(body.ref, 'ref', { optional: true, max: 100 });
    const subpath = str(body.path, 'path', { optional: true, max: 200 });
    const kind = str(body.kind, 'kind', { optional: true, max: 10 });
    if (ref && !REF_RE.test(ref)) throw new HubError(tr('server.badRef'));
    if (subpath && (!SUBPATH_RE.test(subpath) || subpath.startsWith('-'))) throw new HubError(tr('server.badPath'));
    if (kind && !['skill', 'agent'].includes(kind)) throw new HubError(tr('server.badKind'));
    let parsed;
    try {
      parsed = parseSource(source, { ref, path: subpath });
    } catch (e) {
      throw new HubError(e.message);
    }
    if (parsed.type === 'local' && !allowLocal) throw new HubError('The web interface installs from GitHub links only (use local folders from the terminal).');
    // Values are passed in --key=value form: they cannot be confused with other flags.
    return [source, ...(ref ? [`--ref=${ref}`] : []), ...(subpath ? [`--path=${subpath}`] : []), ...(kind ? [`--kind=${kind}`] : [])];
  }

  // ---------------------------------------------------------------- API
  const api = {
    'GET /api/health': () => ({ ok: true, name: 'ai-hub-ui' }),

    'GET /api/state': () => {
      const index = ensureIndex(root);
      const config = readJson(path.join(root, 'hub.config.json'), { categories: {} });
      const lock = loadLock(root);
      return {
        fingerprint: index.fingerprint,
        // also changes when dependencies.json, the guide, or package.json change (reloads Guide and System tabs)
        watch: crypto.createHash('sha1').update(watchKey()).digest('hex'),
        generatedAt: index.generatedAt,
        stats: index.stats,
        skills: index.skills,
        agents: index.agents,
        edges: index.edges,
        warnings: index.warnings,
        categories: Object.fromEntries(Object.entries(config.categories ?? {}).map(([id, c]) => [id, { label: c.label ?? id, keywords: c.keywords ?? [] }])),
        registry: loadRegistry(root),
        lock: (lock.entries ?? []).map((e) => ({ kind: e.kind, name: e.name, source: e.source, installedAt: e.installedAt, updatedAt: e.updatedAt })),
        // presence of commands required by skills (checks PATH only, runs nothing)
        commands: Object.fromEntries([...new Set([...index.skills, ...index.agents].flatMap((e) => e.requires?.commands ?? []))].map((c) => [c, commandExists(c)])),
        settings: readSettings(root),
        configured: fs.existsSync(path.join(root, 'settings.json')),
        teams: loadTeams(root).teams,
        allowLocal,
      };
    },

    // project folders (read-only; does not follow symbolic links)
    'GET /api/tree': () => {
      const t = buildTree(root, ensureIndex(root));
      return { ...t, text: treeText(t.tree) };
    },

    // ---- guided creation of skills and agents (writes one new file in skills/own or agents/own, never overwrites)
    'GET /api/create/options': () => createOptions(root),

    // validates fields and previews file to write and target folders: writes nothing
    'POST /api/create/preview': (b) => previewItem(root, b),

    'POST /api/create': async (b) => {
      const r = await exclusive(() => createItem(root, b));
      cache.clear();
      const autoSync = await maybeAutoSync('create');
      tick({ skipAutoSync: true });
      return { ...r, autoSync };
    },

    'GET /api/search': (_b, q) => {
      const index = ensureIndex(root);
      const config = readJson(path.join(root, 'hub.config.json'), { categories: {}, synonymGroups: [] });
      const query = (q.get('q') ?? '').slice(0, 300);
      const kind = ['skill', 'agent'].includes(q.get('kind')) ? q.get('kind') : undefined;
      const category = q.get('category') && /^[\w-]+$/.test(q.get('category')) ? q.get('category') : undefined;
      const limit = Math.min(Math.max(Number(q.get('limit')) || 10, 1), 50);
      return { query, results: searchIndex(index, config, query, { kind, category, limit }).map(({ e, score, matched }) => ({ id: e.id, score, matched })) };
    },

    'GET /api/guide': (_b, q) => {
      const reqLang = q.get('lang');
      const lang = reqLang === 'en' || reqLang === 'it' ? reqLang : hubLanguage(root);
      return { markdown: cached(`guide:${lang}`, 30000, () => renderGuide(root, { machine: true, lang }), { force: q.get('refresh') === '1' }) };
    },

    'GET /api/system': (_b, q) =>
      q.get('only') === 'machine'
        ? { machine: machineInfo(root) } // the Welcome page needs only this (instant); the full check below runs every program
        : cached(
        `system:${hubLanguage(root)}`,
        20000,
        () => {
          const deps = loadDependencies(root);
          const managers = availableManagers();
          const tools = checkAll(deps).map((t) => {
            const def = deps.tools.find((d) => d.id === t.id);
            const plan = t.ok ? null : installPlan(def.install, def.manual, { managers });
            return { ...t, installCommand: plan?.auto ? plan.display : null, manual: plan?.manual ?? null };
          });
          const skillCommands = missingSkillCommands(ensureIndex(root)).map((m) => {
            const prov = deps.commandProviders[m.command];
            const plan = prov ? installPlan(prov.install, null, { managers }) : null;
            return { ...m, name: prov?.name ?? m.command, installCommand: plan?.auto ? plan.display : null, known: Boolean(prov) };
          });
          return { machine: machineInfo(root), tools, skillCommands };
        },
        { force: q.get('refresh') === '1' },
      ),

    'GET /api/doctor': async () => {
      const r = await runScript('doctor.mjs', ['--json'], { timeout: 60000 });
      try {
        return JSON.parse(r.out);
      } catch {
        throw new HubError(`doctor did not respond: ${combine(r).slice(0, 400)}`, 500);
      }
    },

    'POST /api/link': (b) => {
      const [agent, skill] = [str(b.agent, 'agent', { max: 100 }), str(b.skill, 'skill', { max: 100 })];
      if (!REF_ITEM_RE.test(agent) || !REF_ITEM_RE.test(skill)) throw new HubError(tr('server.badNames'));
      return exclusive(() => linkAdd(root, agent, skill));
    },

    'POST /api/unlink': (b) => {
      const [agent, skill] = [str(b.agent, 'agent', { max: 100 }), str(b.skill, 'skill', { max: 100 })];
      if (!REF_ITEM_RE.test(agent) || !REF_ITEM_RE.test(skill)) throw new HubError(tr('server.badNames'));
      return exclusive(() => linkRemove(root, agent, skill));
    },

    // ---- teams (teams.json): server validates shape and categories; doctor reports missing members
    'GET /api/teams': () => ({ teams: loadTeams(root).teams, problems: teamProblems(root, ensureIndex(root)), defaultRoles: DEFAULT_ROLES, limits: TEAM_LIMITS }),

    'POST /api/teams/save': (b) => {
      if (!b.team || typeof b.team !== 'object' || Array.isArray(b.team)) throw new HubError(tr('server.noTeam'));
      const categories = Object.keys(readJson(path.join(root, 'hub.config.json'), { categories: {} }).categories ?? {});
      return exclusive(() => {
        try {
          const team = saveTeam(root, b.team, { categories, createOnly: b.create === true });
          tick();
          return { ok: true, team };
        } catch (e) {
          throw e instanceof TeamError ? new HubError(e.message, e.status) : e;
        }
      });
    },

    'POST /api/teams/delete': (b) => {
      const id = str(b.id, 'id', { max: 40 });
      return exclusive(() => {
        try {
          deleteTeam(root, id);
          tick();
          return { ok: true };
        } catch (e) {
          throw e instanceof TeamError ? new HubError(e.message, e.status) : e;
        }
      });
    },

    // guided creation: suggests members for each role (writes nothing)
    'POST /api/teams/suggest': (b) => {
      const d = b.draft ?? {};
      const roles = Array.isArray(d.roles) ? d.roles : [];
      if (roles.length > TEAM_LIMITS.roles) throw new HubError('Too many roles.');
      const draft = {
        name: str(d.name, 'name', { optional: true, max: TEAM_LIMITS.name }) ?? '',
        description: str(d.description, 'description', { optional: true, max: TEAM_LIMITS.description }) ?? '',
        roles: roles.map((r, i) => ({
          id: str(r?.id, `roles[${i}].id`, { max: 40 }),
          name: str(r?.name, `roles[${i}].name`, { max: TEAM_LIMITS.roleName }),
          description: str(r?.description, `roles[${i}].description`, { optional: true, max: TEAM_LIMITS.roleDescription }) ?? '',
        })),
      };
      const config = readJson(path.join(root, 'hub.config.json'), { categories: {}, synonymGroups: [] });
      return { suggestions: suggestMembers(ensureIndex(root), config, draft) };
    },

    // ---- categories (hub.config.json): add, rename/keywords, remove
    'POST /api/categories': (b) => {
      const action = str(b.action, 'action', { max: 10 });
      const id = str(b.id, 'id', { max: 30 });
      const kw = b.keywords === undefined ? undefined : list(b.keywords, 'keywords', (k) => k.length <= 40, { max: 60 });
      if (action === 'add') return exclusive(() => addCategory(root, { id, label: str(b.label, 'label', { max: 50 }), keywords: kw ?? [] }));
      if (action === 'update') return exclusive(() => updateCategory(root, id, { label: str(b.label, 'label', { optional: true, max: 50 }), keywords: kw }));
      if (action === 'remove') return exclusive(() => removeCategory(root, id));
      throw new HubError(tr('server.badAction'));
    },

    'POST /api/categorize': (b) => {
      const id = str(b.id, 'id', { max: 100 });
      if (!REF_ITEM_RE.test(id)) throw new HubError(tr('server.badName'));
      const cats = list(b.categories, 'categories', (c) => /^[\w-]{1,40}$/.test(c), { max: 20 });
      return exclusive(() => categorize(root, id, cats));
    },

    // preview: downloads into temporary directory and inspects contents, writing nothing to hub
    'POST /api/install/preview': async (b) => {
      const args = sourceArgs(b);
      const r = await exclusive(() => runScript('install.mjs', [...args, '--dry-run', '--json'], { maxOutput: MAX_PREVIEW_OUTPUT }));
      if (r.code !== 0) throw new HubError(combine(r).replace(/^✖\s*/, '') || tr('server.previewFailed'), 422);
      return parseInstaller(r);
    },

    // NVIDIA SkillSpector analysis on selected items, on same version seen in preview (writes nothing to hub)
    'POST /api/install/scan': async (b) => {
      const args = sourceArgs(b);
      const only = list(b.only, 'only', (n) => isSafeName(n), { max: MAX_SCAN_ITEMS });
      if (!only.length) throw new HubError(`Choose between 1 and ${MAX_SCAN_ITEMS} items to analyze.`);
      const commit = str(b.expectCommit, 'expectCommit', { optional: true, max: 64 });
      if (commit && !SHA_RE.test(commit)) throw new HubError(tr('server.badCommit'));
      const extra = ['--dry-run', '--json', '--scan', `--only=${only.join(',')}`, ...(commit ? [`--expect-commit=${commit}`] : [])];
      const r = await exclusive(() => runScript('install.mjs', [...args, ...extra], { timeout: 20 * 60 * 1000, maxOutput: MAX_PREVIEW_OUTPUT }));
      if (r.code !== 0) throw new HubError(combine(r).replace(/^✖\s*/, '') || tr('server.scanFailed'), 422);
      return parseInstaller(r);
    },

    'POST /api/install': async (b) => {
      const args = sourceArgs(b);
      // full package: installs everything it contains (use subpath to limit scope)
      const pkg = b.package === true;
      const only = pkg ? [] : list(b.only, 'only', (n) => isSafeName(n), { max: 50 });
      if (!pkg && !only.length) throw new HubError(tr('server.pickOne'));
      const to = list(b.to, 'to', (t) => t === 'global' || /^agent:[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(t), { max: 20 });
      const category = list(b.category, 'category', (c) => /^[\w-]{1,40}$/.test(c), { max: 20 });
      const commit = str(b.expectCommit, 'expectCommit', { optional: true, max: 64 });
      if (commit && !SHA_RE.test(commit)) throw new HubError(tr('server.badCommit'));
      const extra = [...(pkg ? ['--package'] : [`--only=${only.join(',')}`]), '--via=ui', `--to=${(to.length ? to : ['global']).join(',')}`, ...(category.length ? [`--category=${category.join(',')}`] : []), ...(commit ? [`--expect-commit=${commit}`] : []), ...(b.force === true ? ['--force'] : [])];
      // each item passes through SkillSpector before being written: may take a few minutes
      const r = await exclusive(() => runScript('install.mjs', [...args, ...extra], { timeout: 30 * 60 * 1000 }));
      const autoSync = r.code === 0 ? await maybeAutoSync('install') : { ran: false, skipped: true, reason: 'install-failed' };
      tick({ skipAutoSync: true });
      return { ok: r.code === 0, output: combine(r), autoSync };
    },

    // approval state verified on this machine (hash recomputed): approved, review pending, content mismatch
    'GET /api/approvals': () =>
      cached('approvals', 5 * 60 * 1000, () => {
        const hashes = new Map();
        return { items: loadLock(root).entries.map((e) => ({ kind: e.kind, name: e.name, package: e.package?.sourcePath !== undefined ? e.package.path : null, ...verifyEntry(root, e, hashes), actual: undefined })) };
      }),

    // scans installed version with SkillSpector and approves it (tied to its hash)
    'POST /api/approve': async (b) => {
      const kind = str(b.kind, 'kind', { max: 10 });
      const name = str(b.name, 'name', { max: 80 });
      if (!['skill', 'agent'].includes(kind) || !isSafeName(name)) throw new HubError(tr('server.badItem'));
      const r = await exclusive(() => runScript('install.mjs', ['--approve', name, `--kind=${kind}`, '--via=ui'], { timeout: 30 * 60 * 1000 }));
      cache.delete('approvals');
      const autoSync = r.code === 0 ? await maybeAutoSync('approve') : { ran: false, skipped: true, reason: 'approve-failed' };
      tick({ skipAutoSync: true });
      return { ok: r.code === 0, output: combine(r), autoSync };
    },

    'POST /api/update': async (b) => {
      const names = list(b.names, 'names', (n) => REF_ITEM_RE.test(n) && !n.includes(':'), { max: 50 });
      const r = await exclusive(() => runScript('install.mjs', ['--update', ...names, '--via=ui'], { timeout: 30 * 60 * 1000 }));
      const autoSync = r.code === 0 ? await maybeAutoSync('update') : { ran: false, skipped: true, reason: 'update-failed' };
      tick({ skipAutoSync: true });
      return { ok: r.code === 0, output: combine(r), autoSync };
    },

    'POST /api/remove': async (b) => {
      const kind = str(b.kind, 'kind', { max: 10 });
      const name = str(b.name, 'name', { max: 80 });
      if (!['skill', 'agent'].includes(kind) || !isSafeName(name)) throw new HubError(tr('server.badItem'));
      const r = await exclusive(() => runScript('install.mjs', ['--remove', name, `--kind=${kind}`, '--yes']));
      const autoSync = r.code === 0 ? await maybeAutoSync('remove') : { ran: false, skipped: true, reason: 'remove-failed' };
      tick({ skipAutoSync: true });
      return { ok: r.code === 0, output: combine(r), autoSync };
    },

    // ---- settings (settings.json): schema keys and values only
    'GET /api/settings': () => {
      const scanner = resolveScanner();
      return { ...settingsView(root), configured: fs.existsSync(path.join(root, 'settings.json')), skillspector: cached('skillspector', 60000, () => ({ installed: Boolean(scanner), version: scannerVersion(scanner) })) };
    },

    'POST /api/settings': async (b) => {
      try {
        checkPatch(b.values);
      } catch (e) {
        throw new HubError(e.message);
      }
      const values = await exclusive(() => writeSettings(root, b.values));
      const affectsSync = Object.keys(b.values ?? {}).some((k) => k.startsWith('providers.') || k.startsWith('models.') || k === 'tokens.globalSkillsOnly');
      const autoSync = affectsSync ? await maybeAutoSync('settings') : { ran: false, skipped: true, reason: 'unrelated-setting' };
      tick({ skipAutoSync: true });
      return { ok: true, values, autoSync };
    },

    // ---- usage and estimated token consumption (updates usage/<computer>.json if setting enabled)
    'GET /api/usage': (_b, q) =>
      exclusive(() =>
        cached('usage', 60000, () => {
          const index = ensureIndex(root);
          let machine = null;
          if (readSettings(root)['usage.fromTranscripts']) {
            try {
              machine = updateMachineUsage(root, new Set([...index.skills, ...index.agents].map((e) => e.id))).machine;
            } catch {
              /* unreadable history: show already-saved counts */
            }
          }
          const all = readAllUsage(root);
          return { ...usageReport(index, all.items), machines: all.machines, machine, tracking: readSettings(root)['usage.fromTranscripts'] };
        }, { force: q.get('refresh') === '1' })),

    // ---- GitHub sync (status, incoming updates, outgoing changes)
    'GET /api/repo': () => repoStatus(root),

    // checks GitHub (git fetch: does not change local files); never prompts for credentials
    'POST /api/repo/check': () => exclusive(() => repoStatus(root, { fetch: true })),

    'POST /api/repo/pull': async (b) => {
      if (b.setAside !== undefined && typeof b.setAside !== 'boolean') throw new HubError(tr('server.setAsideBool'), 400);
      const r = await exclusive(() => pullUpdates(root, { setAside: b.setAside === true }));
      if (r.changed) {
        ensureIndex(root);
        // generated files reset before pull are regenerated with this machine's state
        if (r.regenerate?.length) refreshGuideSafe(root);
        cache.clear();
      }
      tick();
      return r;
    },

    // push: saves changes to commit and pushes. Requires "confirm": true, never forces
    'POST /api/repo/push': async (b) => {
      if (!readSettings(root)['sync.github']) throw new HubError(tr('server.syncOff'), 409);
      if (b.confirm !== true) throw new HubError(tr('server.confirmNeeded'), 400);
      const message = str(b.message, 'message', { optional: true, max: 200 });
      const r = await exclusive(() => pushChanges(root, { message }));
      cache.delete('guide');
      tick();
      return r;
    },

    // ---- new versions of the app: status never touches the network; check and apply are explicit actions
    'GET /api/update': () => (updater ? updater.status() : { enabled: false }),

    'POST /api/update/check': () => {
      if (!updater) throw new HubError('Updates are not available here.', 404);
      return updater.check(true);
    },

    // downloads, verifies and installs the new version (never overwrites files you changed); needs "confirm": true
    'POST /api/update/apply': async (b) => {
      if (!updater) throw new HubError('Updates are not available here.', 404);
      if (b.confirm !== true) throw new HubError(tr('server.confirmNeeded'), 400);
      const s = await exclusive(() => updater.apply());
      cache.clear();
      tick();
      return s;
    },

    'POST /api/sync': async (b) => {
      for (const k of ['instructions', 'claudeMd']) if (b[k] !== undefined && typeof b[k] !== 'boolean') throw new HubError(`${k} must be true or false.`, 400);
      const r = await exclusive(() => runScript('sync.mjs', b.instructions === true || b.claudeMd === true ? ['--instructions'] : []));
      cache.delete('system');
      cache.delete('guide');
      return { ok: r.code === 0, output: combine(r) };
    },

    // ---- AI-Hub Lab: architecture overview, ROM/RAM/SSD memory, model assignment, Unix VFS & context engine
    'GET /api/lab/overview': () => {
      const index = ensureIndex(root);
      const settings = readSettings(root);
      const memory = inspectMemoryArchitecture(root);
      const models = resolveModelMatrix(root, index.agents, settings);
      const budget = contextBudgetPolicy(settings['tokens.savingLevel'], settings['tokens.contextBudget']);
      const rules = savingRules(settings['tokens.savingLevel'], tr);
      const telemetry = readRetrievalMetrics(root);
      const monitor = inspectAgentMonitor(root, { includeTranscripts: false, env: effectiveEnv() });
      return {
        architecture: {
          skillsCount: index.skills.length,
          agentsCount: index.agents.length,
          workflowsCount: index.workflows?.length ?? 0,
          enabledProviders: models.enabledProviders,
          modelMode: models.mode,
          activeProfile: models.activeProfile,
          savingLevel: settings['tokens.savingLevel'],
          contextBudget: settings['tokens.contextBudget'],
          globalSkillsOnly: Boolean(settings['tokens.globalSkillsOnly']),
          scopedSkillsCount: index.skills.filter((s) => s.scope === 'assigned').length,
          budgetPolicy: budget,
          savingRules: rules,
        },
        memory,
        models: {
          mode: models.mode,
          activeProfile: models.activeProfile,
          profilesCount: models.profiles.length,
          enabledProviders: models.enabledProviders,
          validation: models.validation,
          overridesCount: Object.keys(models.config.agents).length,
        },
        monitorSummary: monitor.summary,
        autoSync: { ...autoSyncStatus(root, effectiveEnv()), last: lastAutoSync },
        telemetry,
        diagnostics: {
          warnings: [
            ...memory.warnings,
            ...models.validation.issues.map((i) => ({ level: i.level, layer: 'MODELS', file: i.path, message: i.message })),
          ],
        },
      };
    },

    'GET /api/lab/memory': () => inspectMemoryArchitecture(root),

    'POST /api/lab/memory/rom/baseline': () => {
      return exclusive(() => {
        try {
          const result = recordRomBaseline(root);
          tick({ skipAutoSync: true });
          return { ok: true, ...result };
        } catch (e) {
          const detail = e?.partial
            ? ` Partial operation (manual recovery may be required): applied=[${(e.partial.applied ?? []).join(', ')}], rollbackFailed=[${(e.partial.rollbackFailed ?? []).map((x) => x.relPath).join(', ')}].`
            : '';
          throw new HubError(`${e.message}${detail}`, 400);
        }
      });
    },

    'POST /api/lab/memory/rom/lock': (b) => {
      if (typeof b.locked !== 'boolean') throw new HubError('Field "locked" must be true or false.', 400);
      if (b.locked === false && b.confirm !== true) throw new HubError(tr('server.confirmNeeded'), 400);
      return exclusive(() => {
        try {
          const result = b.locked ? lockRomFiles(root) : unlockRomFiles(root, { confirm: true });
          tick({ skipAutoSync: true });
          return { ok: true, locked: b.locked, ...result };
        } catch (e) {
          const detail = e?.partial
            ? ` Partial operation (manual recovery may be required): applied=[${(e.partial.applied ?? []).join(', ')}], rollbackFailed=[${(e.partial.rollbackFailed ?? []).map((x) => x.relPath).join(', ')}].`
            : '';
          throw new HubError(`${e.message}${detail}`, 400);
        }
      });
    },

    'POST /api/lab/memory/ram/write': (b) => {
      const sessionId = str(b.sessionId, 'sessionId', { max: 64 });
      const file = str(b.file, 'file', { max: 120 });
      const content = str(b.content, 'content', { max: 200_000 });
      const task = str(b.task, 'task', { optional: true, max: 200 });
      const agent = str(b.agent, 'agent', { optional: true, max: 80 });
      const visibility = str(b.visibility, 'visibility', { optional: true, max: 20 });
      const allowedAgents = Array.isArray(b.allowedAgents)
        ? list(b.allowedAgents, 'allowedAgents', (x) => x.length <= 80, { max: 20 })
        : str(b.allowedAgents, 'allowedAgents', { optional: true, max: 400 });
      const mode = b.append === true ? 'append' : 'write';
      const overwrite = b.overwrite === true;
      return exclusive(() => {
        try {
          const result =
            mode === 'append'
              ? appendRamEntry(root, sessionId, file, content, { createIfMissing: true, task, agent, visibility, allowedAgents, actor: 'user' })
              : writeRamEntry(root, sessionId, file, content, { overwrite, task, agent, visibility, allowedAgents, actor: 'user' });
          tick({ skipAutoSync: true });
          return { ok: true, result };
        } catch (e) {
          if (e instanceof PermissionError) throw new HubError(e.message, 403);
          if (e instanceof RamError) throw new HubError(e.message, 400);
          throw e;
        }
      });
    },

    'POST /api/lab/memory/ram/cleanup': (b) => {
      const all = b.all === true;
      const sessionId = str(b.sessionId, 'sessionId', { optional: true, max: 64 }) ?? null;
      if (all && b.confirm !== true) throw new HubError(tr('server.confirmNeeded'), 400);
      return exclusive(() => {
        try {
          const result = cleanupRam(root, { sessionId, all, confirm: b.confirm === true, actor: 'user' });
          tick({ skipAutoSync: true });
          return { ok: true, ...result };
        } catch (e) {
          if (e instanceof PermissionError) throw new HubError(e.message, 403);
          if (e instanceof RamError) throw new HubError(e.message, 400);
          throw e;
        }
      });
    },

    'POST /api/lab/memory/ssd/add': (b) => {
      const type = str(b.type, 'type', { max: 20 });
      const title = str(b.title, 'title', { max: 120 });
      const body = str(b.body, 'body', { max: 4000 });
      const project = str(b.project, 'project', { optional: true, max: 80 }) ?? '';
      const tags = Array.isArray(b.tags)
        ? list(b.tags, 'tags', (x) => x.length <= 40, { max: 20 })
        : str(b.tags, 'tags', { optional: true, max: 300 }) ?? '';
      const settings = readSettings(root);
      if (settings['memory.mode'] === 'off') throw new HubError(tr('permissions.ssdDisabled'), 403);
      if (settings['memory.ssdWritePolicy'] === 'read-only') throw new HubError(tr('permissions.ssdReadOnly', { path: '/memory/ssd' }), 403);
      if (settings['memory.ssdWritePolicy'] === 'append-only') throw new HubError(tr('permissions.ssdAppendOnly', { path: '/memory/ssd' }), 403);
      return exclusive(() => {
        try {
          const file = addNote(root, { type, title, body, tags, project });
          tick();
          return { ok: true, file };
        } catch (e) {
          if (e instanceof MemoryError) throw new HubError(e.message, 400);
          throw e;
        }
      });
    },

    'GET /api/lab/models': (_b, q) => {
      const index = ensureIndex(root);
      const profile = (q.get('profile') ?? '').slice(0, 60) || null;
      return {
        ...resolveModelMatrix(root, index.agents, readSettings(root), { profile }),
        autoSync: { ...autoSyncStatus(root, effectiveEnv()), last: lastAutoSync },
      };
    },

    'POST /api/lab/models': async (b) => {
      if (!b || typeof b !== 'object' || Array.isArray(b) || !b.mode) throw new HubError('Missing field "mode".', 400);
      const project = str(b.project, 'project', { optional: true, max: 60 }) ?? null;
      const label = str(b.label, 'label', { optional: true, max: 60 }) ?? null;
      const activate = b.activate === true ? true : null;
      const index = ensureIndex(root);
      const saved = await exclusive(() => {
        try {
          return saveModelConfig(
            root,
            { mode: b.mode, default: b.default ?? {}, agents: b.agents ?? {} },
            { knownAgents: index.agents.map((a) => a.name), project, label, activate },
          );
        } catch (e) {
          throw new HubError(e.message, 400);
        }
      });
      cache.clear();
      const affectsActive = activate === true || !project || project === saved.config.activeProfile;
      const autoSync = affectsActive ? await maybeAutoSync('models') : { ran: false, skipped: true, reason: 'inactive-profile' };
      tick({ skipAutoSync: true });
      return {
        ok: true,
        ...saved,
        autoSync,
        matrix: {
          ...resolveModelMatrix(root, index.agents, readSettings(root), { profile: project ?? saved.config.activeProfile }),
          autoSync: { ...autoSyncStatus(root, effectiveEnv()), last: lastAutoSync },
        },
      };
    },

    'POST /api/lab/models/profile': async (b) => {
      const action = str(b.action, 'action', { max: 20 });
      const id = str(b.id, 'id', { max: 60 });
      const index = ensureIndex(root);
      if (action === 'activate') {
        const cfg = await exclusive(() => {
          try {
            return setActiveModelProfile(root, id);
          } catch (e) {
            throw new HubError(e.message, 400);
          }
        });
        cache.clear();
        const autoSync = await maybeAutoSync('profile-switch');
        tick({ skipAutoSync: true });
        return {
          ok: true,
          activeProfile: cfg.activeProfile,
          autoSync,
          matrix: {
            ...resolveModelMatrix(root, index.agents, readSettings(root), { profile: cfg.activeProfile }),
            autoSync: { ...autoSyncStatus(root, effectiveEnv()), last: lastAutoSync },
          },
        };
      }
      if (action === 'delete') {
        if (b.confirm !== true) throw new HubError(tr('server.confirmNeeded'), 400);
        const cfg = await exclusive(() => {
          try {
            return deleteModelProfile(root, id);
          } catch (e) {
            throw new HubError(e.message, 400);
          }
        });
        cache.clear();
        const autoSync = await maybeAutoSync('profile-delete');
        tick({ skipAutoSync: true });
        return {
          ok: true,
          activeProfile: cfg.activeProfile,
          autoSync,
          matrix: {
            ...resolveModelMatrix(root, index.agents, readSettings(root), { profile: cfg.activeProfile }),
            autoSync: { ...autoSyncStatus(root, effectiveEnv()), last: lastAutoSync },
          },
        };
      }
      throw new HubError(tr('server.badAction'), 400);
    },

    // ---- Live Agent Monitor & Questions (RAM status + passive local transcript activity)
    'GET /api/lab/monitor': () => inspectAgentMonitor(root, { env: effectiveEnv() }),

    'POST /api/lab/monitor/status': (b) => {
      const sessionId = str(b.sessionId, 'sessionId', { max: 64 });
      const status = str(b.status, 'status', { optional: true, max: 30 }) ?? 'running';
      const agent = str(b.agent, 'agent', { optional: true, max: 80 });
      const visibility = str(b.visibility, 'visibility', { optional: true, max: 20 });
      const allowedAgents = Array.isArray(b.allowedAgents)
        ? list(b.allowedAgents, 'allowedAgents', (x) => x.length <= 80, { max: 20 })
        : str(b.allowedAgents, 'allowedAgents', { optional: true, max: 400 });
      const project = str(b.project, 'project', { optional: true, max: 60 });
      const task = str(b.task, 'task', { optional: true, max: 200 });
      const currentStep = str(b.currentStep, 'currentStep', { optional: true, max: 240 });
      const model = str(b.model, 'model', { optional: true, max: 120 });
      const progress = b.progress !== undefined && b.progress !== null && b.progress !== '' ? Number(b.progress) : undefined;
      return exclusive(() => {
        try {
          const result = updateRamStatus(root, sessionId, { agent, visibility, allowedAgents, project, task, status, currentStep, progress, model });
          tick({ skipAutoSync: true });
          return { ok: true, ...result };
        } catch (e) {
          if (e instanceof PermissionError) throw new HubError(e.message, 403);
          if (e instanceof RamError) throw new HubError(e.message, 400);
          throw e;
        }
      });
    },

    'POST /api/lab/monitor/ask': (b) => {
      const sessionId = str(b.sessionId, 'sessionId', { max: 64 });
      const text = str(b.text, 'text', { max: 1000 });
      const agent = str(b.agent, 'agent', { optional: true, max: 80 });
      const visibility = str(b.visibility, 'visibility', { optional: true, max: 20 });
      const allowedAgents = Array.isArray(b.allowedAgents)
        ? list(b.allowedAgents, 'allowedAgents', (x) => x.length <= 80, { max: 20 })
        : str(b.allowedAgents, 'allowedAgents', { optional: true, max: 400 });
      const project = str(b.project, 'project', { optional: true, max: 60 });
      const task = str(b.task, 'task', { optional: true, max: 200 });
      const options = Array.isArray(b.options)
        ? list(b.options, 'options', (x) => x.length <= 80, { max: 6 })
        : str(b.options, 'options', { optional: true, max: 400 }) ?? '';
      return exclusive(() => {
        try {
          const result = askRamQuestion(root, sessionId, { agent, visibility, allowedAgents, project, task, text, options });
          tick({ skipAutoSync: true });
          return { ok: true, ...result };
        } catch (e) {
          if (e instanceof PermissionError) throw new HubError(e.message, 403);
          if (e instanceof RamError) throw new HubError(e.message, 400);
          throw e;
        }
      });
    },

    'POST /api/lab/monitor/answer': (b) => {
      const sessionId = str(b.sessionId, 'sessionId', { max: 64 });
      const questionId = str(b.questionId, 'questionId', { max: 64 });
      const answer = str(b.answer, 'answer', { max: 2000 });
      return exclusive(() => {
        try {
          const result = answerRamQuestion(root, sessionId, questionId, answer);
          tick({ skipAutoSync: true });
          return { ok: true, ...result };
        } catch (e) {
          if (e instanceof PermissionError) throw new HubError(e.message, 403);
          if (e instanceof RamError) throw new HubError(e.message, 400);
          throw e;
        }
      });
    },

    'GET /api/lab/fs/tree': (_b, q) => {
      const vp = (q.get('path') ?? '/').slice(0, 300);
      const depth = Math.min(Math.max(Number(q.get('depth')) || 4, 1), 6);
      const agent = (q.get('agent') ?? '').slice(0, 80) || null;
      const actor = agent || q.get('actor') === 'agent' ? 'agent' : 'user';
      try {
        return vfsTree(root, vp, { actor, agent, maxDepth: depth });
      } catch (e) {
        if (e instanceof PermissionError) throw new HubError(e.message, 403);
        if (e instanceof VfsError) throw new HubError(e.message, e.code === 'ENOENT' ? 404 : 400);
        throw e;
      }
    },

    'GET /api/lab/fs/ls': (_b, q) => {
      const vp = (q.get('path') ?? '/').slice(0, 300);
      const agent = (q.get('agent') ?? '').slice(0, 80) || null;
      const actor = agent || q.get('actor') === 'agent' ? 'agent' : 'user';
      try {
        return vfsLs(root, vp, { actor, agent });
      } catch (e) {
        if (e instanceof PermissionError) throw new HubError(e.message, 403);
        if (e instanceof VfsError) throw new HubError(e.message, e.code === 'ENOENT' ? 404 : 400);
        throw e;
      }
    },

    'GET /api/lab/fs/cat': (_b, q) => {
      const vp = (q.get('path') ?? '').slice(0, 300);
      if (!vp) throw new HubError('Missing query parameter "path".', 400);
      const maxChars = Math.min(Math.max(Number(q.get('maxChars')) || 24000, 100), 100000);
      const metaOnly = q.get('meta') === '1';
      const agent = (q.get('agent') ?? '').slice(0, 80) || null;
      const actor = agent || q.get('actor') === 'agent' ? 'agent' : 'user';
      try {
        return vfsCat(root, vp, { actor, agent, maxChars, metadataOnly: metaOnly });
      } catch (e) {
        if (e instanceof PermissionError) throw new HubError(e.message, 403);
        if (e instanceof VfsError) throw new HubError(e.message, e.code === 'ENOENT' ? 404 : e.code === 'EACCES' ? 403 : 400);
        throw e;
      }
    },

    'GET /api/lab/fs/grep': (_b, q) => {
      const pattern = (q.get('q') ?? '').slice(0, 200);
      if (!pattern) throw new HubError('Missing query parameter "q".', 400);
      const vp = (q.get('path') ?? '/').slice(0, 300);
      const layer = q.get('layer') && /^(ROM|RAM|SSD)$/i.test(q.get('layer')) ? q.get('layer').toUpperCase() : null;
      const maxMatches = Math.min(Math.max(Number(q.get('limit')) || 40, 1), 100);
      const agent = (q.get('agent') ?? '').slice(0, 80) || null;
      const actor = agent || q.get('actor') === 'agent' ? 'agent' : 'user';
      try {
        return vfsGrep(root, pattern, vp, { actor, agent, layer, maxMatches });
      } catch (e) {
        if (e instanceof PermissionError) throw new HubError(e.message, 403);
        if (e instanceof VfsError) throw new HubError(e.message, 400);
        throw e;
      }
    },

    'GET /api/lab/fs/find': (_b, q) => {
      const vp = (q.get('path') ?? '/').slice(0, 300);
      const agent = (q.get('agent') ?? '').slice(0, 80) || null;
      const actor = agent || q.get('actor') === 'agent' ? 'agent' : 'user';
      try {
        return vfsFind(
          root,
          {
            name: (q.get('name') ?? '').slice(0, 120) || undefined,
            type: (q.get('type') ?? '').slice(0, 40) || undefined,
            layer: (q.get('layer') ?? '').slice(0, 10) || undefined,
            tag: (q.get('tag') ?? '').slice(0, 40) || undefined,
            project: (q.get('project') ?? '').slice(0, 80) || undefined,
            limit: Math.min(Math.max(Number(q.get('limit')) || 100, 1), 300),
          },
          vp,
          { actor, agent },
        );
      } catch (e) {
        if (e instanceof PermissionError) throw new HubError(e.message, 403);
        if (e instanceof VfsError) throw new HubError(e.message, 400);
        throw e;
      }
    },

    'POST /api/lab/context/preview': (b) => {
      const query = str(b.query, 'query', { optional: true, max: 500 }) ?? '';
      const agent = str(b.agent, 'agent', { optional: true, max: 80 }) ?? null;
      const size = str(b.size, 'size', { optional: true, max: 20 });
      if (size && !['small', 'medium', 'large'].includes(size)) throw new HubError('Invalid field "size".', 400);
      const sessionId = str(b.sessionId, 'sessionId', { optional: true, max: 64 }) ?? null;
      const project = str(b.project, 'project', { optional: true, max: 80 }) ?? null;
      const savingLevel = str(b.savingLevel, 'savingLevel', { optional: true, max: 20 }) ?? null;
      const contextBudget = str(b.contextBudget, 'contextBudget', { optional: true, max: 20 }) ?? null;
      const alreadyLoaded = list(b.alreadyLoaded, 'alreadyLoaded', (x) => x.length <= 200, { max: 50 });
      if (!query && !agent) throw new HubError('Provide a task query or select an agent.', 400);
      return buildContextPlan(root, {
        query,
        size,
        agent,
        sessionId,
        project,
        savingLevel,
        contextBudget,
        alreadyLoaded,
        recordMetric: b.recordMetric !== false,
      });
    },
  };

  // ---------------------------------------------------------------- HTTP
  const headers = (extra = {}) => ({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...extra,
  });
  const sendJson = (res, status, data) => {
    const body = JSON.stringify(data);
    res.writeHead(status, headers({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }));
    res.end(body);
  };

  function readBody(req, max = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) {
          reject(new HubError('Request body too large.', 413));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          const data = text ? JSON.parse(text) : {};
          if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
          resolve(data);
        } catch {
          reject(new HubError(tr('server.badBody')));
        }
      });
      req.on('error', reject);
    });
  }

  function serveStatic(req, res, pathname) {
    let rel;
    try {
      rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    } catch {
      return sendJson(res, 400, { error: tr('server.badBody') });
    }
    const file = path.resolve(PUBLIC, rel);
    if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return sendJson(res, 403, { error: 'Forbidden.' });
    let real;
    try {
      real = fs.realpathSync(file);
      if (!real.startsWith(fs.realpathSync(PUBLIC) + path.sep) || !fs.statSync(real).isFile()) throw new Error('no');
    } catch {
      return sendJson(res, 404, { error: tr('server.notFound') });
    }
    const type = MIME[path.extname(real).toLowerCase()];
    if (!type) return sendJson(res, 404, { error: tr('server.notFound') });
    let body = fs.readFileSync(real);
    if (path.basename(real) === 'index.html') {
      // the interface messages in the hub language (English fills any gap), as JSON data read by js/i18n.js
      const lang = hubLanguage(root);
      const ui = Object.fromEntries(Object.entries({ ...messages(DEFAULT_LANGUAGE), ...messages(lang) }).filter(([k]) => k.startsWith('ui.')));
      const json = JSON.stringify({ lang, messages: ui }).replace(/</g, '\\u003c');
      body = Buffer.from(body.toString('utf8').replace('__HUB_TOKEN__', token).replace('__HUB_LANG__', lang).replace('__HUB_I18N__', json));
    }
    res.writeHead(200, headers({ 'Content-Type': type, 'Content-Length': body.length }));
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const { pathname } = url;

      // DNS rebinding: browser must contact this exact address
      if (!hosts.has(String(req.headers.host ?? '').toLowerCase())) return sendJson(res, 421, { error: tr('server.badHost') });

      if (!pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: tr('server.badMethod') });
        return serveStatic(req, res, pathname);
      }

      // Cross-site protection for every API route (reads too): browsers label cross-site requests and add Origin
      // to cross-origin ones. The page of this server is "same-origin"; nothing legitimate is refused here.
      const site = req.headers['sec-fetch-site'];
      if (pathname !== '/api/health' && ((site && site !== 'same-origin' && site !== 'none') || (req.headers.origin !== undefined && !origins.has(req.headers.origin)))) return sendJson(res, 403, { error: tr('server.badOrigin') });

      // real-time events (EventSource cannot send headers: only that route may take the token from the URL,
      // everywhere else a token in a URL would end up in history and logs)
      const header = req.headers['x-hub-token'];
      const given = typeof header === 'string' ? header : pathname === '/api/events' ? (url.searchParams.get('t') ?? '') : '';
      const a = Buffer.from(given);
      const b = Buffer.from(token);
      const okToken = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (pathname !== '/api/health' && !okToken) return sendJson(res, 401, { error: 'Session token missing or invalid: reload the page.' });

      if (pathname === '/api/events' && req.method === 'GET') {
        if (clients.size >= MAX_EVENT_CLIENTS) return sendJson(res, 429, { error: 'Too many open event streams.' });
        res.writeHead(200, headers({ 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }));
        res.write(`retry: 3000\nevent: hello\ndata: {}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }

      const handler = api[`${req.method} ${pathname}`];
      if (!handler) return sendJson(res, 404, { error: 'Unknown route.' });

      let body = {};
      if (req.method === 'POST') {
        // CSRF: only pages served by this server may modify state
        if (!origins.has(req.headers.origin ?? '')) return sendJson(res, 403, { error: tr('server.badOrigin') });
        // exactly application/json (a charset parameter is fine): look-alikes such as application/json-patch+json are not
        if (String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') return sendJson(res, 415, { error: 'Requires Content-Type: application/json.' });
        // creation routes accept long text (a complex skill can be a large Markdown file)
        body = await readBody(req, pathname.startsWith('/api/create') ? BODY_MAX : MAX_BODY);
      }
      sendJson(res, 200, await handler(body, url.searchParams));
    } catch (e) {
      const status = e instanceof HubError ? e.status : 500;
      if (status === 500 && !quiet) console.error(e);
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Internal server error.' : e.message });
      else res.end();
    }
  });

  // Idle connections kept open longer than Node's default (5 s): browser reuses them, avoiding
  // "fetch failed" race conditions when the server closes them right as a request arrives.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 60000; // receiving a request (headers + body) never takes a minute on loopback

  // ---------------------------------------------------------------- startup
  const listen = (p) =>
    new Promise((resolve, reject) => {
      const onError = (e) => reject(e);
      server.once('error', onError);
      server.listen(p, '127.0.0.1', () => {
        server.off('error', onError);
        resolve(server.address().port);
      });
    });

  let actual;
  for (let p = port, tries = 0; ; p++, tries++) {
    try {
      actual = await listen(p);
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || strictPort || tries >= 20 || port === 0) throw e;
    }
  }
  hosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
  origins = new Set([`http://127.0.0.1:${actual}`, `http://localhost:${actual}`]);
  const url = `http://127.0.0.1:${actual}/`;

  if (open) openBrowser(url);
  updater?.start();

  // "App" mode (idleExitMs > 0): with no terminal window there is no obvious way to stop the hub, so it stops by itself
  // when no page has been connected (the page keeps /api/events open) for idleExitMs, or if none ever connects in that time.
  let idleCheck = null;
  if (idleExitMs > 0) {
    let emptySince = Date.now();
    idleCheck = setInterval(() => {
      if (clients.size > 0) emptySince = null;
      else if (emptySince === null) emptySince = Date.now();
      else if (Date.now() - emptySince >= idleExitMs) {
        clearInterval(idleCheck);
        if (typeof onIdle === 'function') onIdle();
      }
    }, Math.min(1000, Math.max(50, Math.floor(idleExitMs / 4))));
    idleCheck.unref();
  }

  return {
    url,
    port: actual,
    token,
    server,
    close: () =>
      new Promise((resolve) => {
        clearInterval(poller);
        clearInterval(keepAlive);
        if (autoSyncTimer) clearTimeout(autoSyncTimer);
        updater?.stop();
        if (idleCheck) clearInterval(idleCheck);
        for (const c of clients) c.end();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

function openBrowser(url) {
  // The URL is constructed here as a constant (127.0.0.1 + numeric port): no external input.
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* URL remains printed in terminal */
  }
}

// ---------------------------------------------------------------- CLI startup
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { flags } = parseArgs(process.argv.slice(2), { boolean: ['no-open', 'allow-local', 'help'] });
  if (flags.help) {
    console.log('Usage: node ui/server.mjs [--port 4173] [--no-open] [--allow-local]');
    process.exit(0);
  }
  const explicit = flags.port !== undefined && flags.port !== true;
  const port = explicit ? Number(flags.port) : 4173;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`✖ ${trMain('server.badPort')}`);
    process.exit(2);
  }
  try {
    const { createUpdater } = await import('../scripts/lib/updater.mjs');
    const app = await startServer({ port, strictPort: explicit, allowLocal: Boolean(flags['allow-local']), open: !flags['no-open'], updater: createUpdater(HUB_ROOT) });
    console.log(trMain('server.started', { url: app.url }));
    console.log(`  ${trMain('server.folder', { root: HUB_ROOT })}`);
    console.log(`  ${trMain('server.localOnly')}`);
    const stop = () => app.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `✖ Port ${port} is in use: specify --port <another port>.` : `✖ ${e.message}`);
    process.exit(1);
  }
}
