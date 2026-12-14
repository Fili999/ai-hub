// Logical memory layers (ROM / RAM / SSD) and access control for the virtual filesystem and memory engine.
// Zero dependencies. Enforces least privilege: ROM core policies and managed external items are never writable by agents.
import { tFor } from './i18n.mjs';

export const LAYERS = Object.freeze({ ROM: 'ROM', RAM: 'RAM', SSD: 'SSD' });
export const ACTORS = Object.freeze(['agent', 'user']);

/** Protected system policies and core instructions: always read-only for agents and VFS writes. */
export const ROM_POLICY_FILES = Object.freeze([
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'SECURITY.md',
  'docs/architecture.md',
  'docs/contracts.md',
  'docs/security.md',
  'docs/naming.md',
]);

/** User-editable hub configuration files: read-only for agents; edited via validated hub APIs/Settings/Lab. */
export const ROM_CONFIG_FILES = Object.freeze([
  'providers.json',
  'dependencies.json',
  'hub.config.json',
  'registry.json',
  'manifest.lock.json',
  'settings.json',
  'teams.json',
]);

/** Read-only workflow and template directories exposed under ROM. */
export const ROM_POLICY_DIRS = Object.freeze(['workflows', 'templates']);

/** Managed external copies (installer + lock): never manually or agent-edited. */
export const EXTERNAL_READONLY_DIRS = Object.freeze(['skills/external', 'agents/external']);

export const RAM_RETENTION_HOURS = Object.freeze({
  '1h': 1,
  '6h': 6,
  '24h': 24,
  '72h': 72,
  '7d': 168,
});

export class PermissionError extends Error {
  constructor(message, code = 'EACCES') {
    super(message);
    this.name = 'PermissionError';
    this.code = code;
  }
}

/** Converts settings value ('24h', '7d', or positive number) into hours. */
export function parseRetentionHours(v, fallback = 24) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(RAM_RETENTION_HOURS, v)) return RAM_RETENTION_HOURS[v];
  return fallback;
}

const normRel = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

/**
 * Classifies a hub-relative POSIX path into its logical memory layer, protection level and Git tracking policy.
 * @returns {{layer: 'ROM'|'RAM'|'SSD', protection: 'locked'|'config'|'managed-external'|'writable', gitTracked: boolean, category: string}}
 */
export function classifyHubPath(relPath) {
  const rel = normRel(relPath);
  if (rel === '.tmp/ram' || rel.startsWith('.tmp/ram/')) {
    return { layer: LAYERS.RAM, protection: 'writable', gitTracked: false, category: 'working-memory' };
  }
  if (rel === 'memory' || rel.startsWith('memory/')) {
    return { layer: LAYERS.SSD, protection: 'writable', gitTracked: true, category: 'persistent-memory' };
  }
  if (EXTERNAL_READONLY_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`))) {
    return { layer: LAYERS.ROM, protection: 'managed-external', gitTracked: true, category: 'external-readonly' };
  }
  if (ROM_POLICY_FILES.includes(rel) || ROM_POLICY_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`))) {
    return { layer: LAYERS.ROM, protection: 'locked', gitTracked: true, category: 'system-policy' };
  }
  if (ROM_CONFIG_FILES.includes(rel)) {
    return { layer: LAYERS.ROM, protection: 'config', gitTracked: true, category: 'system-config' };
  }
  if (rel === 'skills/own' || rel.startsWith('skills/own/')) {
    return { layer: LAYERS.SSD, protection: 'writable', gitTracked: true, category: 'skills-own' };
  }
  if (rel === 'agents/own' || rel.startsWith('agents/own/')) {
    return { layer: LAYERS.SSD, protection: 'writable', gitTracked: true, category: 'agents-own' };
  }
  if (rel === 'evaluations' || rel.startsWith('evaluations/') || rel === 'usage' || rel.startsWith('usage/')) {
    return { layer: LAYERS.SSD, protection: 'writable', gitTracked: true, category: 'telemetry' };
  }
  return { layer: LAYERS.SSD, protection: 'writable', gitTracked: true, category: 'hub-knowledge' };
}

/**
 * Effective VFS access level for a resource given hub settings and actor ('agent' | 'user').
 * Returns 'ro' | 'rw' | 'append-only'.
 */
