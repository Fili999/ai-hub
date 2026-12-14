// Model assignment configuration: Single Model, Multi Model, and Hybrid modes.
// Lives inside settings.json ("models" section) and reuses providers.json adapters, portable tiers,
// and tool-specific identifiers without hardcoding provider model names or creating a second registry.
import path from 'node:path';
import { readJson, writeJson } from './util.mjs';
import { EFFORT_TIERS, MODEL_TIERS, PROVIDER_IDS, agentEffort, agentModel, loadProviders } from './providers.mjs';
import { tFor } from './i18n.mjs';

export const MODEL_MODES = Object.freeze(['single', 'multi', 'hybrid']);
export const DEFAULT_MODEL_MODE = 'multi';
export const DEFAULT_PROFILE_ID = 'default';

const SETTINGS_FILE = 'settings.json';
const ID_RE = /^[A-Za-z0-9][\w.:@/+-]{0,120}$/;
const AGENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

const isInheritToken = (v) => v === 'inherit' || v === 'session';
const cleanStr = (v) => (typeof v === 'string' ? v.trim() : '');

/** Normalizes a single model/effort spec (default or per-agent). */
export function normalizeSpec(raw) {
  if (raw === 'inherit' || raw === true) return { inherit: true };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (raw.inherit === true) out.inherit = true;
  const model = cleanStr(raw.model);
  const effort = cleanStr(raw.effort);
  const modelTier = cleanStr(raw['model-tier'] ?? raw.modelTier);
  const effortTier = cleanStr(raw['effort-tier'] ?? raw.effortTier);
  if (model) out.model = model;
  if (effort) out.effort = effort;
  if (modelTier) out['model-tier'] = modelTier;
  if (effortTier) out['effort-tier'] = effortTier;

  const tools = {};
  if (raw.tools && typeof raw.tools === 'object' && !Array.isArray(raw.tools)) {
    for (const [tid, ts] of Object.entries(raw.tools)) {
      if (!ts || typeof ts !== 'object' || Array.isArray(ts)) continue;
      const entry = {};
      const tm = cleanStr(ts.model);
      const te = cleanStr(ts.effort);
      if (tm) entry.model = tm;
      if (te) entry.effort = te;
      if (Object.keys(entry).length) tools[tid] = entry;
    }
  }
  // Also accept flat <tool>-model / <tool>-effort fields (same convention as agent frontmatter)
  for (const tid of PROVIDER_IDS) {
    const fm = cleanStr(raw[`${tid}-model`]);
    const fe = cleanStr(raw[`${tid}-effort`]);
    if (fm || fe) {
      tools[tid] = { ...(tools[tid] ?? {}), ...(fm ? { model: fm } : {}), ...(fe ? { effort: fe } : {}) };
    }
  }
  if (Object.keys(tools).length) out.tools = tools;
  return out;
}

function normalizeProfileBlock(raw = {}, fallbackTiers = null) {
  const mode = MODEL_MODES.includes(raw?.mode) ? raw.mode : DEFAULT_MODEL_MODE;
  const def = normalizeSpec(raw?.default ?? {});
  if (fallbackTiers) {
    if (!def['model-tier'] && MODEL_TIERS.includes(fallbackTiers.defaultModelTier)) def['model-tier'] = fallbackTiers.defaultModelTier;
    if (!def['effort-tier'] && EFFORT_TIERS.includes(fallbackTiers.defaultEffortTier)) def['effort-tier'] = fallbackTiers.defaultEffortTier;
  }
  const agents = {};
  if (raw?.agents && typeof raw.agents === 'object' && !Array.isArray(raw.agents)) {
    for (const [name, spec] of Object.entries(raw.agents)) {
      if (!AGENT_NAME_RE.test(name)) continue;
      const norm = normalizeSpec(spec);
      if (Object.keys(norm).length) agents[name] = norm;
    }
  }
  return { mode, default: def, agents };
}

/**
 * Loads the normalized model assignment configuration from settings.json (backwards compatible).
 * Supports per-project profiles under `models.projects.<projectId>` and `models.activeProfile`.
 * Top-level `{ mode, default, agents }` reflect the effective selected/active profile.
 */
