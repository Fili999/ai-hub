// RAM — Temporary, session-isolated working memory stored in .tmp/ram/ (Git-ignored).
// Holds task scratchpads, intermediate outputs, and local retrieval telemetry without polluting Git
// or dumping large working blobs into LLM context. Uses safefs.mjs for every read/write/delete and
// memorySecret() to block accidental credential storage.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readSettings } from './settings.mjs';
import { memorySecret } from './memory.mjs';
import { estimateTokens } from './usage.mjs';
import { PermissionError, parseRetentionHours } from './permissions.mjs';
import {
  UnsafePathError,
  appendFileSafe,
  assertContained,
  readFileSafe,
  relParts,
  safeDir,
  safeStat,
  writeFileSafe,
} from './safefs.mjs';
import { stems } from './text.mjs';
import { tFor } from './i18n.mjs';

export const RAM_REL_DIR = '.tmp/ram';
export const RAM_PARTS = Object.freeze(['.tmp', 'ram']);
export const RAM_META_FILE = '_meta.json';
export const RAM_TELEMETRY_FILE = '_telemetry.json';
export const RAM_MAX_BYTES = 256 * 1024;
export const RAM_MAX_SESSIONS = 100;
export const RAM_MAX_ENTRIES_PER_SESSION = 100;
export const AGENT_STATUSES = Object.freeze(['idle', 'running', 'waiting_question', 'blocked', 'done']);
export const RAM_VISIBILITIES = Object.freeze(['shared', 'private']);
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TELEMETRY_LIMIT = 50;
const MAX_EVENTS = 30;
const MAX_QUESTIONS = 25;

export class RamError extends Error {}

function guarded(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof UnsafePathError) throw new RamError(e.message);
    throw e;
  }
}

/** Validates a RAM session identifier (single path segment, no traversal). */
export function checkSessionId(sessionId, t = tFor()) {
  const id = String(sessionId ?? '').trim();
  if (!SESSION_RE.test(id) || id.includes('..') || id.startsWith('_') || id.startsWith('.')) {
    throw new RamError(t('ram.badSession', { id: id.slice(0, 60) }));
  }
  return id;
}

/** Validates a relative entry path inside a RAM session. */
export function checkEntryParts(entryPath, t = tFor()) {
  let parts;
  try {
    parts = relParts(entryPath, t);
  } catch (e) {
    throw new RamError(e.message);
  }
  if (parts.length > 3) throw new RamError(t('ram.pathTooDeep'));
  if (parts[0] === RAM_META_FILE || parts.some((p) => p.startsWith('.'))) {
    throw new RamError(t('ram.reservedName', { name: parts.join('/') }));
  }
  return parts;
}

function assertRamEnabled(root, settings, t) {
  const s = settings ?? readSettings(root);
  if (s['memory.ramEnabled'] === false) throw new PermissionError(t('permissions.ramDisabled'), 'RAM_DISABLED');
  return s;
}

const normAgentName = (a) => String(a ?? '').replace(/^agent:/, '').trim().toLowerCase().slice(0, 80);

function normalizeAllowedAgents(list) {
  const arr = Array.isArray(list) ? list : typeof list === 'string' ? list.split(',') : [];
  return [...new Set(arr.map(normAgentName).filter(Boolean))].slice(0, 20);
}

/**
 * Checks whether `{ actor, agent }` may access a RAM session according to its visibility (`shared` | `private`),
 * `ownerAgent`, and `allowedAgents`.
 * FAIL-CLOSED for agents: missing, incomplete, or invalid metadata (`visibility` not explicitly `'shared'` or `'private'`,
 * or `metaValid === false`) ALWAYS denies agent access. Users always retain access for inspection and recovery.
 */
export function canAccessRamSession(meta, { actor = 'agent', agent = null, requireOwner = false } = {}) {
  if (actor === 'user') return true;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
  if (meta.metaValid === false) return false;
  if (!RAM_VISIBILITIES.includes(meta.visibility)) return false;

  const caller = normAgentName(agent);
  const owner = normAgentName(meta.ownerAgent || meta.agent);
  const vis = meta.visibility;

  if (requireOwner) {
    if (owner) return Boolean(caller && caller === owner);
    return vis !== 'private';
  }
  if (vis !== 'private') return true;
  if (!caller) return false;
  if (owner && caller === owner) return true;
  const allowed = normalizeAllowedAgents(meta.allowedAgents);
  return allowed.includes(caller);
}

/**
 * Reads and validates `_meta.json` for a RAM session without silently falling back to `{}` on errors.
 * Propagates `UnsafePathError` (symlinks/traversal). Returns `{ ok, exists, reason, meta }`.
 */
