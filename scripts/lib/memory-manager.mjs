// Unified Memory Manager facade over ROM (protected system knowledge), RAM (ephemeral working memory),
// and SSD (persistent Markdown notes in memory/ + project knowledge).
// Reuses scripts/lib/memory.mjs without duplicating storage or registries.
import fs from 'node:fs';
import path from 'node:path';
import { readSettings } from './settings.mjs';
import { MEMORY_DIR, TYPES, readNotes } from './memory.mjs';
import { ramStats } from './ram.mjs';
import {
  EXTERNAL_READONLY_DIRS,
  LAYERS,
  ROM_CONFIG_FILES,
  ROM_POLICY_DIRS,
  ROM_POLICY_FILES,
  permissionSummary,
} from './permissions.mjs';
import { safeStat } from './safefs.mjs';
import { estimateTokens } from './usage.mjs';
import { listFiles } from './util.mjs';
import { tFor } from './i18n.mjs';

function inspectFileList(root, relFiles, kind, t) {
  const items = [];
  const warnings = [];
  let bytes = 0;
  for (const rel of relFiles) {
    const parts = rel.split('/');
    try {
      const info = safeStat(root, parts, { t });
      if (!info) continue;
      if (!info.stat.isFile()) continue;
      bytes += info.stat.size;
      items.push({
        relPath: rel,
        vpath: `/memory/rom/${kind === 'policy' ? 'policies' : 'config'}/${path.basename(rel)}`,
        protection: kind === 'policy' ? 'locked' : 'config',
        size: info.stat.size,
        estimatedTokens: estimateTokens(info.stat.size),
        mtimeMs: Math.round(info.stat.mtimeMs),
      });
    } catch (e) {
      warnings.push({ level: 'error', layer: LAYERS.ROM, file: rel, message: e.message });
    }
  }
  return { items, bytes, warnings };
}

function inspectDirGroup(root, dirs, t) {
  let files = 0;
  let bytes = 0;
  const warnings = [];
  for (const rel of dirs) {
    const parts = rel.split('/');
    try {
      const info = safeStat(root, parts, { t });
      if (!info || !info.stat.isDirectory()) continue;
      for (const f of listFiles(info.path, { maxDepth: 6, maxFiles: 2000 })) {
        try {
          const st = fs.lstatSync(path.join(info.path, f));
          if (!st.isSymbolicLink() && st.isFile()) {
            files++;
            bytes += st.size;
          }
        } catch {
          /* ignore transient file */
        }
      }
    } catch (e) {
      warnings.push({ level: 'error', layer: LAYERS.ROM, file: rel, message: e.message });
    }
  }
  return { files, bytes, warnings };
}

/** Inspects ROM protected policies, user-editable configs, workflows/templates and external managed directories. */
export function inspectRom(root, settings = readSettings(root)) {
  const t = tFor(root);
  const policies = inspectFileList(root, ROM_POLICY_FILES, 'policy', t);
  const configs = inspectFileList(root, ROM_CONFIG_FILES, 'config', t);
  const policyDirs = inspectDirGroup(root, ROM_POLICY_DIRS, t);
  const externalDirs = inspectDirGroup(root, EXTERNAL_READONLY_DIRS, t);

  const bytes = policies.bytes + configs.bytes + policyDirs.bytes + externalDirs.bytes;
  const files = policies.items.length + configs.items.length + policyDirs.files + externalDirs.files;
  const warnings = [...policies.warnings, ...configs.warnings, ...policyDirs.warnings, ...externalDirs.warnings];

  return {
    layer: LAYERS.ROM,
    strict: settings['memory.romStrict'] !== false,
    agentAccess: 'ro',
    gitTracked: true,
    files,
    bytes,
    estimatedTokens: estimateTokens(bytes),
    policyFiles: policies.items,
    configFiles: configs.items,
    policyDirsCount: policyDirs.files,
    externalManagedCount: externalDirs.files,
    warnings,
  };
}

/** Inspects SSD persistent Markdown memory (memory/) without duplicating data. */
export function inspectSsd(root, settings = readSettings(root)) {
  const { notes, problems } = readNotes(root);
  const byType = Object.fromEntries(Object.keys(TYPES).map((k) => [k, 0]));
  const projects = new Set();
  const tags = new Set();
  let bytes = 0;

  for (const n of notes) {
    byType[n.type] = (byType[n.type] ?? 0) + 1;
    if (n.project) projects.add(n.project);
    for (const tg of n.tags) tags.add(tg);
    try {
      bytes += fs.lstatSync(path.join(root, n.file)).size;
    } catch {
      bytes += Buffer.byteLength(n.body, 'utf8');
    }
  }

  return {
    layer: LAYERS.SSD,
    mode: settings['memory.mode'] ?? 'propose',
    writePolicy: settings['memory.ssdWritePolicy'] ?? 'allow',
    gitTracked: true,
    notesCount: notes.length,
    byType,
    projects: [...projects].sort(),
    tags: [...tags].sort(),
    bytes,
    estimatedTokens: estimateTokens(bytes),
    problems,
    notes: notes.map(({ body, ...meta }) => ({
      ...meta,
      vpath: `/memory/ssd/${meta.file.replace(new RegExp(`^${MEMORY_DIR}/`), '')}`,
      estimatedTokens: estimateTokens(body.length + meta.title.length),
    })),
  };
}

/** Full overview of ROM, RAM, and SSD layers plus permission summary and integrity warnings. */
export function inspectMemoryArchitecture(root, { now = new Date() } = {}) {
  const settings = readSettings(root);
  const rom = inspectRom(root, settings);
  const ram = ramStats(root, { now });
  const ssd = inspectSsd(root, settings);
  const permissions = permissionSummary(settings);

  const warnings = [
    ...rom.warnings,
    ...ssd.problems.map((p) => ({ level: p.level, layer: LAYERS.SSD, file: p.file, message: p.message })),
  ];
  if (ram.expiredCount > 0) {
    warnings.push({
      level: 'info',
      layer: LAYERS.RAM,
      file: '.tmp/ram',
      message: tFor(root)('ram.expiredSessionsHint', { count: ram.expiredCount }),
    });
  }

  const totalBytes = rom.bytes + ram.bytes + ssd.bytes;
  return {
    layers: { ROM: rom, RAM: ram, SSD: ssd },
    permissions,
    totals: {
      files: rom.files + ram.entriesCount + ssd.notesCount,
      bytes: totalBytes,
      estimatedTokens: estimateTokens(totalBytes),
    },
    warnings,
  };
}

/** Health problems for doctor.mjs across ROM/RAM/SSD (SSD note issues are already checked separately by doctor). */
export function memoryArchitectureProblems(root) {
  const t = tFor(root);
  const settings = readSettings(root);
  const rom = inspectRom(root, settings);
  const out = [...rom.warnings.map((w) => ({ level: w.level, message: `ROM (${w.file}): ${w.message}` }))];

  // Ensure .tmp/ram is not a symlink to somewhere outside the hub
  try {
    safeStat(root, ['.tmp', 'ram'], { t });
  } catch (e) {
    out.push({ level: 'error', message: `RAM (.tmp/ram): ${e.message}` });
  }
  return out;
}