export function loadModelConfig(root, { project = null } = {}) {
  let data = {};
  try {
    data = readJson(path.join(root, SETTINGS_FILE), {});
  } catch {
    /* invalid settings.json is reported by settingsProblems */
  }
  const m = data?.models && typeof data.models === 'object' && !Array.isArray(data.models) ? data.models : {};
  const global = normalizeProfileBlock(m, { defaultModelTier: m.defaultModelTier, defaultEffortTier: m.defaultEffortTier });

  const projects = {};
  if (m.projects && typeof m.projects === 'object' && !Array.isArray(m.projects)) {
    for (const [pid, rawProf] of Object.entries(m.projects)) {
      if (!PROJECT_ID_RE.test(pid) || pid === DEFAULT_PROFILE_ID || !rawProf || typeof rawProf !== 'object' || Array.isArray(rawProf)) continue;
      const block = normalizeProfileBlock(rawProf);
      const label = cleanStr(rawProf.label).slice(0, 60) || pid;
      projects[pid] = { id: pid, label, ...block };
    }
  }

  const storedActive = typeof m.activeProfile === 'string' && projects[m.activeProfile] ? m.activeProfile : DEFAULT_PROFILE_ID;
  const selectedProfile =
    project && project !== DEFAULT_PROFILE_ID && projects[project]
      ? project
      : project === DEFAULT_PROFILE_ID
        ? DEFAULT_PROFILE_ID
        : storedActive;
  const active = selectedProfile !== DEFAULT_PROFILE_ID && projects[selectedProfile] ? projects[selectedProfile] : global;

  return {
    mode: active.mode,
    default: active.default,
    agents: active.agents,
    activeProfile: storedActive,
    selectedProfile,
    global,
    projects,
  };
}

function validateSpec(label, raw, providers, enabledIds, issues, t) {
  if (raw === undefined || raw === null || raw === 'inherit') return;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    issues.push({ level: 'error', path: label, message: t('models.error.invalidSpec', { label }) });
    return;
  }
  const spec = normalizeSpec(raw);
  const checkId = (field, val) => {
    if (!val || isInheritToken(val)) return true;
    if (!ID_RE.test(val)) {
      issues.push({ level: 'error', path: `${label}.${field}`, message: t('models.error.badId', { label, field, value: val }) });
      return false;
    }
    return true;
  };

  if (spec['model-tier'] && !isInheritToken(spec['model-tier']) && !MODEL_TIERS.includes(spec['model-tier'])) {
    issues.push({ level: 'error', path: `${label}.model-tier`, message: t('models.error.badTier', { label, value: spec['model-tier'], valid: MODEL_TIERS.join(', ') }) });
  }
  if (spec['effort-tier'] && !isInheritToken(spec['effort-tier']) && !EFFORT_TIERS.includes(spec['effort-tier'])) {
    issues.push({ level: 'error', path: `${label}.effort-tier`, message: t('models.error.badEffortTier', { label, value: spec['effort-tier'], valid: EFFORT_TIERS.join(', ') }) });
  }

  if (spec.model && checkId('model', spec.model) && !isInheritToken(spec.model)) {
    const claude = providers.claude;
    if (claude?.models?.length && !claude.models.includes(spec.model)) {
      issues.push({ level: 'warn', path: `${label}.model`, message: t('models.warn.modelNotInList', { label, tool: claude.name ?? 'Claude Code', model: spec.model }) });
    }
  }
  if (spec.effort && checkId('effort', spec.effort) && !isInheritToken(spec.effort)) {
    const claude = providers.claude;
    if (claude?.efforts?.length && !claude.efforts.includes(spec.effort)) {
      issues.push({ level: 'error', path: `${label}.effort`, message: t('models.error.unsupportedEffort', { label, tool: claude.name ?? 'Claude Code', effort: spec.effort, valid: claude.efforts.join(', ') }) });
    }
  }

  // Tool-specific overrides
  for (const [tid, ts] of Object.entries(spec.tools ?? {})) {
    if (!PROVIDER_IDS.includes(tid)) {
      issues.push({ level: 'error', path: `${label}.tools.${tid}`, message: t('models.error.unknownTool', { label, tool: tid, known: PROVIDER_IDS.join(', ') }) });
      continue;
    }
    const p = providers[tid];
    if (!p) continue;
    if (ts.model && checkId(`tools.${tid}.model`, ts.model) && !isInheritToken(ts.model)) {
      if (p.models?.length && !p.models.includes(ts.model)) {
        issues.push({ level: 'warn', path: `${label}.tools.${tid}.model`, message: t('models.warn.modelNotInList', { label, tool: p.name ?? tid, model: ts.model }) });
      }
    }
    if (ts.effort && checkId(`tools.${tid}.effort`, ts.effort) && !isInheritToken(ts.effort)) {
      if (!p.efforts?.length) {
        issues.push({ level: 'error', path: `${label}.tools.${tid}.effort`, message: t('models.error.toolNoEffort', { label, tool: p.name ?? tid }) });
      } else if (!p.efforts.includes(ts.effort)) {
        issues.push({ level: 'error', path: `${label}.tools.${tid}.effort`, message: t('models.error.unsupportedEffort', { label, tool: p.name ?? tid, effort: ts.effort, valid: p.efforts.join(', ') }) });
      }
    }
  }

  // Informative warning if a portable tier is used while an enabled tool has no tier mapping (and no explicit tool override)
  for (const tid of enabledIds) {
    const p = providers[tid];
    if (!p) continue;
    if (spec['model-tier'] && !isInheritToken(spec['model-tier']) && !spec.tools?.[tid]?.model && !(tid === 'claude' && spec.model)) {
      if (!p.tiers?.[spec['model-tier']]) {
        issues.push({ level: 'warn', path: `${label}.model-tier`, message: t('models.warn.unmappedTier', { label, tier: spec['model-tier'], tool: p.name ?? tid }) });
      }
    }
    if (spec['effort-tier'] && !isInheritToken(spec['effort-tier']) && !spec.tools?.[tid]?.effort && !(tid === 'claude' && spec.effort)) {
      if (!p.effortMap?.[spec['effort-tier']] && p.efforts?.length) {
        issues.push({ level: 'warn', path: `${label}.effort-tier`, message: t('models.warn.unmappedEffortTier', { label, tier: spec['effort-tier'], tool: p.name ?? tid }) });
      }
    }
  }
}