export function readMetaResult(root, sessionId, t = tFor(root)) {
  const sessStat = safeStat(root, [...RAM_PARTS, sessionId], { t });
  if (!sessStat) return { ok: false, exists: false, reason: 'missing-session', meta: {} };
  if (!sessStat.stat.isDirectory()) return { ok: false, exists: true, reason: 'unreadable', meta: {} };

  let raw;
  try {
    raw = readFileSafe(root, [...RAM_PARTS, sessionId, RAM_META_FILE], { maxBytes: 64 * 1024, truncate: false, t });
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: false, exists: true, reason: 'missing', meta: {} };
    if (e.code === 'EFBIG') return { ok: false, exists: true, reason: 'unreadable', meta: {} };
    if (e instanceof UnsafePathError) throw e;
    return { ok: false, exists: true, reason: 'unreadable', meta: {} };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw.content);
  } catch {
    return { ok: false, exists: true, reason: 'malformed', meta: {} };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, exists: true, reason: 'malformed', meta: {} };
  }
  const hasValidVersion = parsed.version === 1;
  const hasMatchingId = typeof parsed.sessionId === 'string' && parsed.sessionId === sessionId;
  const hasValidVisibility = RAM_VISIBILITIES.includes(parsed.visibility);
  const hasValidAllowed = parsed.allowedAgents === undefined || Array.isArray(parsed.allowedAgents);
  if (!hasValidVersion || !hasMatchingId || !hasValidVisibility || !hasValidAllowed) {
    return { ok: false, exists: true, reason: 'incomplete', meta: parsed };
  }
  return { ok: true, exists: true, reason: null, meta: parsed };
}

/**
 * Verifies session metadata and enforces fail-closed agent access control.
 * - Users always retain inspection/recovery access even when `_meta.json` is missing or corrupt.
 * - Agents are denied with `PermissionError('RAM_META_UNVERIFIABLE')` if an existing session has missing,
 *   unreadable, malformed, or incomplete metadata, and `PermissionError('RAM_PRIVATE')` if unauthorized.
 */
export function assertRamSessionAccess(root, sessionId, { actor = 'agent', agent = null, requireOwner = false, t = tFor(root) } = {}) {
  const res = readMetaResult(root, sessionId, t);
  if (actor === 'user') return res.meta;
  if (!res.exists) return {};
  if (!res.ok) {
    throw new PermissionError(t('permissions.ramMetaUnverifiable', { session: sessionId, reason: res.reason }), 'RAM_META_UNVERIFIABLE');
  }
  if (!canAccessRamSession(res.meta, { actor, agent, requireOwner })) {
    throw new PermissionError(t(requireOwner ? 'permissions.ramOwnerOnly' : 'permissions.ramPrivate', { session: sessionId }), 'RAM_PRIVATE');
  }
  return res.meta;
}

const guardedAccess = (root, sessionId, opts) => guarded(() => assertRamSessionAccess(root, sessionId, opts));

/** Ensures only `user` or the session owner can mutate `visibility`, `ownerAgent`, or `allowedAgents` on an existing session. */
function assertPolicyChangeAllowed(prev, { visibility, ownerAgent, allowedAgents, actor, agent, sessionId, t }) {
  if (actor === 'user') return;
  const wantsPolicyChange = visibility !== undefined || ownerAgent !== undefined || allowedAgents !== undefined;
  if (!wantsPolicyChange) return;
  if (!canAccessRamSession(prev, { actor, agent, requireOwner: true })) {
    throw new PermissionError(t('permissions.ramOwnerOnly', { session: sessionId }), 'RAM_PRIVATE');
  }
}

function readMeta(root, sessionId, t) {
  try {
    return readMetaResult(root, sessionId, t).meta;
  } catch {
    return {};
  }
}

function writeMeta(root, sessionId, patch, now, t, settings = null) {
  const prev = readMeta(root, sessionId, t);
  const iso = now.toISOString();
  const s = settings ?? readSettings(root);
  const defaultVis = RAM_VISIBILITIES.includes(s['memory.ramDefaultVisibility']) ? s['memory.ramDefaultVisibility'] : 'shared';
  const nextVisibility = RAM_VISIBILITIES.includes(patch.visibility)
    ? patch.visibility
    : RAM_VISIBILITIES.includes(prev.visibility)
      ? prev.visibility
      : defaultVis;
  const nextAgent = patch.agent !== undefined ? String(patch.agent).slice(0, 80) : (prev.agent ?? '');
  const nextOwner = patch.ownerAgent !== undefined
    ? normAgentName(patch.ownerAgent)
    : (prev.ownerAgent ? normAgentName(prev.ownerAgent) : normAgentName(nextAgent));
  const nextAllowed = patch.allowedAgents !== undefined
    ? normalizeAllowedAgents(patch.allowedAgents)
    : normalizeAllowedAgents(prev.allowedAgents);
  const nextStatus = patch.status !== undefined && AGENT_STATUSES.includes(patch.status) ? patch.status : (AGENT_STATUSES.includes(prev.status) ? prev.status : 'running');
  const prevEvents = Array.isArray(prev.events) ? prev.events : [];
  const nextEvents = patch.appendEvent ? [...prevEvents, { at: iso, ...patch.appendEvent }].slice(-MAX_EVENTS) : prevEvents;
  const nextQuestions = Array.isArray(patch.questions) ? patch.questions.slice(-MAX_QUESTIONS) : (Array.isArray(prev.questions) ? prev.questions : []);
  const rawProgress = patch.progress !== undefined ? patch.progress : prev.progress;
  const progress = Number.isFinite(Number(rawProgress)) && rawProgress !== null && rawProgress !== ''
    ? Math.max(0, Math.min(100, Math.round(Number(rawProgress))))
    : null;
  const next = {
    version: 1,
    sessionId,
    createdAt: prev.createdAt ?? iso,
    updatedAt: iso,
    task: patch.task !== undefined ? String(patch.task).slice(0, 200) : (prev.task ?? ''),
    agent: nextAgent,
    ownerAgent: nextOwner,
    visibility: nextVisibility,
    allowedAgents: nextAllowed,
    project: patch.project !== undefined ? String(patch.project).slice(0, 60) : (prev.project ?? ''),
    status: nextStatus,
    currentStep: patch.currentStep !== undefined ? String(patch.currentStep).slice(0, 240) : (prev.currentStep ?? ''),
    progress,
    model: patch.model !== undefined ? String(patch.model).slice(0, 120) : (prev.model ?? ''),
    ttlHours: Number.isFinite(patch.ttlHours) && patch.ttlHours > 0 ? patch.ttlHours : (prev.ttlHours ?? null),
    events: nextEvents,
    questions: nextQuestions,
  };
  guarded(() => writeFileSafe(root, [...RAM_PARTS, sessionId, RAM_META_FILE], JSON.stringify(next, null, 2) + '\n', { overwrite: true, maxBytes: 64 * 1024, t }));
  return next;
}