export function effectiveAccess(meta, settings = {}, { actor = 'agent', mountWritable = false } = {}) {
  const role = ACTORS.includes(actor) ? actor : 'agent';
  if (meta.layer === LAYERS.ROM) {
    // Core policies, managed external copies, and agent writes to ROM are unconditionally read-only in VFS.
    if (role !== 'user' || meta.protection !== 'config') return 'ro';
    if (settings['memory.romStrict'] !== false) return 'ro';
    return mountWritable ? 'rw' : 'ro';
  }
  if (meta.layer === LAYERS.RAM) {
    if (settings['memory.ramEnabled'] === false) return 'ro';
    return mountWritable ? 'rw' : 'ro';
  }
  if (meta.layer === LAYERS.SSD) {
    if (!mountWritable) return 'ro';
    if (meta.category === 'persistent-memory') {
      if (settings['memory.mode'] === 'off') return 'ro';
      const policy = settings['memory.ssdWritePolicy'] ?? 'allow';
      if (policy === 'read-only') return 'ro';
      if (policy === 'append-only') return 'append-only';
      return 'rw';
    }
    return 'ro';
  }
  return 'ro';
}

/**
 * Verifies whether `actor` may perform `op` ('read'|'write'|'append'|'delete') on `vpath`.
 * Throws PermissionError when denied.
 */
export function assertPermission({ op, vpath, meta, settings = {}, actor = 'agent', mountWritable = false, t = tFor() }) {
  const role = ACTORS.includes(actor) ? actor : 'agent';
  if (op === 'read') return 'read';

  if (meta.layer === LAYERS.ROM) {
    if (meta.protection === 'managed-external') {
      throw new PermissionError(t('permissions.romExternal', { path: vpath }), 'ROM_PROTECTED');
    }
    if (meta.protection === 'locked' || role !== 'user' || settings['memory.romStrict'] !== false) {
      throw new PermissionError(t('permissions.romReadOnly', { path: vpath }), 'ROM_PROTECTED');
    }
    if (!mountWritable) {
      throw new PermissionError(t('permissions.mountReadOnly', { path: vpath }), 'EACCES');
    }
    return op;
  }

  if (meta.layer === LAYERS.RAM) {
    if (settings['memory.ramEnabled'] === false) {
      throw new PermissionError(t('permissions.ramDisabled'), 'RAM_DISABLED');
    }
    if (!mountWritable) {
      throw new PermissionError(t('permissions.mountReadOnly', { path: vpath }), 'EACCES');
    }
    return op;
  }

  if (meta.layer === LAYERS.SSD) {
    if (!mountWritable || meta.category !== 'persistent-memory') {
      throw new PermissionError(t('permissions.mountReadOnly', { path: vpath }), 'EACCES');
    }
    if (settings['memory.mode'] === 'off') {
      throw new PermissionError(t('permissions.ssdDisabled'), 'SSD_DISABLED');
    }
    const policy = settings['memory.ssdWritePolicy'] ?? 'allow';
    if (policy === 'read-only') {
      throw new PermissionError(t('permissions.ssdReadOnly', { path: vpath }), 'SSD_READ_ONLY');
    }
    if (policy === 'append-only' && op !== 'append') {
      throw new PermissionError(t('permissions.ssdAppendOnly', { path: vpath }), 'SSD_APPEND_ONLY');
    }
    if (op === 'delete') {
      throw new PermissionError(t('permissions.ssdNoDelete', { path: vpath }), 'EACCES');
    }
    return op;
  }

  throw new PermissionError(t('permissions.denied', { path: vpath }), 'EACCES');
}

/** Structured summary of active layer permissions for diagnostics and the Lab UI. */
export function permissionSummary(settings = {}) {
  return {
    ROM: {
      layer: LAYERS.ROM,
      strict: settings['memory.romStrict'] !== false,
      agentAccess: 'ro',
      userConfigAccess: settings['memory.romStrict'] !== false ? 'validated-api-only' : 'rw',
      policyFiles: [...ROM_POLICY_FILES],
      configFiles: [...ROM_CONFIG_FILES],
      protectedDirs: [...ROM_POLICY_DIRS, ...EXTERNAL_READONLY_DIRS],
    },
    RAM: {
      layer: LAYERS.RAM,
      enabled: settings['memory.ramEnabled'] !== false,
      retention: settings['memory.ramRetention'] ?? '24h',
      retentionHours: parseRetentionHours(settings['memory.ramRetention']),
      defaultVisibility: settings['memory.ramDefaultVisibility'] ?? 'shared',
      agentAccess: settings['memory.ramEnabled'] !== false ? 'rw' : 'ro',
      gitTracked: false,
    },
    SSD: {
      layer: LAYERS.SSD,
      mode: settings['memory.mode'] ?? 'propose',
      writePolicy: settings['memory.ssdWritePolicy'] ?? 'allow',
      agentAccess:
        settings['memory.mode'] === 'off'
          ? 'ro'
          : (settings['memory.ssdWritePolicy'] ?? 'allow') === 'read-only'
            ? 'ro'
            : (settings['memory.ssdWritePolicy'] ?? 'allow') === 'append-only'
              ? 'append-only'
              : 'rw',
      gitTracked: true,
    },
  };
}