function validateProfileBlock(prefix, raw, providers, enabledIds, knownAgents, issues, t) {
  if (raw.mode !== undefined && !MODEL_MODES.includes(raw.mode)) {
    issues.push({ level: 'error', path: `${prefix}.mode`, message: t('models.error.badMode', { value: String(raw.mode), valid: MODEL_MODES.join(', ') }) });
  }
  validateSpec(`${prefix}.default`, raw.default, providers, enabledIds, issues, t);
  if (raw.agents !== undefined) {
    if (!raw.agents || typeof raw.agents !== 'object' || Array.isArray(raw.agents)) {
      issues.push({ level: 'error', path: `${prefix}.agents`, message: t('models.error.invalidAgents') });
    } else {
      for (const [name, spec] of Object.entries(raw.agents)) {
        if (!AGENT_NAME_RE.test(name)) {
          issues.push({ level: 'error', path: `${prefix}.agents.${name}`, message: t('models.error.badAgentName', { name: String(name).slice(0, 60) }) });
          continue;
        }
        if (Array.isArray(knownAgents) && knownAgents.length && !knownAgents.includes(name)) {
          issues.push({ level: 'warn', path: `${prefix}.agents.${name}`, message: t('models.warn.unknownAgent', { name }) });
        }
        validateSpec(`${prefix}.agents.${name}`, spec, providers, enabledIds, issues, t);
      }
    }
  }
}

/**
 * Validates a raw models config object (global + optional project profiles) against providers.json.
 * Returns { ok: boolean, errors: [], warnings: [], issues: [{level, path, message}] }.
 */
