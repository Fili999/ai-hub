// Live Agent Monitor & Questions aggregator for AI-Hub Lab.
// Combines active RAM working sessions (status, steps, open questions/answers, visibility) with passive metadata-only
// local session activity across supported AI tools (Claude Code, Codex, OpenCode, Antigravity) when enabled in Settings.
// Never stores conversation text, prompts, or secrets, and transparently reports exact per-tool detection coverage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureIndex } from './scan.mjs';
import { readSettings } from './settings.mjs';
import { loadProviders } from './providers.mjs';
import { listRamQuestions, listRamSessions } from './ram.mjs';
import { resolveModelMatrix } from './model-config.mjs';
import { usesInLine } from './usage.mjs';
import { claudeDir, listFiles } from './util.mjs';

const MAX_TRANSCRIPT_FILES = 10;
const TAIL_BYTES = 128 * 1024;
const MAX_LINE_CHARS = 64 * 1024;
const STRUCTURED_REF_KEYS = new Set([
  'subagent_type',
  'subagent',
  'subagent_name',
  'agent',
  'agent_name',
  'agentName',
  'agent_type',
  'agentType',
  'target_agent',
  'mode',
  'skill',
  'skill_name',
  'skillName',
  'role',
  'TypeName',
  'type_name',
  'tool_name',
  'name',
]);
const SKIP_TEXT_KEYS = new Set([
  'prompt',
  'Prompt',
  'content',
  'text',
  'message_text',
  'user_prompt',
  'instructions',
  'output',
  'result',
  'stdout',
  'stderr',
  'reasoning',
  'thinking',
  'summary',
]);
const SKILL_PATH_RE = /(?:^|[\\/])skills[\\/](?:own|external)[\\/](?:[^\\/]+[\\/])?([A-Za-z0-9._-]+)[\\/]SKILL\.md$/i;
const AGENT_PATH_RE = /(?:^|[\\/])agents[\\/](?:own|external)[\\/](?:[^\\/]+[\\/])?([A-Za-z0-9._-]+)\.(?:md|toml)$/i;

function homeFromEnv(env = process.env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function readTailSafe(full, size, maxBytes = TAIL_BYTES) {
  const start = Math.max(0, size - maxBytes);
  const len = size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(full, 'r');
  try {
    fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  return buf.toString('utf8');
}

function recentFiles(dir, extList, maxFiles = MAX_TRANSCRIPT_FILES) {
  if (!dir || !fs.existsSync(dir)) return [];
  let rels;
  try {
    rels = listFiles(dir, { maxDepth: 5, maxFiles: 5000 }).filter((f) => extList.some((ext) => f.endsWith(ext)));
  } catch {
    return [];
  }
  const dated = [];
  for (const rel of rels) {
    const full = path.join(dir, rel);
    try {
      const st = fs.lstatSync(full);
      if (!st.isSymbolicLink() && st.isFile()) dated.push({ full, rel, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      /* ignore transient file */
    }
  }
  dated.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return dated.slice(0, maxFiles);
}

/** Builds name -> [{id, kind, name}] lookup from known hub IDs ('agent:x', 'skill:y'). */
function buildKnownNameMap(knownIds) {
  const map = new Map();
  for (const id of knownIds) {
    const idx = id.indexOf(':');
    if (idx <= 0) continue;
    const kind = id.slice(0, idx);
    const name = id.slice(idx + 1);
    const key = name.toLowerCase();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ id, kind, name });
  }
  return map;
}

/**
 * Extracts known hub agent/skill references ONLY from structured metadata keys in a parsed JSON record.
 * Supports stringified JSON `arguments`/`args` (used by Codex/OpenAI tool-call logs) and structured `SKILL.md` paths.
 * Deliberately ignores free-form prompt/message/content/output fields so conversation text is never parsed or leaked.
 */
function extractStructuredRefs(obj, knownByName, out, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6 || out.length >= 24) return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < Math.min(obj.length, 30); i++) extractStructuredRefs(obj[i], knownByName, out, depth + 1);
    return;
  }
  const keys = Object.keys(obj);
  for (let i = 0; i < Math.min(keys.length, 40); i++) {
    const k = keys[i];
    if (SKIP_TEXT_KEYS.has(k)) continue;
    const v = obj[k];
    if (typeof v === 'string') {
      if (STRUCTURED_REF_KEYS.has(k)) {
        const clean = v.replace(/^(agent|skill):/i, '').split(/[/:]/).at(-1)?.trim().toLowerCase() ?? '';
        const hits = knownByName.get(clean);
        if (hits) {
          for (const h of hits) {
            if (/skill/i.test(k) && h.kind !== 'skill') continue;
            if (/(agent|role|subagent|mode)/i.test(k) && h.kind !== 'agent') continue;
            out.push(h);
          }
        }
      } else if ((k === 'arguments' || k === 'args') && v.length <= 16384) {
        const trimmed = v.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try {
            extractStructuredRefs(JSON.parse(trimmed), knownByName, out, depth + 1);
          } catch {
            /* ignore malformed/truncated arguments string */
          }
        }
      } else if ((k === 'Path' || k === 'path' || k === 'file_path' || k === 'filePath') && v.length <= 1024) {
        const sm = SKILL_PATH_RE.exec(v);
        if (sm) {
          for (const h of knownByName.get(sm[1].toLowerCase()) ?? []) if (h.kind === 'skill') out.push(h);
        } else {
          const am = AGENT_PATH_RE.exec(v);
          if (am) {
            for (const h of knownByName.get(am[1].toLowerCase()) ?? []) if (h.kind === 'agent') out.push(h);
          }
        }
      }
    } else if (v && typeof v === 'object') {
      extractStructuredRefs(v, knownByName, out, depth + 1);
    }
  }
}

