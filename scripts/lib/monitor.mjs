// Live Agent Monitor & Questions aggregator for AI-Hub Lab.
// Combines active RAM working sessions (status, steps, open questions/answers) with passive metadata-only
// local session activity (from Claude Code transcripts when enabled in Settings). Never stores conversation text.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureIndex } from './scan.mjs';
import { readSettings } from './settings.mjs';
import { listRamQuestions, listRamSessions } from './ram.mjs';
import { resolveModelMatrix } from './model-config.mjs';
import { usesInLine } from './usage.mjs';
import { claudeDir, listFiles } from './util.mjs';

const MAX_TRANSCRIPT_FILES = 10;
const TAIL_BYTES = 128 * 1024;

/**
 * Passively reads recent hub agent/skill invocations from local Claude Code JSONL transcripts
 * (metadata only: name, kind, timestamp — never conversation text or secrets).
 */
export function readRecentTranscriptActivity(knownIds, { dir = path.join(claudeDir(), 'projects'), limit = 20 } = {}) {
  if (!dir || !fs.existsSync(dir)) return [];
  let rels;
  try {
    rels = listFiles(dir, { maxDepth: 5, maxFiles: 5000 }).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return [];
  }
  const dated = [];
  for (const rel of rels) {
    const full = path.join(dir, rel);
    try {
      const st = fs.lstatSync(full);
      if (!st.isSymbolicLink() && st.isFile()) dated.push({ full, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      /* ignore transient file */
    }
  }
  dated.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const seen = new Set();
  const events = [];
  for (const f of dated.slice(0, MAX_TRANSCRIPT_FILES)) {
    let text = '';
    try {
      const start = Math.max(0, f.size - TAIL_BYTES);
      const len = f.size - start;
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(f.full, 'r');
      try {
        fs.readSync(fd, buf, 0, len, start);
      } finally {
        fs.closeSync(fd);
      }
      text = buf.toString('utf8');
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
        events.push({
          id,
          kind: u.kind,
          name: u.name,
          timestamp: ts,
          source: 'claude-transcript',
        });
      }
    }
  }
  return events.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, limit);
}

/**
 * Full snapshot for the Lab Agent Monitor:
 * - open questions waiting for user input across all RAM sessions
 * - active RAM sessions with live status, progress, steps and event timeline
 * - catalog agents roster with active model resolution (under active project profile) and live state
 * - passive recent transcript invocations (if usage.fromTranscripts is enabled)
 */
export function inspectAgentMonitor(root, { now = new Date(), transcriptDir = undefined, env = process.env, includeTranscripts = true } = {}) {
  const index = ensureIndex(root);
  const settings = readSettings(root);
  const matrix = resolveModelMatrix(root, index.agents, settings);
  const sessions = listRamSessions(root, { now });
  const openQuestions = listRamQuestions(root, { includeAnswered: false, now });
  const allQuestions = listRamQuestions(root, { includeAnswered: true, now });

  const knownIds = new Set([...index.agents.map((a) => a.id), ...index.skills.map((s) => s.id)]);
  const defaultTranscriptDir = env === process.env
    ? path.join(claudeDir(), 'projects')
    : path.join(path.resolve(env.CLAUDE_CONFIG_DIR || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.claude')), 'projects');
  const recentActivity =
    includeTranscripts && (settings['usage.fromTranscripts'] || transcriptDir)
      ? readRecentTranscriptActivity(knownIds, { dir: transcriptDir ?? defaultTranscriptDir, limit: 20 })
      : [];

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
      runningCount: active.filter((s) => s.status === 'running').length,
      waitingCount: active.filter((s) => s.status === 'waiting_question').length,
      blockedCount: active.filter((s) => s.status === 'blocked').length,
      doneCount: active.filter((s) => s.status === 'done').length,
      openQuestionsCount: openQuestions.length,
      totalQuestionsCount: allQuestions.length,
    },
    openQuestions,
    recentQuestions: allQuestions.slice(0, 20),
    sessions,
    agents: roster,
    recentActivity,
  };
}
