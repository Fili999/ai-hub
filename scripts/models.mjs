#!/usr/bin/env node
// Model assignment configuration (Single Model, Multi Model, Hybrid) + per-project profiles across supported AI tools.
//   node scripts/models.mjs show|matrix [--project <id>] [--json]
//   node scripts/models.mjs set-mode single|multi|hybrid [--project <id>] [--no-sync] [--json]
//   node scripts/models.mjs set-default [--project <id>] [--model x] [--effort x] [--model-tier high|balanced|fast|inherit] [--effort-tier low|medium|high|max|inherit] [--tool codex] [--no-sync] [--json]
//   node scripts/models.mjs set-agent <name> [--project <id>] [--inherit] [--model x] [--effort x] [--model-tier ...] [--effort-tier ...] [--tool codex] [--no-sync] [--json]
//   node scripts/models.mjs reset-agent <name> [--project <id>] [--no-sync] [--json]
//   node scripts/models.mjs project-list [--json]
//   node scripts/models.mjs project-add <id> [--label "Project A"] [--mode single|multi|hybrid] [--model-tier ...] [--effort-tier ...] [--activate] [--no-sync] [--json]
//   node scripts/models.mjs project-use <id|default> [--no-sync] [--json]
//   node scripts/models.mjs project-remove <id> [--no-sync] [--json]
import { HUB_ROOT, parseArgs } from './lib/util.mjs';
import { ensureIndex } from './lib/scan.mjs';
import { readSettings } from './lib/settings.mjs';
import {
  DEFAULT_PROFILE_ID,
  MODEL_MODES,
  deleteModelProfile,
  loadModelConfig,
  resolveModelMatrix,
  saveModelConfig,
  setActiveModelProfile,
} from './lib/model-config.mjs';
import { runAutoSyncSync } from './lib/autosync.mjs';
import { tFor } from './lib/i18n.mjs';

const t = tFor(HUB_ROOT);
const { flags, positional } = parseArgs(process.argv.slice(2), { boolean: ['json', 'inherit', 'no-sync', 'activate'] });
const [cmd = 'show', ...rest] = positional;
const str = (v) => (v !== undefined && v !== true ? String(v).trim() : undefined);
const projectFlag = str(flags.project) ?? null;
const out = (data, text) => console.log(flags.json ? JSON.stringify(data, null, 2) : text);
const maybeSync = () => (flags['no-sync'] ? { ran: false, skipped: true, reason: 'no-sync-flag' } : runAutoSyncSync(HUB_ROOT));

function applyPatchToSpec(prev = {}, opts = {}) {
  if (opts.inherit) return { inherit: true };
  const next = { ...prev };
  delete next.inherit;
  const tool = opts.tool;
  if (tool) {
    next.tools = { ...(next.tools ?? {}) };
    const ts = { ...(next.tools[tool] ?? {}) };
    if (opts.model !== undefined) {
      if (!opts.model || opts.model === 'clear') delete ts.model;
      else ts.model = opts.model;
    }
    if (opts.effort !== undefined) {
      if (!opts.effort || opts.effort === 'clear') delete ts.effort;
      else ts.effort = opts.effort;
    }
    if (Object.keys(ts).length) next.tools[tool] = ts;
    else delete next.tools[tool];
    if (!Object.keys(next.tools).length) delete next.tools;
  } else {
    if (opts.model !== undefined) {
      if (!opts.model || opts.model === 'clear') delete next.model;
      else next.model = opts.model;
    }
    if (opts.effort !== undefined) {
      if (!opts.effort || opts.effort === 'clear') delete next.effort;
      else next.effort = opts.effort;
    }
  }
  if (opts.modelTier !== undefined) {
    if (!opts.modelTier || opts.modelTier === 'clear') delete next['model-tier'];
    else next['model-tier'] = opts.modelTier;
  }
  if (opts.effortTier !== undefined) {
    if (!opts.effortTier || opts.effortTier === 'clear') delete next['effort-tier'];
    else next['effort-tier'] = opts.effortTier;
  }
  return next;
}