export function validateModelConfig(raw, providers, { enabledProviders = null, knownAgents = null, t = tFor() } = {}) {
  const issues = [];
  if (raw === undefined || raw === null) return { ok: true, errors: [], warnings: [], issues };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    issues.push({ level: 'error', path: 'models', message: t('models.error.invalidObject') });
    return { ok: false, errors: issues, warnings: [], issues };
  }
  const enabledIds = Array.isArray(enabledProviders) ? enabledProviders : Object.keys(providers);
  validateProfileBlock('models', raw, providers, enabledIds, knownAgents, issues, t);

  if (raw.projects !== undefined) {
    if (!raw.projects || typeof raw.projects !== 'object' || Array.isArray(raw.projects)) {
      issues.push({ level: 'error', path: 'models.projects', message: t('models.error.invalidProjects') });
    } else {
      for (const [pid, prof] of Object.entries(raw.projects)) {
        if (!PROJECT_ID_RE.test(pid) || pid === DEFAULT_PROFILE_ID) {
          issues.push({ level: 'error', path: `models.projects.${pid}`, message: t('models.error.badProjectId', { id: String(pid).slice(0, 60) }) });
          continue;
        }
        if (!prof || typeof prof !== 'object' || Array.isArray(prof)) {
          issues.push({ level: 'error', path: `models.projects.${pid}`, message: t('models.error.invalidSpec', { label: `models.projects.${pid}` }) });
          continue;
        }
        validateProfileBlock(`models.projects.${pid}`, prof, providers, enabledIds, knownAgents, issues, t);
      }
    }
  }

  if (raw.activeProfile !== undefined && raw.activeProfile !== DEFAULT_PROFILE_ID) {
    if (typeof raw.activeProfile !== 'string' || !raw.projects?.[raw.activeProfile]) {
      issues.push({ level: 'warn', path: 'models.activeProfile', message: t('models.warn.unknownProfile', { id: String(raw.activeProfile).slice(0, 60) }) });
    }
  }

  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warn');
  return { ok: errors.length === 0, errors, warnings, issues };
}

/** Validates settings.json's models.default & models.agents sections (used by settingsProblems & doctor). */
export function modelConfigProblems(root, { knownAgents = null } = {}) {
  let data = {};
  try {
    data = readJson(path.join(root, SETTINGS_FILE), {});
  } catch {
    return [];
  }
  if (!data?.models) return [];
  const providers = loadProviders(root);
  const enabled = Object.keys(providers).filter((id) => {
    const v = data?.providers?.[id];
    return typeof v === 'boolean' ? v : id === 'claude';
  });
  return validateModelConfig(data.models, providers, { enabledProviders: enabled, knownAgents, t: tFor(root) }).issues;
}

/** Converts a normalized spec into a frontmatter-like data object understood by providers.mjs helpers. */
function specToFrontmatter(spec) {
  const fm = {};
  if (!spec || spec.inherit) return fm;
  if (spec.model && !isInheritToken(spec.model)) fm.model = spec.model;
  if (spec.effort && !isInheritToken(spec.effort)) fm.effort = spec.effort;
  if (spec['model-tier'] && !isInheritToken(spec['model-tier'])) fm['model-tier'] = spec['model-tier'];
  if (spec['effort-tier'] && !isInheritToken(spec['effort-tier'])) fm['effort-tier'] = spec['effort-tier'];
  for (const [tid, ts] of Object.entries(spec.tools ?? {})) {
    if (ts.model && !isInheritToken(ts.model)) {
      if (tid === 'claude') fm.model = ts.model;
      else fm[`${tid}-model`] = ts.model;
    }
    if (ts.effort && !isInheritToken(ts.effort)) {
      if (tid === 'claude') fm.effort = ts.effort;
      else fm[`${tid}-effort`] = ts.effort;
    }
  }
  return fm;
}

const hasModelFields = (spec) =>
  Boolean(
    spec &&
      (spec.inherit ||
        spec.model ||
        spec['model-tier'] ||
        Object.values(spec.tools ?? {}).some((ts) => Boolean(ts?.model))),
  );

const hasEffortFields = (spec) =>
  Boolean(
    spec &&
      (spec.inherit ||
        spec.effort ||
        spec['effort-tier'] ||
        Object.values(spec.tools ?? {}).some((ts) => Boolean(ts?.effort))),
  );

const explicitModelForTool = (p, spec) => {
  if (!spec) return undefined;
  if (spec.tools?.[p.id]?.model) return spec.tools[p.id].model;
  if (p.id === 'claude' && spec.model) return spec.model;
  return undefined;
};

const explicitEffortForTool = (p, spec) => {
  if (!spec) return undefined;
  if (spec.tools?.[p.id]?.effort) return spec.tools[p.id].effort;
  if (p.id === 'claude' && spec.effort) return spec.effort;
  return undefined;
};

/** Resolves a model ID for one provider from one spec (ignoring inherit tokens). */
function resolveModelFromSpec(p, spec) {
  if (!spec || spec.inherit) return null;
  const exp = explicitModelForTool(p, spec);
  if (exp === 'session' || exp === 'inherit') return null;
  const fm = specToFrontmatter(spec);
  return agentModel(p, fm);
}

