#!/usr/bin/env node
// Unix-style logical filesystem over AI-Hub knowledge (/context and /memory: ROM, RAM, SSD).
//   node scripts/fs.mjs ls [vpath] [--recursive] [--depth 2] [--actor agent|user] [--json]
//   node scripts/fs.mjs tree [vpath] [--depth 4] [--actor agent|user] [--json]
//   node scripts/fs.mjs cat <vpath> [--lines 1-40] [--max-chars 2000] [--meta] [--actor agent|user] [--json]
//   node scripts/fs.mjs grep <pattern> [vpath] [--layer ROM|RAM|SSD] [--regex] [--case] [--limit 30] [--json]
//   node scripts/fs.mjs find [vpath] [--name x] [--type skill|agent|memory|policy|config|scratchpad] [--layer ROM|RAM|SSD] [--tag x] [--project x] [--json]
//   node scripts/fs.mjs write <vpath> --content "…" [--overwrite] [--task "…"] [--agent x] [--actor agent|user] [--json]
//   node scripts/fs.mjs append <vpath> --content "…" [--create] [--actor agent|user] [--json]
import { HUB_ROOT, parseArgs } from './lib/util.mjs';
import { VfsError, append, cat, find, grep, ls, tree, write } from './lib/vfs.mjs';
import { PermissionError } from './lib/permissions.mjs';
import { tFor } from './lib/i18n.mjs';

const t = tFor(HUB_ROOT);
const { flags, positional } = parseArgs(process.argv.slice(2), { boolean: ['json', 'recursive', 'meta', 'regex', 'case', 'overwrite', 'create'] });
const [cmd, ...rest] = positional;
const str = (v) => (v !== undefined && v !== true ? String(v) : undefined);
const actor = str(flags.actor) === 'user' ? 'user' : 'agent';
const callerAgent = str(flags['as-agent']) ?? str(flags.agent) ?? null;
const allowAgents = str(flags['allow-agents']) ? str(flags['allow-agents']).split(',') : undefined;
const out = (data, text) => console.log(flags.json ? JSON.stringify(data, null, 2) : text);

function parseRange(spec) {
  if (!spec) return {};
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(spec).trim());
  if (!m) return {};
  const startLine = Number(m[1]);
  const endLine = m[2] ? Number(m[2]) : startLine;
  return { startLine, endLine };
}

try {
  if (cmd === 'ls') {
    const r = ls(HUB_ROOT, rest[0] ?? '/', { actor, agent: callerAgent, recursive: Boolean(flags.recursive), depth: Number(flags.depth) || 1 });
    out(
      r,
      r.entries.length
        ? r.entries.map((e) => `[${e.layer}:${e.access}] ${e.type === 'dir' ? `${e.vpath}/` : e.vpath}${e.size != null ? ` (${e.size} B)` : ''}`).join('\n')
        : t('vfs.cliEmptyDir'),
    );
  } else if (cmd === 'tree') {
    const r = tree(HUB_ROOT, rest[0] ?? '/', { actor, agent: callerAgent, maxDepth: Number(flags.depth) || 4 });
    out(r, r.text);
  } else if (cmd === 'cat') {
    if (!rest[0]) {
      console.error(t('vfs.cliUsage'));
      process.exit(2);
    }
    const { startLine, endLine } = parseRange(str(flags.lines));
    const r = cat(HUB_ROOT, rest[0], {
      actor,
      agent: callerAgent,
      startLine,
      endLine,
      maxChars: Number(flags['max-chars']) > 0 ? Number(flags['max-chars']) : null,
      metadataOnly: Boolean(flags.meta),
    });
    out(
      r,
      flags.meta
        ? `${r.vpath} [${r.layer}:${r.access}] ${r.size} B (~${r.fullTokensEstimate} est. tokens)\n${JSON.stringify(r.metadata, null, 2)}`
        : r.content,
    );
  } else if (cmd === 'grep') {
    const [pattern, target = '/'] = rest;
    if (!pattern) {
      console.error(t('vfs.cliUsage'));
      process.exit(2);
    }
    const r = grep(HUB_ROOT, pattern, target, {
      actor,
      agent: callerAgent,
      caseSensitive: Boolean(flags.case),
      regex: Boolean(flags.regex),
      maxMatches: Number(flags.limit) > 0 ? Number(flags.limit) : 50,
      layer: str(flags.layer)?.toUpperCase() || null,
    });
    out(
      r,
      r.matches.length
        ? r.matches.map((m) => `${m.vpath}:${m.line} [${m.layer}] ${m.text}`).join('\n')
        : t('vfs.cliNoMatches'),
    );
  } else if (cmd === 'find') {
    const target = rest[0] && rest[0].startsWith('/') ? rest[0] : '/';
    const r = find(
      HUB_ROOT,
      {
        name: str(flags.name) ?? (rest[0] && !rest[0].startsWith('/') ? rest[0] : undefined),
        type: str(flags.type),
        layer: str(flags.layer),
        tag: str(flags.tag),
        project: str(flags.project),
        capability: str(flags.capability),
        category: str(flags.category),
        access: str(flags.access),
        limit: Number(flags.limit) > 0 ? Number(flags.limit) : 100,
      },
      target,
      { actor, agent: callerAgent },
    );
    out(
      r,
      r.results.length
        ? r.results.map((x) => `[${x.layer}:${x.access}] ${x.type} ${x.vpath}${x.title ? ` — ${x.title}` : ''}`).join('\n')
        : t('vfs.cliNoMatches'),
    );
  } else if (cmd === 'write') {
    if (!rest[0]) {
      console.error(t('vfs.cliUsage'));
      process.exit(2);
    }
    const r = write(HUB_ROOT, rest[0], str(flags.content) ?? '', {
      actor,
      overwrite: Boolean(flags.overwrite),
      type: str(flags.type),
      title: str(flags.title),
      tags: str(flags.tags) ? str(flags.tags).split(',') : [],
      project: str(flags.project) ?? '',
      task: str(flags.task),
      agent: callerAgent,
      visibility: str(flags.visibility),
      allowedAgents: allowAgents,
    });
    out({ ok: true, ...r }, t('vfs.cliWritten', { path: r.vpath }));
  } else if (cmd === 'append') {
    if (!rest[0]) {
      console.error(t('vfs.cliUsage'));
      process.exit(2);
    }
    const r = append(HUB_ROOT, rest[0], str(flags.content) ?? '', {
      actor,
      agent: callerAgent,
      createIfMissing: Boolean(flags.create),
    });
    out({ ok: true, ...r }, t('vfs.cliAppended', { path: r.vpath }));
  } else {
    console.error(t('vfs.cliUsage'));
    process.exit(2);
  }
} catch (e) {
  if (e instanceof PermissionError) {
    console.error(`✖ ${e.message}`);
    process.exit(3);
  }
  if (e instanceof VfsError) {
    console.error(`✖ ${e.message}`);
    process.exit(2);
  }
  throw e;
}
