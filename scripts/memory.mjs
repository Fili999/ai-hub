#!/usr/bin/env node
// Hub memory: search, save and update SSD notes in memory/, plus inspect ROM/RAM/SSD layers and manage RAM sessions.
//   node scripts/memory.mjs search "parole" [--type decision|lesson|metric] [--tag x] [--project x] [--limit 5] [--json]
//   node scripts/memory.mjs add --type lesson --title "…" --body "…" [--tags a,b] [--project x]
//   node scripts/memory.mjs append memory/lessons/<file>.md --body "…"
//   node scripts/memory.mjs list [--type …] [--json]
//   node scripts/memory.mjs layers [--json]
//   node scripts/memory.mjs ram list|write|read|append|cleanup|status|ask|answer|questions [options] [--json]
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
import { inspectMemoryArchitecture } from './lib/memory-manager.mjs';
import { PermissionError } from './lib/permissions.mjs';
import { tFor } from './lib/i18n.mjs';

const t = tFor(HUB_ROOT);
const { flags, positional } = parseArgs(process.argv.slice(2), { boolean: ['json', 'overwrite', 'all', 'create'] });
const [cmd, ...rest] = positional;
const str = (v) => (v !== undefined && v !== true ? String(v) : undefined);
const out = (data, text) => console.log(flags.json ? JSON.stringify(data, null, 2) : text);

if (cmd === 'layers') {
  const arch = inspectMemoryArchitecture(HUB_ROOT);
  out(
    arch,
    [
      `ROM: ${arch.layers.ROM.files} files (~${arch.layers.ROM.estimatedTokens} est. tok, ${arch.layers.ROM.strict ? 'strict ro' : 'ro'})`,
      `RAM: ${arch.layers.RAM.sessionsCount} sessions, ${arch.layers.RAM.entriesCount} entries (~${arch.layers.RAM.estimatedTokens} est. tok, retention ${arch.layers.RAM.retention}, git-ignored)`,
      `SSD: ${arch.layers.SSD.notesCount} notes (~${arch.layers.SSD.estimatedTokens} est. tok, mode ${arch.layers.SSD.mode}, write ${arch.layers.SSD.writePolicy})`,
    ].join('\n'),
  );
  process.exit(0);
}

if (cmd === 'ram') {
  const [sub, ...subRest] = rest;
  try {
    if (sub === 'list' || !sub) {
      const sessions = listRamSessions(HUB_ROOT);
      out(
        sessions,
        sessions.length
          ? sessions.map((s) => `${s.sessionId} (${s.entryCount} files, ~${s.estimatedTokens} est. tok${s.expired ? ', expired' : ''})`).join('\n')
          : t('ram.noSessions'),
      );
    } else if (sub === 'write') {
      const res = writeRamEntry(HUB_ROOT, str(flags.session) ?? subRest[0], str(flags.file) ?? subRest[1], str(flags.body) ?? str(flags.content) ?? '', {
        overwrite: Boolean(flags.overwrite),
        task: str(flags.task),
        agent: str(flags.agent),
      });
      out({ ok: true, ...res }, t('vfs.cliWritten', { path: res.vpath }));
    } else if (sub === 'append') {
      const res = appendRamEntry(HUB_ROOT, str(flags.session) ?? subRest[0], str(flags.file) ?? subRest[1], str(flags.body) ?? str(flags.content) ?? '', {
        createIfMissing: Boolean(flags.create),
        task: str(flags.task),
        agent: str(flags.agent),
      });
      out({ ok: true, ...res }, t('vfs.cliAppended', { path: res.vpath }));
    } else if (sub === 'read') {
      const res = readRamEntry(HUB_ROOT, str(flags.session) ?? subRest[0], str(flags.file) ?? subRest[1], {
        query: str(flags.query) ?? '',
        maxChars: Number(flags['max-chars']) > 0 ? Number(flags['max-chars']) : null,
      });
      out(res, res.content);
    } else if (sub === 'cleanup') {
      const res = cleanupRam(HUB_ROOT, { sessionId: str(flags.session) ?? null, all: Boolean(flags.all) });
      out({ ok: true, ...res }, t('ram.cleanedUp', { count: res.removed.length }));
    } else if (sub === 'status') {
      const sid = str(flags.session) ?? subRest[0];
      const mutating = flags.status !== undefined || flags.step !== undefined || flags.progress !== undefined || flags.task !== undefined || flags.agent !== undefined || flags.project !== undefined || flags.model !== undefined;
      if (sid && mutating) {
        const res = updateRamStatus(HUB_ROOT, sid, {
          agent: str(flags.agent),
          project: str(flags.project),
          task: str(flags.task),
          status: str(flags.status) ?? 'running',
          currentStep: str(flags.step),
          progress: str(flags.progress) !== undefined ? Number(flags.progress) : undefined,
          model: str(flags.model),
        });
        out({ ok: true, ...res }, `✔ RAM session ${res.sessionId}: ${res.meta.status}${res.meta.currentStep ? ` — ${res.meta.currentStep}` : ''}`);
      } else {
        const sessions = listRamSessions(HUB_ROOT);
        const picked = sid ? sessions.filter((s) => s.sessionId === sid) : sessions;
        out(
          sid ? (picked[0] ?? null) : picked,
          picked.length
            ? picked.map((s) => `[${s.status}] ${s.sessionId}${s.agent ? ` (${s.agent})` : ''}${s.project ? ` · ${s.project}` : ''}${s.currentStep ? ` — ${s.currentStep}` : ''}${s.openQuestionsCount ? ` (${s.openQuestionsCount} open Q)` : ''}`).join('\n')
            : t('ram.noSessions'),
        );
      }
    } else if (sub === 'ask') {
      const sid = str(flags.session) ?? subRest[0];
      const q = str(flags.question) ?? str(flags.body) ?? subRest.slice(1).join(' ');
      const res = askRamQuestion(HUB_ROOT, sid, {
        agent: str(flags.agent),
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
      const res = answerRamQuestion(HUB_ROOT, sid, qid, ans);
      out({ ok: true, ...res }, `✔ Answered ${res.question.id} in ${res.sessionId}`);
    } else if (sub === 'questions') {
      const qs = listRamQuestions(HUB_ROOT, { sessionId: str(flags.session) ?? null, includeAnswered: Boolean(flags.all) });
      out(
        qs,
        qs.length
          ? qs.map((q) => `[${q.status}] ${q.sessionId}/${q.id}${q.agent ? ` (${q.agent})` : ''}: ${q.text}${q.answer ? `\n  → ${q.answer}` : ''}`).join('\n')
          : t('ram.noQuestions'),
      );
    } else {
      console.error(t('memory.usage'));
      process.exit(2);
    }
    process.exit(0);
  } catch (e) {
    if (e instanceof PermissionError) {
      console.error(`✖ ${e.message}`);
      process.exit(3);
    }
    if (e instanceof RamError) {
      console.error(`✖ ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
}

if (readSettings(HUB_ROOT)['memory.mode'] === 'off') {
  console.error(t('memory.disabledInSettings'));
  process.exit(3);
}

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
    process.exit(2);
  }
} catch (e) {
  if (!(e instanceof MemoryError)) throw e;
  console.error(`✖ ${e.message}`);
  process.exit(2);
}