function resolveEffortFromSpec(p, spec) {
  if (!spec || spec.inherit) return null;
  const exp = explicitEffortForTool(p, spec);
  if (exp === 'session' || exp === 'inherit') return null;
  const fm = specToFrontmatter(spec);
  return agentEffort(p, fm);
}

/**
 * Resolves effective {model, effort, source, mode, overridden} for a single (provider, agent) pair.
 * Preserves 100% backwards compatibility when mode === 'multi' and no override exists for this agent.
 */
export function resolveAgentModelPolicy(provider, agentName, agentData = {}, modelConfig = null) {
  const cfg = modelConfig ?? { mode: DEFAULT_MODEL_MODE, default: {}, agents: {} };
  const mode = MODEL_MODES.includes(cfg.mode) ? cfg.mode : DEFAULT_MODEL_MODE;
  const def = normalizeSpec(cfg.default ?? {});
  const ov = cfg.agents?.[agentName] ? normalizeSpec(cfg.agents[agentName]) : null;

  const fmModel = agentModel(provider, agentData);
  const fmEffort = agentEffort(provider, agentData);

  if (mode === 'single') {
    const model = resolveModelFromSpec(provider, def);
    const effort = resolveEffortFromSpec(provider, def);
    return {
      mode,
      model,
      effort,
      modelSource: model ? 'global-default' : 'session-inherit',
      effortSource: effort ? 'global-default' : 'session-inherit',
      overridden: true,
    };
  }

  if (mode === 'hybrid') {
    // Model: agent override (unless 'inherit' → global default; 'session' → session null), then global default, then frontmatter if default has no model policy
    let model;
    let modelSource;
    const ovExpModel = explicitModelForTool(provider, ov);
    const ovModelTier = ov?.['model-tier'];
    const ovInheritsGlobal = Boolean(ov?.inherit || ovExpModel === 'inherit' || ovModelTier === 'inherit');
    const ovForcesSession = ovExpModel === 'session' || ovModelTier === 'session';

    if (ovForcesSession) {
      model = null;
      modelSource = 'session-inherit';
    } else if (ov && !ovInheritsGlobal && (ovExpModel || ovModelTier)) {
      model = resolveModelFromSpec(provider, ov);
      modelSource = model ? 'agent-override' : 'session-inherit';
    } else if (hasModelFields(def)) {
      model = resolveModelFromSpec(provider, def);
      modelSource = model ? 'global-default' : 'session-inherit';
    } else {
      model = fmModel;
      modelSource = model ? 'frontmatter' : 'session-inherit';
    }

    // Effort: same priority independently so an agent can override model while inheriting global effort
    let effort;
    let effortSource;
    const ovExpEffort = explicitEffortForTool(provider, ov);
    const ovEffortTier = ov?.['effort-tier'];
    const ovEffortInheritsGlobal = Boolean(ov?.inherit || ovExpEffort === 'inherit' || ovEffortTier === 'inherit');
    const ovEffortForcesSession = ovExpEffort === 'session' || ovEffortTier === 'session';

    if (ovEffortForcesSession) {
      effort = null;
      effortSource = 'session-inherit';
    } else if (ov && !ovEffortInheritsGlobal && (ovExpEffort || ovEffortTier)) {
      effort = resolveEffortFromSpec(provider, ov);
      effortSource = effort ? 'agent-override' : 'session-inherit';
    } else if (hasEffortFields(def)) {
      effort = resolveEffortFromSpec(provider, def);
      effortSource = effort ? 'global-default' : 'session-inherit';
    } else {
      effort = fmEffort;
      effortSource = effort ? 'frontmatter' : 'session-inherit';
    }

    return {
      mode,
      model,
      effort,
      modelSource,
      effortSource,
      overridden: Boolean(ov || hasModelFields(def) || hasEffortFields(def)),
    };
  }

  // mode === 'multi': independent per-agent configuration (override > frontmatter)
  let model = fmModel;
  let modelSource = fmModel ? 'frontmatter' : 'session-inherit';
  if (ov) {
    const ovExpModel = explicitModelForTool(provider, ov);
    const ovModelTier = ov['model-tier'];
    if (ov.inherit || isInheritToken(ovExpModel) || isInheritToken(ovModelTier)) {
      model = null;
      modelSource = 'session-inherit';
    } else if (ovExpModel || ovModelTier) {
      model = resolveModelFromSpec(provider, ov);
      modelSource = model ? 'agent-override' : 'session-inherit';
    }
  }

  let effort = fmEffort;
  let effortSource = fmEffort ? 'frontmatter' : 'session-inherit';
  if (ov) {
    const ovExpEffort = explicitEffortForTool(provider, ov);
    const ovEffortTier = ov['effort-tier'];
    if (ov.inherit || isInheritToken(ovExpEffort) || isInheritToken(ovEffortTier)) {
      effort = null;
      effortSource = 'session-inherit';
    } else if (ovExpEffort || ovEffortTier) {
      effort = resolveEffortFromSpec(provider, ov);
      effortSource = effort ? 'agent-override' : 'session-inherit';
    }
  }

  return {
    mode,
    model,
    effort,
    modelSource,
    effortSource,
    overridden: Boolean(ov),
  };
}