function normalizeTs(cand) {
  if (typeof cand === 'string' && !Number.isNaN(Date.parse(cand))) return new Date(cand).toISOString();
  if (typeof cand === 'number' && Number.isFinite(cand)) {
    if (cand >= 1e11) return new Date(cand).toISOString();
    if (cand >= 1e9) return new Date(cand * 1000).toISOString();
  }
  return null;
}

function recordTimestamp(parsed, fallbackMs) {
  const candidates = [
    parsed?.timestamp,
    parsed?.at,
    parsed?.createdAt,
    parsed?.updatedAt,
    parsed?.time?.created,
    parsed?.time?.start,
    parsed?.time?.completed,
    parsed?.state?.time?.start,
    parsed?.state?.time?.end,
    parsed?.payload?.timestamp,
    parsed?.time,
  ];
  for (const c of candidates) {
    const iso = normalizeTs(c);
    if (iso) return iso;
  }
  return new Date(fallbackMs).toISOString();
}

/**
 * Passively reads recent hub agent/skill invocations from local Claude Code JSONL transcripts
 * (metadata only: name, kind, timestamp — never conversation text or secrets).
 */
export function readRecentTranscriptActivity(knownIds, { dir = path.join(claudeDir(), 'projects'), limit = 20 } = {}) {
  const files = recentFiles(dir, ['.jsonl'], MAX_TRANSCRIPT_FILES);
  const seen = new Set();
  const events = [];
  for (const f of files) {
    let text = '';
    try {
      text = readTailSafe(f.full, f.size);
    } catch {
      continue;
    }
    const fallbackDay = new Date(f.mtimeMs).toISOString().slice(0, 10);
    for (const line of text.split('\n')) {
      for (const u of usesInLine(line, fallbackDay)) {
        const id = `${u.kind}:${u.name}`;
        if (!knownIds.has(id) || seen.has(u.uid)) continue;
        seen.add(u.uid);
        let ts = `${u.day ?? fallbackDay}T00:00:00.000Z`;
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed?.timestamp === 'string' && !Number.isNaN(Date.parse(parsed.timestamp))) ts = parsed.timestamp;
        } catch {
          /* fallback day */
        }
        events.push({ id, kind: u.kind, name: u.name, timestamp: ts, source: 'claude-transcript', provider: 'claude' });
      }
    }
  }
  return events.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, limit);
}