function listSessionEntries(dir, prefix = '', depth = 0, out = []) {
  if (depth > 3 || out.length >= RAM_MAX_ENTRIES_PER_SESSION) return out;
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of ents) {
    if (out.length >= RAM_MAX_ENTRIES_PER_SESSION) break;
    if (ent.isSymbolicLink() || ent.name.startsWith('.') || (depth === 0 && ent.name === RAM_META_FILE)) continue;
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      listSessionEntries(full, rel, depth + 1, out);
    } else if (ent.isFile()) {
      try {
        const st = fs.lstatSync(full);
        if (!st.isSymbolicLink() && st.isFile()) {
          out.push({
            name: rel,
            size: st.size,
            tokensEstimate: estimateTokens(st.size),
            mtimeMs: Math.round(st.mtimeMs),
          });
        }
      } catch {
        /* removed concurrently */
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Ensures an isolated RAM session directory exists and updates its metadata. */
export function createRamSession(
  root,
  sessionId,
  { task = '', agent = '', ownerAgent, visibility, allowedAgents, actor = 'user', callerAgent = undefined, ttlHours = null, now = new Date(), settings = null } = {},
) {
  const t = tFor(root);
  const s = assertRamEnabled(root, settings, t);
  const id = checkSessionId(sessionId, t);
  const effectiveCaller = callerAgent !== undefined ? callerAgent : agent;
  if (visibility !== undefined && !RAM_VISIBILITIES.includes(visibility)) {
    throw new RamError(t('ram.badVisibility', { visibility: String(visibility), valid: RAM_VISIBILITIES.join(', ') }));
  }
  const existingSession = guarded(() => safeStat(root, [...RAM_PARTS, id], { t }));
  if (existingSession) {
    const prev = guardedAccess(root, id, { actor, agent: effectiveCaller, t });
    assertPolicyChangeAllowed(prev, { visibility, ownerAgent, allowedAgents, actor, agent: effectiveCaller, sessionId: id, t });
  }
  guarded(() => safeDir(root, [...RAM_PARTS, id], { create: true, t }));
  const meta = writeMeta(
    root,
    id,
    {
      task,
      agent,
      ...(ownerAgent !== undefined ? { ownerAgent } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(allowedAgents !== undefined ? { allowedAgents } : {}),
      ttlHours,
    },
    now,
    t,
    s,
  );
  return { sessionId: id, vpath: `/memory/ram/${id}`, relPath: `${RAM_REL_DIR}/${id}`, meta };
}

/** Lists active RAM sessions visible to `{ actor, agent }` with entry counts, byte/token estimates and expiration status. */
export function listRamSessions(root, { retentionHours = null, now = new Date(), actor = 'user', agent = null } = {}) {
  const t = tFor(root);
  const settings = readSettings(root);
  const defaultTtl = retentionHours ?? parseRetentionHours(settings['memory.ramRetention']);
  const stat = guarded(() => safeStat(root, RAM_PARTS, { t }));
  if (!stat || !stat.stat.isDirectory()) return [];

  const sessions = [];
  let ents;
  try {
    ents = fs.readdirSync(stat.path, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const ent of ents) {
    if (sessions.length >= RAM_MAX_SESSIONS) break;
    if (ent.isSymbolicLink() || !ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue;
    if (!SESSION_RE.test(ent.name)) continue;
    const sessionDir = path.join(stat.path, ent.name);
    let st;
    try {
      st = fs.lstatSync(sessionDir);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
    } catch {
      continue;
    }
    let metaRes;
    try {
      metaRes = readMetaResult(root, ent.name, t);
    } catch {
      continue;
    }
    if (!metaRes.ok && actor !== 'user') continue;
    const meta = metaRes.meta;
    if (metaRes.ok && !canAccessRamSession(meta, { actor, agent })) continue;
    const entries = listSessionEntries(sessionDir);
    const bytes = entries.reduce((s, e) => s + e.size, 0);
    const latestEntryMs = entries.reduce((m, e) => Math.max(m, e.mtimeMs), 0);
    const metaMs = meta.updatedAt ? Date.parse(meta.updatedAt) : NaN;
    const updatedMs = Number.isFinite(metaMs) ? metaMs : Math.max(latestEntryMs, Math.round(st.mtimeMs));
    const ttl = Number.isFinite(meta.ttlHours) && meta.ttlHours > 0 ? meta.ttlHours : defaultTtl;
    const expiresAtMs = updatedMs + ttl * 3600 * 1000;
    const questions = Array.isArray(meta.questions) ? meta.questions : [];
    const events = Array.isArray(meta.events) ? meta.events : [];
    const openQuestionsCount = questions.filter((q) => q.status === 'open').length;
    const visibility = metaRes.ok && RAM_VISIBILITIES.includes(meta.visibility) ? meta.visibility : 'unverified';
    sessions.push({
      sessionId: ent.name,
      vpath: `/memory/ram/${ent.name}`,
      relPath: `${RAM_REL_DIR}/${ent.name}`,
      metaValid: metaRes.ok,
      metaError: metaRes.ok ? null : metaRes.reason,
      task: meta.task ?? '',
      agent: meta.agent ?? '',
      ownerAgent: meta.ownerAgent || normAgentName(meta.agent),
      visibility,
      allowedAgents: normalizeAllowedAgents(meta.allowedAgents),
      project: meta.project ?? '',
      status: AGENT_STATUSES.includes(meta.status) ? meta.status : (openQuestionsCount > 0 ? 'waiting_question' : 'running'),
      currentStep: meta.currentStep ?? '',
      progress: Number.isFinite(meta.progress) ? meta.progress : null,
      model: meta.model ?? '',
      events,
      questions,
      openQuestionsCount,
      createdAt: meta.createdAt ?? new Date(Math.round(st.birthtimeMs || updatedMs)).toISOString(),
      updatedAt: new Date(updatedMs).toISOString(),
      ttlHours: ttl,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expired: now.getTime() >= expiresAtMs,
      entryCount: entries.length,
      bytes,
      estimatedTokens: estimateTokens(bytes),
      entries,
    });
  }
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Writes an entry into .tmp/ram/<sessionId>/<entryPath>.
 * Refuses secrets, enforces size cap, private-session access control, and never writes through symlinks/junctions/hard links.
 */
export function writeRamEntry(
  root,
  sessionId,
  entryPath,
  content,
  {
    overwrite = false,
    task,
    agent,
    ownerAgent,
    visibility,
    allowedAgents,
    actor = 'user',
    ttlHours,
    now = new Date(),
    maxBytes = RAM_MAX_BYTES,
    settings = null,
    hooks = {},
  } = {},
) {
  const t = tFor(root);
  const s = assertRamEnabled(root, settings, t);
  const id = checkSessionId(sessionId, t);
  const parts = checkEntryParts(entryPath, t);
  if (visibility !== undefined && !RAM_VISIBILITIES.includes(visibility)) {
    throw new RamError(t('ram.badVisibility', { visibility: String(visibility), valid: RAM_VISIBILITIES.join(', ') }));
  }
  const existingSession = guarded(() => safeStat(root, [...RAM_PARTS, id], { t }));
  if (existingSession) {
    const prev = guardedAccess(root, id, { actor, agent, t });
    assertPolicyChangeAllowed(prev, { visibility, ownerAgent, allowedAgents, actor, agent, sessionId: id, t });
  }
  const text = String(content ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) throw new RamError(t('ram.emptyContent'));
  const why = memorySecret(text, t);
  if (why) throw new RamError(t('ram.secretRejected', { why }));
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new RamError(t('ram.tooLarge', { max: maxBytes }));
  }

  guarded(() => writeFileSafe(root, [...RAM_PARTS, id, ...parts], text, { overwrite, maxBytes, hooks, t }));
  const meta = writeMeta(
    root,
    id,
    {
      ...(task !== undefined ? { task } : {}),
      ...(agent !== undefined ? { agent } : {}),
      ...(ownerAgent !== undefined ? { ownerAgent } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(allowedAgents !== undefined ? { allowedAgents } : {}),
      ...(ttlHours !== undefined ? { ttlHours } : {}),
    },
    now,
    t,
    s,
  );
  const entry = parts.join('/');
  return {
    sessionId: id,
    entry,
    vpath: `/memory/ram/${id}/${entry}`,
    relPath: `${RAM_REL_DIR}/${id}/${entry}`,
    visibility: meta.visibility,
    ownerAgent: meta.ownerAgent,
    bytes: Buffer.byteLength(text, 'utf8'),
    estimatedTokens: estimateTokens(text.length),
  };
}

/** Safely appends to an existing (or optionally new) RAM entry without following links. */
export function appendRamEntry(
  root,
  sessionId,
  entryPath,
  content,
  {
    createIfMissing = false,
    task,
    agent,
    ownerAgent,
    visibility,
    allowedAgents,
    actor = 'user',
    now = new Date(),
    maxBytes = RAM_MAX_BYTES,
    settings = null,
    hooks = {},
  } = {},
) {
  const t = tFor(root);
  const s = assertRamEnabled(root, settings, t);
  const id = checkSessionId(sessionId, t);
  const parts = checkEntryParts(entryPath, t);
  const existingSession = guarded(() => safeStat(root, [...RAM_PARTS, id], { t }));
  if (existingSession) {
    const prev = guardedAccess(root, id, { actor, agent, t });
    assertPolicyChangeAllowed(prev, { visibility, ownerAgent, allowedAgents, actor, agent, sessionId: id, t });
  }
  const text = String(content ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) throw new RamError(t('ram.emptyContent'));
  const why = memorySecret(text, t);
  if (why) throw new RamError(t('ram.secretRejected', { why }));

  const fullParts = [...RAM_PARTS, id, ...parts];
  const existing = guarded(() => safeStat(root, fullParts, { t }));
  if (!existing) {
    if (!createIfMissing) throw new RamError(t('ram.entryNotFound', { path: `${id}/${parts.join('/')}` }));
    return writeRamEntry(root, id, entryPath, text, { overwrite: false, task, agent, ownerAgent, visibility, allowedAgents, actor, now, maxBytes, settings: s, hooks });
  }

  guarded(() =>
    appendFileSafe(
      root,
      fullParts,
      (current) => {
        const addition = `${current.endsWith('\n') ? '' : '\n'}${text.endsWith('\n') ? text : `${text}\n`}`;
        if (Buffer.byteLength(current + addition, 'utf8') > maxBytes) {
          throw new RamError(t('ram.tooLarge', { max: maxBytes }));
        }
        return addition;
      },
      { hooks, t },
    ),
  );
  writeMeta(
    root,
    id,
    {
      ...(task !== undefined ? { task } : {}),
      ...(agent !== undefined ? { agent } : {}),
      ...(ownerAgent !== undefined ? { ownerAgent } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(allowedAgents !== undefined ? { allowedAgents } : {}),
    },
    now,
    t,
    s,
  );
  const entry = parts.join('/');
  return {
    sessionId: id,
    entry,
    vpath: `/memory/ram/${id}/${entry}`,
    relPath: `${RAM_REL_DIR}/${id}/${entry}`,
  };
}

/**
 * Reads a RAM entry safely, enforcing private session isolation and optionally returning only a line range or excerpt.
 */
export function readRamEntry(
  root,
  sessionId,
  entryPath,
  { startLine = null, endLine = null, maxChars = null, query = '', maxBytes = RAM_MAX_BYTES, actor = 'user', agent = null } = {},
) {
  const t = tFor(root);
  const id = checkSessionId(sessionId, t);
  guardedAccess(root, id, { actor, agent, t });
  const parts = checkEntryParts(entryPath, t);
  let r;
  try {
    r = guarded(() => readFileSafe(root, [...RAM_PARTS, id, ...parts], { maxBytes, truncate: true, t }));
  } catch (e) {
    if (e.code === 'ENOENT') throw new RamError(t('ram.entryNotFound', { path: `${id}/${parts.join('/')}` }));
    throw e;
  }
  const allLines = r.content.split('\n');
  let out = r.content;
  let excerpted = r.truncated;

  if (Number.isInteger(startLine) || Number.isInteger(endLine)) {
    const s = Math.max(1, Number.isInteger(startLine) ? startLine : 1);
    const e = Math.min(allLines.length, Number.isInteger(endLine) ? endLine : allLines.length);
    out = allLines.slice(s - 1, e).join('\n');
    excerpted = s > 1 || e < allLines.length || r.truncated;
  } else if (query) {
    const q = [...new Set(stems(query))];
    const matched = allLines.filter((l) => l.trim() && stems(l).some((s) => q.includes(s)));
    const picked = matched.length ? matched.slice(0, 8) : allLines.slice(0, 8);
    out = picked.join('\n');
    excerpted = picked.length < allLines.length || r.truncated;
  }

  if (Number.isInteger(maxChars) && maxChars > 0 && out.length > maxChars) {
    out = `${out.slice(0, maxChars)}\n…(truncated)`;
    excerpted = true;
  }

  return {
    sessionId: id,
    entry: parts.join('/'),
    vpath: `/memory/ram/${id}/${parts.join('/')}`,
    relPath: `${RAM_REL_DIR}/${id}/${parts.join('/')}`,
    size: r.size,
    lines: allLines.length,
    excerpted,
    truncated: r.truncated,
    content: out,
    estimatedTokens: estimateTokens(out.length),
    fullEstimatedTokens: estimateTokens(r.size),
    mtimeMs: r.mtimeMs,
  };
}

/**
 * Cleans up expired RAM sessions, a targeted sessionId, or all sessions (when `all: true` and `confirm: true`).
 * Enforces ownership/access control so an agent cannot delete another agent's sessions, and verifies strict containment via assertContained().
 */
export function cleanupRam(
  root,
  { retentionHours = null, now = new Date(), sessionId = null, all = false, confirm = false, actor = 'user', agent = null } = {},
) {
  const t = tFor(root);
  if (all) {
    if (actor !== 'user') throw new PermissionError(t('permissions.ramCleanupAllUserOnly'), 'RAM_PRIVATE');
    if (confirm !== true) throw new RamError(t('ram.cleanupAllConfirmNeeded'));
  }

  const stat = guarded(() => safeStat(root, RAM_PARTS, { t }));
  if (!stat || !stat.stat.isDirectory()) return { removed: [], kept: [], freedBytes: 0 };

  const targetId = sessionId ? checkSessionId(sessionId, t) : null;
  if (targetId && actor !== 'user') {
    const targetStat = guarded(() => safeStat(root, [...RAM_PARTS, targetId], { t }));
    if (targetStat) {
      guardedAccess(root, targetId, { actor, agent, requireOwner: true, t });
    }
  }

  const sessions = listRamSessions(root, { retentionHours, now, actor: 'user' });
  const removed = [];
  const kept = [];
  let freedBytes = 0;

  for (const s of sessions) {
    const allowedToDelete = actor === 'user' || (s.metaValid !== false && canAccessRamSession(s, { actor, agent, requireOwner: true }));
    const shouldRemove = allowedToDelete && (all ? true : targetId ? s.sessionId === targetId : s.expired);
    if (!shouldRemove) {
      if (actor === 'user' || (s.metaValid !== false && canAccessRamSession(s, { actor, agent }))) kept.push(s.sessionId);
      continue;
    }
    const targetRel = `${RAM_REL_DIR}/${s.sessionId}`;
    const abs = guarded(() => assertContained(root, RAM_REL_DIR, targetRel, { t }));
    fs.rmSync(abs, { recursive: true, force: true });
    removed.push(s.sessionId);
    freedBytes += s.bytes;
  }
  return { removed, kept, freedBytes };
}

/** Summary statistics of RAM usage for diagnostics and the Lab UI. */
export function ramStats(root, { retentionHours = null, now = new Date() } = {}) {
  const settings = readSettings(root);
  const ttl = retentionHours ?? parseRetentionHours(settings['memory.ramRetention']);
  const sessions = listRamSessions(root, { retentionHours: ttl, now });
  const bytes = sessions.reduce((sum, s) => sum + s.bytes, 0);
  const entries = sessions.reduce((sum, s) => sum + s.entryCount, 0);
  const expired = sessions.filter((s) => s.expired).length;
  const privateCount = sessions.filter((s) => s.visibility === 'private').length;
  return {
    enabled: settings['memory.ramEnabled'] !== false,
    retention: settings['memory.ramRetention'] ?? '24h',
    retentionHours: ttl,
    defaultVisibility: settings['memory.ramDefaultVisibility'] ?? 'shared',
    gitTracked: false,
    sessionsCount: sessions.length,
    privateSessionsCount: privateCount,
    expiredCount: expired,
    entriesCount: entries,
    bytes,
    estimatedTokens: estimateTokens(bytes),
    sessions,
  };
}

/** Records numeric-only retrieval telemetry in .tmp/ram/_telemetry.json (Git-ignored, never stores queries or secrets). */
export function recordRetrievalMetric(root, entry) {
  const t = tFor(root);
  try {
    const prev = readRetrievalMetrics(root).history;
    const item = {
      at: new Date().toISOString(),
      savingLevel: String(entry.savingLevel ?? 'off'),
      filesDiscovered: Number(entry.filesDiscovered) || 0,
      filesRead: Number(entry.filesRead) || 0,
      estimatedContextTokens: Number(entry.estimatedContextTokens) || 0,
      estimatedBaselineTokens: Number(entry.estimatedBaselineTokens) || 0,
      estimatedTokensAvoided: Number(entry.estimatedTokensAvoided) || 0,
      latencyMs: Math.round((Number(entry.latencyMs) || 0) * 100) / 100,
      ssdMatched: Number(entry.ssdMatched) || 0,
      ramMatched: Number(entry.ramMatched) || 0,
    };
    const next = [...prev, item].slice(-TELEMETRY_LIMIT);
    writeFileSafe(root, [...RAM_PARTS, RAM_TELEMETRY_FILE], JSON.stringify({ version: 1, history: next }, null, 2) + '\n', {
      overwrite: true,
      maxBytes: 64 * 1024,
      t,
    });
  } catch {
    /* telemetry is best-effort and never blocks retrieval */
  }
}

/** Reads local numeric retrieval telemetry history and aggregates averages. */
export function readRetrievalMetrics(root) {
  const t = tFor(root);
  let history = [];
  try {
    const r = readFileSafe(root, [...RAM_PARTS, RAM_TELEMETRY_FILE], { maxBytes: 64 * 1024, t });
    const parsed = JSON.parse(r.content);
    if (Array.isArray(parsed?.history)) history = parsed.history.slice(-TELEMETRY_LIMIT);
  } catch {
    history = [];
  }
  const n = history.length;
  const avg = (fn) => (n ? Math.round((history.reduce((s, x) => s + fn(x), 0) / n) * 100) / 100 : 0);
  const totalDiscovered = history.reduce((s, x) => s + (x.filesDiscovered || 0), 0);
  const totalRead = history.reduce((s, x) => s + (x.filesRead || 0), 0);
  return {
    runs: n,
    avgLatencyMs: avg((x) => x.latencyMs || 0),
    avgFilesDiscovered: avg((x) => x.filesDiscovered || 0),
    avgFilesRead: avg((x) => x.filesRead || 0),
    readRatio: totalDiscovered ? Math.round((totalRead / totalDiscovered) * 1000) / 10 : 0,
    totalEstimatedTokensAvoided: history.reduce((s, x) => s + (x.estimatedTokensAvoided || 0), 0),
    memoryHitsTotal: history.reduce((s, x) => s + (x.ssdMatched || 0) + (x.ramMatched || 0), 0),
    history: history.slice(-15),
  };
}

function rejectSecretsInFields(fields, t) {
  const joined = fields.filter(Boolean).join('\n');
  if (!joined) return;
  const why = memorySecret(joined, t);
  if (why) throw new RamError(t('ram.secretRejected', { why }));
}

/**
 * Updates live agent activity status and current step inside an isolated RAM session (_meta.json).
 * Enforces session access control before modifying an existing session.
 */
export function updateRamStatus(
  root,
  sessionId,
  {
    agent,
    ownerAgent,
    visibility,
    allowedAgents,
    project,
    task,
    status = 'running',
    currentStep,
    progress,
    model,
    actor = 'user',
    callerAgent = undefined,
    now = new Date(),
    settings = null,
  } = {},
) {
  const t = tFor(root);
  const s = assertRamEnabled(root, settings, t);
  const id = checkSessionId(sessionId, t);
  const effectiveCaller = callerAgent !== undefined ? callerAgent : agent;
  if (status !== undefined && !AGENT_STATUSES.includes(status)) {
    throw new RamError(t('ram.badStatus', { status: String(status), valid: AGENT_STATUSES.join(', ') }));
  }
  if (visibility !== undefined && !RAM_VISIBILITIES.includes(visibility)) {
    throw new RamError(t('ram.badVisibility', { visibility: String(visibility), valid: RAM_VISIBILITIES.join(', ') }));
  }
  const existingSession = guarded(() => safeStat(root, [...RAM_PARTS, id], { t }));
  if (existingSession) {
    const prev = guardedAccess(root, id, { actor, agent: effectiveCaller, t });
    assertPolicyChangeAllowed(prev, { visibility, ownerAgent, allowedAgents, actor, agent: effectiveCaller, sessionId: id, t });
  }
  rejectSecretsInFields([task, currentStep, agent, project, model], t);
  guarded(() => safeDir(root, [...RAM_PARTS, id], { create: true, t }));
  const stepText = currentStep !== undefined ? String(currentStep).replace(/\s+/g, ' ').trim().slice(0, 240) : undefined;
  const meta = writeMeta(
    root,
    id,
    {
      ...(agent !== undefined ? { agent } : {}),
      ...(ownerAgent !== undefined ? { ownerAgent } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(allowedAgents !== undefined ? { allowedAgents } : {}),
      ...(project !== undefined ? { project } : {}),
      ...(task !== undefined ? { task } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(stepText !== undefined ? { currentStep: stepText } : {}),
      ...(progress !== undefined ? { progress } : {}),
      ...(model !== undefined ? { model } : {}),
      appendEvent: {
        kind: stepText ? 'step' : 'status',
        status: status ?? 'running',
        agent: agent ?? readMeta(root, id, t).agent ?? '',
        text: stepText || `status -> ${status ?? 'running'}`,
      },
    },
    now,
    t,
    s,
  );
  return { sessionId: id, vpath: `/memory/ram/${id}`, meta };
}

/**
 * Records an open question from an agent inside its RAM session and marks the session `waiting_question`.
 * Enforces session access control before reading or writing, and mirrors to `.tmp/ram/<sessionId>/qa.md`.
 */
export function askRamQuestion(
  root,
  sessionId,
  {
    agent,
    ownerAgent,
    visibility,
    allowedAgents,
    project,
    task,
    text,
    options = [],
    actor = 'user',
    callerAgent = undefined,
    now = new Date(),
    settings = null,
  } = {},
) {
  const t = tFor(root);
  const s = assertRamEnabled(root, settings, t);
  const id = checkSessionId(sessionId, t);
  const effectiveCaller = callerAgent !== undefined ? callerAgent : agent;
  if (visibility !== undefined && !RAM_VISIBILITIES.includes(visibility)) {
    throw new RamError(t('ram.badVisibility', { visibility: String(visibility), valid: RAM_VISIBILITIES.join(', ') }));
  }
  const existingSession = guarded(() => safeStat(root, [...RAM_PARTS, id], { t }));
  if (existingSession) {
    const prevCheck = guardedAccess(root, id, { actor, agent: effectiveCaller, t });
    assertPolicyChangeAllowed(prevCheck, { visibility, ownerAgent, allowedAgents, actor, agent: effectiveCaller, sessionId: id, t });
  }
  const qText = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!qText) throw new RamError(t('ram.emptyQuestion'));
  if (qText.length > 1000) throw new RamError(t('ram.questionTooLong'));
  const cleanOpts = (Array.isArray(options) ? options : String(options ?? '').split(','))
    .map((o) => String(o).trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((o) => o.slice(0, 80));
  rejectSecretsInFields([qText, task, agent, project, ...cleanOpts], t);

  guarded(() => safeDir(root, [...RAM_PARTS, id], { create: true, t }));
  const prev = readMeta(root, id, t);
  const prevQuestions = Array.isArray(prev.questions) ? prev.questions : [];
  const qId = `q-${now.getTime().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  const who = String(agent ?? prev.agent ?? '').slice(0, 80);
  const question = {
    id: qId,
    at: now.toISOString(),
    agent: who,
    text: qText,
    options: cleanOpts,
    status: 'open',
    answer: null,
    answeredAt: null,
  };
  const meta = writeMeta(
    root,
    id,
    {
      ...(agent !== undefined ? { agent } : {}),
      ...(ownerAgent !== undefined ? { ownerAgent } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(allowedAgents !== undefined ? { allowedAgents } : {}),
      ...(project !== undefined ? { project } : {}),
      ...(task !== undefined ? { task } : {}),
      status: 'waiting_question',
      currentStep: `Waiting for answer: ${qText.slice(0, 180)}`,
      questions: [...prevQuestions, question],
      appendEvent: { kind: 'question', agent: who, text: qText.slice(0, 200), questionId: qId },
    },
    now,
    t,
    s,
  );

  // Mirror into qa.md so agents can inspect Q&A with standard VFS `cat`
  const qaBlock = `## Question ${qId} (${now.toISOString()})${who ? ` · ${who}` : ''}\n${qText}${cleanOpts.length ? `\nOptions: ${cleanOpts.join(' | ')}` : ''}\n`;
  appendRamEntry(root, id, 'qa.md', qaBlock, { createIfMissing: true, actor, agent: effectiveCaller, now, settings: s });
  return { sessionId: id, question, vpath: `/memory/ram/${id}/qa.md`, meta };
}

/**
 * Records an answer to an open agent question in RAM, appends it to `qa.md`,
 * and transitions the session back to `running` when no open questions remain.
 * Enforces session access control so unauthorized agents cannot answer another agent's private session.
 */
export function answerRamQuestion(
  root,
  sessionId,
  questionId,
  answerText,
  { actor = 'user', agent = null, now = new Date(), settings = null } = {},
) {
  const t = tFor(root);
  const s = assertRamEnabled(root, settings, t);
  const id = checkSessionId(sessionId, t);
  const prev = guardedAccess(root, id, { actor, agent, t });
  const qid = String(questionId ?? '').trim();
  const ans = String(answerText ?? '').replace(/\r\n/g, '\n').trim();
  if (!ans) throw new RamError(t('ram.emptyAnswer'));
  if (ans.length > 2000) throw new RamError(t('ram.answerTooLong'));
  rejectSecretsInFields([ans], t);

  const questions = Array.isArray(prev.questions) ? [...prev.questions] : [];
  const idx = questions.findIndex((q) => q.id === qid);
  if (idx === -1) throw new RamError(t('ram.questionNotFound', { id: qid || '(empty)' }));

  const updatedQ = { ...questions[idx], status: 'answered', answer: ans, answeredAt: now.toISOString() };
  questions[idx] = updatedQ;
  const remainingOpen = questions.filter((q) => q.status === 'open').length;
  const nextStatus = prev.status === 'waiting_question' && remainingOpen === 0 ? 'running' : prev.status;

  const meta = writeMeta(
    root,
    id,
    {
      status: nextStatus,
      currentStep: remainingOpen === 0 ? `Answered (${qid})` : prev.currentStep,
      questions,
      appendEvent: { kind: 'answer', agent: actor === 'user' ? 'user' : normAgentName(agent) || 'agent', text: ans.slice(0, 200), questionId: qid },
    },
    now,
    t,
    s,
  );

  appendRamEntry(root, id, 'qa.md', `**Answer (${qid}, ${now.toISOString()}):** ${ans}\n`, { createIfMissing: true, actor, agent, now, settings: s });
  return { sessionId: id, question: updatedQ, remainingOpen, vpath: `/memory/ram/${id}/qa.md`, meta };
}

/** Lists questions across active RAM sessions visible to `{ actor, agent }` (filtering out unauthorized private sessions). */
export function listRamQuestions(root, { sessionId = null, includeAnswered = false, actor = 'user', agent = null, now = new Date() } = {}) {
  const t = tFor(root);
  if (sessionId && actor !== 'user') {
    const id = checkSessionId(sessionId, t);
    const stat = guarded(() => safeStat(root, [...RAM_PARTS, id], { t }));
    if (stat) guardedAccess(root, id, { actor, agent, t });
  }
  const sessions = listRamSessions(root, { now, actor, agent });
  const out = [];
  for (const s of sessions) {
    if (sessionId && s.sessionId !== sessionId) continue;
    for (const q of s.questions ?? []) {
      if (!includeAnswered && q.status !== 'open') continue;
      out.push({
        sessionId: s.sessionId,
        project: s.project,
        task: s.task,
        visibility: s.visibility,
        expired: s.expired,
        ...q,
      });
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