/** Validates and saves the global or per-project model configuration into settings.json atomically. */
export function saveModelConfig(root, nextConfig, { knownAgents = null, project = null, label = null, activate = null } = {}) {
  const t = tFor(root);
  const providers = loadProviders(root);
  const file = path.join(root, SETTINGS_FILE);
  let data = {};
  try {
    data = readJson(file, {});
  } catch {
    data = {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  const enabled = Object.keys(providers).filter((id) => {
    const v = data?.providers?.[id];
    return typeof v === 'boolean' ? v : id === 'claude';
  });

  const existing = loadModelConfig(root);
  const targetProject = project && project !== DEFAULT_PROFILE_ID ? String(project).trim() : null;
  if (targetProject && (!PROJECT_ID_RE.test(targetProject) || targetProject === DEFAULT_PROFILE_ID)) {
    throw new Error(t('models.error.badProjectId', { id: targetProject.slice(0, 60) }));
  }

  const normalizedBlock = {
    mode: nextConfig?.mode ?? DEFAULT_MODEL_MODE,
    default: normalizeSpec(nextConfig?.default ?? {}),
    agents: {},
  };
  if (nextConfig?.agents && typeof nextConfig.agents === 'object' && !Array.isArray(nextConfig.agents)) {
    for (const [name, spec] of Object.entries(nextConfig.agents)) {
      const n = normalizeSpec(spec);
      if (Object.keys(n).length) normalizedBlock.agents[name] = n;
    }
  }

  const nextProjects = Object.fromEntries(
    Object.entries(existing.projects).map(([pid, p]) => [
      pid,
      { label: p.label, mode: p.mode, default: p.default, agents: p.agents },
    ]),
  );

  let nextGlobal = { mode: existing.global.mode, default: existing.global.default, agents: existing.global.agents };
  if (targetProject) {
    const cleanLabel = cleanStr(label ?? nextConfig?.label ?? existing.projects[targetProject]?.label).slice(0, 60) || targetProject;
    nextProjects[targetProject] = { label: cleanLabel, ...normalizedBlock };
  } else {
    nextGlobal = normalizedBlock;
  }

  let nextActive = existing.activeProfile;
  if (activate === true) nextActive = targetProject ?? DEFAULT_PROFILE_ID;
  else if (typeof nextConfig?.activeProfile === 'string') nextActive = nextConfig.activeProfile;
  if (nextActive !== DEFAULT_PROFILE_ID && !nextProjects[nextActive]) nextActive = DEFAULT_PROFILE_ID;

  const fullCandidate = {
    ...nextGlobal,
    activeProfile: nextActive,
    ...(Object.keys(nextProjects).length ? { projects: nextProjects } : {}),
  };

  const check = validateModelConfig(fullCandidate, providers, { enabledProviders: enabled, knownAgents, t });
  if (!check.ok) {
    const err = new Error(check.errors.map((e) => e.message).join(' '));
    err.issues = check.issues;
    throw err;
  }

  data.version ??= 1;
  data.models = {
    mode: nextGlobal.mode,
    activeProfile: nextActive,
    defaultModelTier: MODEL_TIERS.includes(nextGlobal.default['model-tier']) ? nextGlobal.default['model-tier'] : 'inherit',
    defaultEffortTier: EFFORT_TIERS.includes(nextGlobal.default['effort-tier']) ? nextGlobal.default['effort-tier'] : 'inherit',
    default: nextGlobal.default,
    agents: nextGlobal.agents,
    ...(Object.keys(nextProjects).length ? { projects: nextProjects } : {}),
  };
  writeJson(file, data);
  return { config: loadModelConfig(root, { project: targetProject ?? nextActive }), validation: check };
}

/** Switches the active model profile ('default' or a saved project id) in settings.json. */
export function setActiveModelProfile(root, profileId) {
  const t = tFor(root);
  const target = String(profileId ?? '').trim() || DEFAULT_PROFILE_ID;
  const existing = loadModelConfig(root);
  if (target !== DEFAULT_PROFILE_ID && !existing.projects[target]) {
    throw new Error(t('models.error.profileNotFound', { id: target.slice(0, 60) }));
  }
  const file = path.join(root, SETTINGS_FILE);
  let data = {};
  try {
    data = readJson(file, {});
  } catch {
    data = {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  data.version ??= 1;
  data.models = data.models && typeof data.models === 'object' && !Array.isArray(data.models) ? data.models : {};
  data.models.activeProfile = target;
  writeJson(file, data);
  return loadModelConfig(root);
}

/** Deletes a saved per-project model profile (never 'default'). */
export function deleteModelProfile(root, profileId) {
  const t = tFor(root);
  const target = String(profileId ?? '').trim();
  if (!target || target === DEFAULT_PROFILE_ID) {
    throw new Error(t('models.error.cannotDeleteDefault'));
  }
  const existing = loadModelConfig(root);
  if (!existing.projects[target]) {
    throw new Error(t('models.error.profileNotFound', { id: target.slice(0, 60) }));
  }
  const file = path.join(root, SETTINGS_FILE);
  let data = {};
  try {
    data = readJson(file, {});
  } catch {
    data = {};
  }
  if (data?.models?.projects) {
    delete data.models.projects[target];
    if (!Object.keys(data.models.projects).length) delete data.models.projects;
  }
  if (data?.models?.activeProfile === target) data.models.activeProfile = DEFAULT_PROFILE_ID;
  writeJson(file, data);
  return loadModelConfig(root);
}

/** Resolves the effective matrix across all catalog agents and all providers (for Lab UI and diagnostics). */
export function resolveModelMatrix(root, agents = [], settings = {}, { profile = null } = {}) {
  const providers = loadProviders(root);
  const config = loadModelConfig(root, { project: profile });
  const enabled = Object.keys(providers).filter((id) => Boolean(settings[`providers.${id}`]));
  const validation = validateModelConfig(
    {
      ...config.global,
      activeProfile: config.activeProfile,
      ...(Object.keys(config.projects).length ? { projects: config.projects } : {}),
    },
    providers,
    {
      enabledProviders: enabled.length ? enabled : Object.keys(providers),
      knownAgents: agents.map((a) => a.name),
      t: tFor(root),
    },
  );

  const rows = agents.map((a) => {
    const rawData = {
      model: a.model ?? undefined,
      effort: a.effort ?? undefined,
      'model-tier': a.modelTier ?? undefined,
      'effort-tier': a.effortTier ?? undefined,
      ...(a.toolModels ?? {}),
    };
    const resolved = {};
    for (const [pid, p] of Object.entries(providers)) {
      resolved[pid] = resolveAgentModelPolicy(p, a.name, rawData, config);
    }
    return {
      name: a.name,
      id: a.id,
      origin: a.origin,
      frontmatter: {
        model: a.model ?? null,
        effort: a.effort ?? null,
        modelTier: a.modelTier ?? null,
        effortTier: a.effortTier ?? null,
      },
      override: config.agents[a.name] ?? null,
      resolved,
    };
  });

  const profiles = [
    {
      id: DEFAULT_PROFILE_ID,
      label: 'Global (default)',
      mode: config.global.mode,
      overridesCount: Object.keys(config.global.agents).length,
      isActive: config.activeProfile === DEFAULT_PROFILE_ID,
    },
    ...Object.values(config.projects)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((p) => ({
        id: p.id,
        label: p.label,
        mode: p.mode,
        overridesCount: Object.keys(p.agents).length,
        isActive: config.activeProfile === p.id,
      })),
  ];

  return {
    mode: config.mode,
    activeProfile: config.activeProfile,
    selectedProfile: config.selectedProfile,
    profiles,
    config,
    providers,
    enabledProviders: enabled,
    tiers: { model: [...MODEL_TIERS], effort: [...EFFORT_TIERS] },
    rows,
    validation,
  };
}
