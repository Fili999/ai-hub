#!/usr/bin/env node
// Hub memory: search, save and update SSD notes in memory/, plus inspect ROM/RAM/SSD layers and manage RAM sessions.
//   node scripts/memory.mjs search "parole" [--type decision|lesson|metric] [--tag x] [--project x] [--limit 5] [--json]
//   node scripts/memory.mjs add --type lesson --title "…" --body "…" [--tags a,b] [--project x]
//   node scripts/memory.mjs append memory/lessons/<file>.md --body "…"
//   node scripts/memory.mjs list [--type …] [--json]
//   node scripts/memory.mjs layers [--json]
//   node scripts/memory.mjs rom verify|baseline|lock|unlock [--confirm] [--json]
//   node scripts/memory.mjs ram list|write|read|append|cleanup|status|ask|answer|questions [--visibility shared|private] [--allow-agents a,b] [--as-agent x] [options] [--json]
// Rejects text with secrets; never overwrites SSD notes. With memory turned off in Settings, SSD commands exit with 3.
import { HUB_ROOT, parseArgs } from './lib/util.mjs';
import { readSettings } from './lib/settings.mjs';
import { MemoryError, TYPES, addNote, appendNote, readNotes, searchMemory } from './lib/memory.mjs';
import {
  RamError,
  answerRamQuestion,
  appendRamEntry,
  askRamQuestion,
  cleanupRam,
  listRamQuestions,
  listRamSessions,
  readRamEntry,
  updateRamStatus,
  writeRamEntry,
} from './lib/ram.mjs';
import {
  formatRomPartialError,
  inspectMemoryArchitecture,
  lockRomFiles,
  recordRomBaseline,
  unlockRomFiles,
  verifyRomIntegrity,
} from './lib/memory-manager.mjs';
import { PermissionError } from './lib/permissions.mjs';
import { tFor } from './lib/i18n.mjs';

const t = tFor(HUB_ROOT);
const { flags, positional } = parseArgs(process.argv.slice(2), { boolean: ['json', 'overwrite', 'all', 'create', 'confirm'] });
const [cmd, ...rest] = positional;
const str = (v) => (v !== undefined && v !== true ? String(v) : undefined);
const out = (data, text) => console.log(flags.json ? JSON.stringify(data, null, 2) : text);