try {
  const index = ensureIndex(HUB_ROOT);
  const settings = readSettings(HUB_ROOT);
  const knownAgents = index.agents.map((a) => a.name);

  if (cmd === 'show' || cmd === 'matrix') {
    const matrix = resolveModelMatrix(HUB_ROOT, index.agents, settings, { profile: projectFlag });
    const lines = [
      `Profile: ${matrix.selectedProfile} (active: ${matrix.activeProfile})`,
      `Mode: ${matrix.mode}`,
      `Default: ${JSON.stringify(matrix.config.default)}`,
      ...matrix.rows.map((r) => {
        const mapped = Object.entries(r.resolved)
          .map(([pid, res]) => `${pid}=${res.model ?? 'inherit'}${res.effort ? `/${res.effort}` : ''}`)
          .join(', ');
        return `  - ${r.name}: ${mapped}`;
      }),
    ];
    out(matrix, lines.join('\n'));
  } else if (cmd === 'project-list') {
    const matrix = resolveModelMatrix(HUB_ROOT, index.agents, settings);
    out(
      { activeProfile: matrix.activeProfile, profiles: matrix.profiles },
      matrix.profiles.map((p) => `${p.isActive ? '*' : ' '} ${p.id} — ${p.label} [${p.mode}, ${p.overridesCount} override(s)]`).join('\n'),
    );
  } else if (cmd === 'project-add') {
    const id = rest[0];
    if (!id) {
      console.error(t('models.cliUsage'));
      process.exit(2);
    }
    const mode = str(flags.mode) ?? 'hybrid';
    const def = applyPatchToSpec({}, {
      inherit: Boolean(flags.inherit),
      tool: str(flags.tool),
      model: str(flags.model),
      effort: str(flags.effort),
      modelTier: str(flags['model-tier']),
      effortTier: str(flags['effort-tier']),
    });
    const res = saveModelConfig(
      HUB_ROOT,
      { mode, default: def, agents: {} },
      { knownAgents, project: id, label: str(flags.label) ?? id, activate: Boolean(flags.activate) },
    );
    const autoSync = flags.activate ? maybeSync() : { ran: false, skipped: true, reason: 'inactive-profile' };
    out({ ok: true, ...res, autoSync }, t('models.cliProfileSaved', { id }) + (autoSync.ran && autoSync.ok ? ' (auto-synced)' : ''));
  } else if (cmd === 'project-use') {
    const id = rest[0] ?? DEFAULT_PROFILE_ID;
    const config = setActiveModelProfile(HUB_ROOT, id);
    const autoSync = maybeSync();
    out({ ok: true, activeProfile: config.activeProfile, config, autoSync }, t('models.cliProfileActive', { id: config.activeProfile }) + (autoSync.ran && autoSync.ok ? ' (auto-synced)' : ''));
  } else if (cmd === 'project-remove') {
    const id = rest[0];
    if (!id) {
      console.error(t('models.cliUsage'));
      process.exit(2);
    }
    const config = deleteModelProfile(HUB_ROOT, id);
    const autoSync = maybeSync();
    out({ ok: true, activeProfile: config.activeProfile, config, autoSync }, t('models.cliProfileDeleted', { id }));
  } else if (cmd === 'set-mode') {
    const mode = rest[0];
    if (!MODEL_MODES.includes(mode)) {
      console.error(`✖ ${t('models.error.badMode', { value: String(mode ?? ''), valid: MODEL_MODES.join(', ') })}`);
      process.exit(2);
    }
    const cur = loadModelConfig(HUB_ROOT, { project: projectFlag });
    const targetProject = projectFlag ?? (cur.activeProfile !== DEFAULT_PROFILE_ID ? cur.activeProfile : null);
    const res = saveModelConfig(HUB_ROOT, { mode, default: cur.default, agents: cur.agents }, { knownAgents, project: targetProject });
    const autoSync = maybeSync();
    out({ ok: true, ...res, autoSync }, t('models.cliModeSet', { mode: res.config.mode }) + (autoSync.ran && autoSync.ok ? ' (auto-synced)' : ''));
  } else if (cmd === 'set-default') {
    const cur = loadModelConfig(HUB_ROOT, { project: projectFlag });
    const targetProject = projectFlag ?? (cur.activeProfile !== DEFAULT_PROFILE_ID ? cur.activeProfile : null);
    const nextDef = applyPatchToSpec(cur.default, {
      inherit: Boolean(flags.inherit),
      tool: str(flags.tool),
      model: str(flags.model),
      effort: str(flags.effort),
      modelTier: str(flags['model-tier']),
      effortTier: str(flags['effort-tier']),
    });
    const res = saveModelConfig(HUB_ROOT, { mode: cur.mode, default: nextDef, agents: cur.agents }, { knownAgents, project: targetProject });
    const autoSync = maybeSync();
    out({ ok: true, ...res, autoSync }, t('models.cliUpdated') + (autoSync.ran && autoSync.ok ? ' (auto-synced)' : ''));
  } else if (cmd === 'set-agent') {
    const name = rest[0];
    if (!name) {
      console.error(t('models.cliUsage'));
      process.exit(2);
    }
    const cur = loadModelConfig(HUB_ROOT, { project: projectFlag });
    const targetProject = projectFlag ?? (cur.activeProfile !== DEFAULT_PROFILE_ID ? cur.activeProfile : null);
    const nextSpec = applyPatchToSpec(cur.agents[name] ?? {}, {
      inherit: Boolean(flags.inherit),
      tool: str(flags.tool),
      model: str(flags.model),
      effort: str(flags.effort),
      modelTier: str(flags['model-tier']),
      effortTier: str(flags['effort-tier']),
    });
    const nextAgents = { ...cur.agents, [name]: nextSpec };
    const res = saveModelConfig(HUB_ROOT, { mode: cur.mode, default: cur.default, agents: nextAgents }, { knownAgents, project: targetProject });
    const autoSync = maybeSync();
    out({ ok: true, ...res, autoSync }, t('models.cliUpdated') + (autoSync.ran && autoSync.ok ? ' (auto-synced)' : ''));
  } else if (cmd === 'reset-agent') {
    const name = rest[0];
    if (!name) {
      console.error(t('models.cliUsage'));
      process.exit(2);
    }
    const cur = loadModelConfig(HUB_ROOT, { project: projectFlag });
    const targetProject = projectFlag ?? (cur.activeProfile !== DEFAULT_PROFILE_ID ? cur.activeProfile : null);
    const nextAgents = { ...cur.agents };
    delete nextAgents[name];
    const res = saveModelConfig(HUB_ROOT, { mode: cur.mode, default: cur.default, agents: nextAgents }, { knownAgents, project: targetProject });
    const autoSync = maybeSync();
    out({ ok: true, ...res, autoSync }, t('models.cliUpdated') + (autoSync.ran && autoSync.ok ? ' (auto-synced)' : ''));
  } else {
    console.error(t('models.cliUsage'));
    process.exit(2);
  }
} catch (e) {
  console.error(`✖ ${e.message}`);
  process.exit(2);
}