/**
 * Passively reads structured agent/skill metadata events from generic local JSONL/JSON session logs
 * (used for Codex CLI sessions, OpenCode storage, and Antigravity local logs). Never stores prose or prompts.
 */
export function readStructuredToolActivity(knownIds, { dir, source, provider, extensions = ['.jsonl', '.json'], limit = 20 } = {}) {
  const files = recentFiles(dir, extensions, MAX_TRANSCRIPT_FILES);
  if (!files.length) return [];
  const knownByName = buildKnownNameMap(knownIds);
  const seen = new Set();
  const events = [];

  for (const f of files) {
    let text = '';
    try {
      text = readTailSafe(f.full, f.size);
    } catch {
      continue;
    }
    const chunks = f.full.endsWith('.json') ? [text] : text.split('\n');
    for (let idx = 0; idx < chunks.length; idx++) {
      const line = chunks[idx].trim();
      if (!line || line[0] !== '{' || line.length > MAX_LINE_CHARS) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      const refs = [];
      extractStructuredRefs(parsed, knownByName, refs);
      if (!refs.length) continue;
      const ts = recordTimestamp(parsed, f.mtimeMs);
      for (const ref of refs) {
        const uid = `${source}:${f.rel}:${idx}:${ref.id}`;
        if (seen.has(uid)) continue;
        seen.add(uid);
        events.push({ id: ref.id, kind: ref.kind, name: ref.name, timestamp: ts, source, provider });
      }
    }
  }
  return events.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, limit);
}