if (cmd === 'layers') {
  const arch = inspectMemoryArchitecture(HUB_ROOT);
  const romInt = arch.layers.ROM.integrity;
  const romStatusLabel =
    romInt.status === 'verified'
      ? `verified (${romInt.checkedCount} files)`
      : romInt.status === 'incomplete'
        ? `INCOMPLETE (${romInt.untracked.length} unverified, ${romInt.unverifiable.length} unverifiable)`
        : romInt.status === 'tampered'
          ? `TAMPERED (${romInt.tampered.length} changed, ${romInt.missingFromDisk.length} missing)`
          : 'no-baseline';
  out(
    arch,
    [
      `ROM: ${arch.layers.ROM.files} files (~${arch.layers.ROM.estimatedTokens} est. tok, ${arch.layers.ROM.strict ? 'strict ro' : 'ro'}, OS lock ${romInt.osLockedCount}/${romInt.osTotalCount}, integrity ${romStatusLabel})`,
      `RAM: ${arch.layers.RAM.sessionsCount} sessions (${arch.layers.RAM.privateSessionsCount} private), ${arch.layers.RAM.entriesCount} entries (~${arch.layers.RAM.estimatedTokens} est. tok, retention ${arch.layers.RAM.retention}, default ${arch.layers.RAM.defaultVisibility}, git-ignored)`,
      `SSD: ${arch.layers.SSD.notesCount} notes (~${arch.layers.SSD.estimatedTokens} est. tok, mode ${arch.layers.SSD.mode}, write ${arch.layers.SSD.writePolicy})`,
    ].join('\n'),
  );
} else if (cmd === 'rom') {
  const [sub] = rest;
  try {
    if (sub === 'verify' || !sub) {
      const res = verifyRomIntegrity(HUB_ROOT);
      const summaryLine =
        res.status === 'verified'
          ? `✔ SHA-256 verified (${res.checkedCount} locked ROM files including workflows/ and templates/).`
          : res.status === 'no-baseline'
            ? 'ℹ No ROM baseline recorded yet. Run "npm run memory -- rom baseline" to create one.'
            : res.status === 'incomplete'
              ? `⚠ Integrity incomplete: ${res.untracked.length} unverified (${res.untracked.join(', ') || 'none'}), ${res.unverifiable.length} unverifiable (${res.unverifiable.map((u) => `${u.relPath}:${u.reason}`).join(', ') || 'none'})`
              : `✖ Integrity failed (${res.baselineCorrupt ? 'corrupt baseline; ' : ''}tampered: ${res.tampered.map((x) => x.relPath).join(', ') || 'none'}; missing: ${res.missingFromDisk.join(', ') || 'none'})`;
      out(
        res,
        [
          `ROM baseline (${res.baselinePath}): ${res.baselineRecorded ? res.recordedAt : res.baselineCorrupt ? 'CORRUPT' : 'not recorded'}`,
          `OS read-only lock: ${res.osLockedCount}/${res.osTotalCount} files (baseline locked: ${res.baselineOsReadOnly ? 'yes' : 'no'})`,
          summaryLine,
        ].join('\n'),
      );
      process.exitCode = res.status === 'verified' ? 0 : 1;
    } else if (sub === 'baseline') {
      const res = recordRomBaseline(HUB_ROOT);
      out({ ok: true, ...res }, `✔ ROM SHA-256 baseline recorded for ${res.count} policy files.`);
    } else if (sub === 'lock') {
      const res = lockRomFiles(HUB_ROOT);
      out({ ok: true, ...res }, `✔ Locked ${res.locked.length} ROM policy files at OS read-only (0444) and updated SHA-256 baseline.`);
    } else if (sub === 'unlock') {
      const res = unlockRomFiles(HUB_ROOT, { confirm: Boolean(flags.confirm) });
      out({ ok: true, ...res }, `✔ Unlocked ${res.unlocked.length} ROM policy files for authorized user editing (0644).`);
    } else {
      console.error(t('memory.usage'));
      process.exitCode = 2;
    }
  } catch (e) {
    if (flags.json && e?.partial) {
      console.log(JSON.stringify({ ok: false, error: e.message, partial: e.partial }, null, 2));
    }
    console.error(`✖ ${e.message}`);
    for (const line of formatRomPartialError(e, t)) console.error(line);
    process.exitCode = 2;
  }
} else if (cmd === 'ram') {
  const [sub, ...subRest] = rest;
  const callerAgent = str(flags['as-agent']) ?? null;
  const callerActor = callerAgent ? 'agent' : str(flags.actor) === 'agent' ? 'agent' : 'user';
  const allowAgents = str(flags['allow-agents']) ? str(flags['allow-agents']).split(',') : undefined;
  try {
    if (sub === 'list' || !sub) {
      const sessions = listRamSessions(HUB_ROOT, { actor: callerActor, agent: callerAgent });
      out(
        sessions,
        sessions.length
          ? sessions.map((s) => `${s.sessionId} [${s.visibility}${s.ownerAgent ? `:${s.ownerAgent}` : ''}] (${s.entryCount} files, ~${s.estimatedTokens} est. tok${s.expired ? ', expired' : ''})`).join('\n')
          : t('ram.noSessions'),
      );
    } else if (sub === 'write') {
      const res = writeRamEntry(HUB_ROOT, str(flags.session) ?? subRest[0], str(flags.file) ?? subRest[1], str(flags.body) ?? str(flags.content) ?? '', {
        overwrite: Boolean(flags.overwrite),
        task: str(flags.task),
        agent: str(flags.agent) ?? callerAgent ?? undefined,
        visibility: str(flags.visibility),
        allowedAgents: allowAgents,
        actor: callerActor,
      });
      out({ ok: true, ...res }, t('vfs.cliWritten', { path: res.vpath }));
    } else if (sub === 'append') {
      const res = appendRamEntry(HUB_ROOT, str(flags.session) ?? subRest[0], str(flags.file) ?? subRest[1], str(flags.body) ?? str(flags.content) ?? '', {
        createIfMissing: Boolean(flags.create),
        task: str(flags.task),
        agent: str(flags.agent) ?? callerAgent ?? undefined,
        visibility: str(flags.visibility),
        allowedAgents: allowAgents,
        actor: callerActor,
      });
      out({ ok: true, ...res }, t('vfs.cliAppended', { path: res.vpath }));
    } else if (sub === 'read') {
      const res = readRamEntry(HUB_ROOT, str(flags.session) ?? subRest[0], str(flags.file) ?? subRest[1], {
        query: str(flags.query) ?? '',
        maxChars: Number(flags['max-chars']) > 0 ? Number(flags['max-chars']) : null,
        actor: callerActor,
        agent: callerAgent,
      });
      out(res, res.content);
    } else if (sub === 'cleanup') {
      const res = cleanupRam(HUB_ROOT, {
        sessionId: str(flags.session) ?? null,
        all: Boolean(flags.all),
        confirm: Boolean(flags.confirm),
        actor: callerActor,
        agent: callerAgent,
      });
      out({ ok: true, ...res }, t('ram.cleanedUp', { count: res.removed.length }));
    } else if (sub === 'status') {
      const sid = str(flags.session) ?? subRest[0];
      const mutating = flags.status !== undefined || flags.step !== undefined || flags.progress !== undefined || flags.task !== undefined || flags.agent !== undefined || flags.project !== undefined || flags.model !== undefined || flags.visibility !== undefined;
      if (sid && mutating) {
        const res = updateRamStatus(HUB_ROOT, sid, {
          agent: str(flags.agent) ?? callerAgent ?? undefined,
          callerAgent: callerAgent ?? (callerActor === 'agent' ? str(flags.agent) ?? null : undefined),
          actor: callerActor,
          visibility: str(flags.visibility),
          allowedAgents: allowAgents,
          project: str(flags.project),
          task: str(flags.task),
          status: str(flags.status) ?? 'running',
          currentStep: str(flags.step),
          progress: str(flags.progress) !== undefined ? Number(flags.progress) : undefined,
          model: str(flags.model),
        });
        out({ ok: true, ...res }, `✔ RAM session ${res.sessionId}: ${res.meta.status}${res.meta.currentStep ? ` — ${res.meta.currentStep}` : ''}`);
      } else {
        const sessions = listRamSessions(HUB_ROOT, { actor: callerActor, agent: callerAgent });
        const picked = sid ? sessions.filter((s) => s.sessionId === sid) : sessions;
        out(
          sid ? (picked[0] ?? null) : picked,
          picked.length
            ? picked.map((s) => `[${s.status}] ${s.sessionId} [${s.visibility}]${s.agent ? ` (${s.agent})` : ''}${s.project ? ` · ${s.project}` : ''}${s.currentStep ? ` — ${s.currentStep}` : ''}${s.openQuestionsCount ? ` (${s.openQuestionsCount} open Q)` : ''}`).join('\n')
            : t('ram.noSessions'),
        );
      }
    } else if (sub === 'ask') {
      const sid = str(flags.session) ?? subRest[0];
      const q = str(flags.question) ?? str(flags.body) ?? subRest.slice(1).join(' ');
      const res = askRamQuestion(HUB_ROOT, sid, {
        agent: str(flags.agent) ?? callerAgent ?? undefined,
        callerAgent: callerAgent ?? (callerActor === 'agent' ? str(flags.agent) ?? null : undefined),
        actor: callerActor,
        visibility: str(flags.visibility),
        allowedAgents: allowAgents,
        project: str(flags.project),
        task: str(flags.task),
        text: q,
        options: str(flags.options) ? str(flags.options).split(',') : [],
      });
      out({ ok: true, ...res }, `✔ Question ${res.question.id} logged in ${res.sessionId}`);
    } else if (sub === 'answer') {
      const sid = str(flags.session) ?? subRest[0];
      const qid = str(flags.id) ?? subRest[1];
      const ans = str(flags.answer) ?? str(flags.body) ?? subRest.slice(2).join(' ');
      const res = answerRamQuestion(HUB_ROOT, sid, qid, ans, { actor: callerActor, agent: callerAgent });
      out({ ok: true, ...res }, `✔ Answered ${res.question.id} in ${res.sessionId}`);
    } else if (sub === 'questions') {
      const qs = listRamQuestions(HUB_ROOT, {
        sessionId: str(flags.session) ?? null,
        includeAnswered: Boolean(flags.all),
        actor: callerActor,
        agent: callerAgent,
      });
      out(
        qs,
        qs.length
          ? qs.map((q) => `[${q.status}] ${q.sessionId}/${q.id}${q.agent ? ` (${q.agent})` : ''}: ${q.text}${q.answer ? `\n  → ${q.answer}` : ''}`).join('\n')
          : t('ram.noQuestions'),
      );
    } else {
      console.error(t('memory.usage'));
      process.exitCode = 2;
    }
  } catch (e) {
    if (e instanceof PermissionError) {
      console.error(`✖ ${e.message}`);
      process.exitCode = 3;
    } else if (e instanceof RamError) {
      console.error(`✖ ${e.message}`);
      process.exitCode = 2;
    } else {
      throw e;
    }
  }
} else if (readSettings(HUB_ROOT)['memory.mode'] === 'off') {
  console.error(t('memory.disabledInSettings'));
  process.exitCode = 3;
} else {
  try {
    if (cmd === 'search' || cmd === 'list') {
      const { notes } = readNotes(HUB_ROOT);
      const opts = { type: str(flags.type), tag: str(flags.tag), project: str(flags.project), limit: Number(flags.limit) > 0 ? Number(flags.limit) : cmd === 'list' ? 1000 : 5 };
      const hits = searchMemory(notes, cmd === 'search' ? rest.join(' ') : '', opts);
      out(hits, hits.length ? hits.map((h) => `${TYPES[h.type].label} · ${h.date ?? ''} · ${h.title}${h.tags.length ? ` [${h.tags.join(', ')}]` : ''}\n  ${h.file}\n  ${h.excerpt}`).join('\n') : t('memory.noNotesFound'));
    } else if (cmd === 'add') {
      const file = addNote(HUB_ROOT, { type: str(flags.type), title: str(flags.title), body: str(flags.body), tags: str(flags.tags) ?? [], project: str(flags.project) });
      out({ ok: true, file }, t('memory.noteSaved', { file }));
    } else if (cmd === 'append') {
      const file = appendNote(HUB_ROOT, rest.join(' '), str(flags.body));
      out({ ok: true, file }, t('memory.noteUpdated', { file }));
    } else {
      console.error(t('memory.usage'));
      process.exitCode = 2;
    }
  } catch (e) {
    if (!(e instanceof MemoryError)) throw e;
    console.error(`✖ ${e.message}`);
    process.exitCode = 2;
  }
}