/** Resolves per-provider default local session directories using `env` (for test isolation & cross-platform paths). */
export function passiveProviderDirs(env = process.env) {
  const home = homeFromEnv(env);
  const claudeBase = env === process.env ? claudeDir() : path.resolve(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'));
  const codexBase = path.resolve(env.CODEX_HOME || path.join(home, '.codex'));
  const xdgData = env.XDG_DATA_HOME ? path.resolve(env.XDG_DATA_HOME) : path.join(home, '.local', 'share');
  const opencodeStorage = path.join(xdgData, 'opencode', 'storage');
  const opencodeConfigSessions = path.join(home, '.config', 'opencode', 'sessions');
  const antigravityBrain = path.join(home, '.gemini', 'antigravity', 'brain');
  return {
    claude: { dir: path.join(claudeBase, 'projects'), source: 'claude-transcript', extensions: ['.jsonl'] },
    codex: { dir: path.join(codexBase, 'sessions'), source: 'codex-session', extensions: ['.jsonl'] },
    opencode: {
      dir: fs.existsSync(opencodeStorage) ? opencodeStorage : opencodeConfigSessions,
      source: 'opencode-session',
      extensions: ['.json', '.jsonl'],
    },
    antigravity: { dir: antigravityBrain, source: 'antigravity-transcript', extensions: ['.jsonl'] },
  };
}

/**
 * Aggregates passive metadata-only activity across all supported AI tools and builds an honest coverage matrix.
 */
export function readMultiToolPassiveActivity(
  root,
  knownIds,
  { settings = readSettings(root), env = process.env, transcriptDir = undefined, dirs = {}, limit = 25, includePassive = true } = {},
) {
  const providersMeta = loadProviders(root);
  const defaults = passiveProviderDirs(env);
  const passiveSettingEnabled = Boolean(settings['usage.fromTranscripts']);
  const shouldScan = includePassive && (passiveSettingEnabled || Boolean(transcriptDir) || Object.keys(dirs).length > 0);
  const events = [];
  const coverageProviders = [];

  for (const [pid, meta] of Object.entries(providersMeta)) {
    const enabled = Boolean(settings[`providers.${pid}`]);
    const spec = defaults[pid];
    const targetDir = pid === 'claude' && transcriptDir ? transcriptDir : (dirs[pid] ?? spec?.dir ?? null);
    const dirExists = Boolean(targetDir && fs.existsSync(targetDir));
    let found = [];

    if (shouldScan && targetDir && dirExists && (enabled || dirs[pid] || (pid === 'claude' && transcriptDir))) {
      found =
        pid === 'claude'
          ? readRecentTranscriptActivity(knownIds, { dir: targetDir, limit })
          : readStructuredToolActivity(knownIds, {
              dir: targetDir,
              source: spec?.source ?? `${pid}-session`,
              provider: pid,
              extensions: spec?.extensions ?? ['.jsonl', '.json'],
              limit,
            });
      events.push(...found);
    }

    coverageProviders.push({
      id: pid,
      name: meta.name,
      enabled,
      activePush: true,
      passiveSupported: Boolean(spec),
      passiveSource: spec?.source ?? null,
      passiveActive: Boolean(shouldScan && dirExists && (enabled || dirs[pid] || (pid === 'claude' && transcriptDir))),
      dirExists,
      eventsFound: found.length,
    });
  }

  events.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return {
    events: events.slice(0, limit),
    coverage: {
      activePush: true,
      passiveEnabled: passiveSettingEnabled,
      universal: false,
      providers: coverageProviders,
    },
  };
}

/**
 * Full snapshot for the Lab Agent Monitor:
 * - open questions waiting for user input across all RAM sessions
 * - active RAM sessions with live status, progress, steps, visibility, and event timeline
 * - catalog agents roster with active model resolution (under active project profile) and live state
 * - passive recent local session activity across supported AI tools + honest detection coverage matrix
 */
export function inspectAgentMonitor(
  root,
  { now = new Date(), transcriptDir = undefined, dirs = {}, env = process.env, includeTranscripts = true } = {},
) {
  const index = ensureIndex(root);
  const settings = readSettings(root);
  const matrix = resolveModelMatrix(root, index.agents, settings);
  const sessions = listRamSessions(root, { now, actor: 'user' });
  const openQuestions = listRamQuestions(root, { includeAnswered: false, now });
  const allQuestions = listRamQuestions(root, { includeAnswered: true, now });

  const knownIds = new Set([...index.agents.map((a) => a.id), ...index.skills.map((s) => s.id)]);
  const passive = readMultiToolPassiveActivity(root, knownIds, {
    settings,
    env,
    transcriptDir,
    dirs,
    limit: 25,
    includePassive: includeTranscripts,
  });
  const recentActivity = passive.events;

  const roster = matrix.rows.map((row) => {
    const agentSessions = sessions.filter((s) => s.agent === row.name && !s.expired);
    const agentOpenQ = openQuestions.filter((q) => q.agent === row.name);
    const lastTranscript = recentActivity.find((ev) => ev.kind === 'agent' && ev.name === row.name) ?? null;
    const primary = agentSessions[0] ?? null;
    const status =
      agentOpenQ.length > 0
        ? 'waiting_question'
        : primary
          ? primary.status
          : 'idle';
    return {
      name: row.name,
      id: row.id,
      origin: row.origin,
      status,
      activeSessions: agentSessions.length,
      openQuestions: agentOpenQ.length,
      currentStep: primary?.currentStep ?? '',
      currentProject: primary?.project ?? '',
      currentSessionId: primary?.sessionId ?? null,
      lastSeenAt: primary?.updatedAt ?? lastTranscript?.timestamp ?? null,
      resolvedModels: Object.fromEntries(
        Object.entries(row.resolved).map(([pid, r]) => [pid, { model: r.model, effort: r.effort, source: r.modelSource }]),
      ),
    };
  });

  const active = sessions.filter((s) => !s.expired);
  return {
    summary: {
      activeProfile: matrix.activeProfile,
      modelMode: matrix.mode,
      activeSessions: active.length,
      privateSessions: active.filter((s) => s.visibility === 'private').length,
      runningCount: active.filter((s) => s.status === 'running').length,
      waitingCount: active.filter((s) => s.status === 'waiting_question').length,
      blockedCount: active.filter((s) => s.status === 'blocked').length,
      doneCount: active.filter((s) => s.status === 'done').length,
      openQuestionsCount: openQuestions.length,
      totalQuestionsCount: allQuestions.length,
    },
    coverage: passive.coverage,
    openQuestions,
    recentQuestions: allQuestions.slice(0, 20),
    sessions,
    agents: roster,
    recentActivity,
  };
}
