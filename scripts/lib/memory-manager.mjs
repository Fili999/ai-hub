// Unified Memory Manager facade over ROM (protected system knowledge), RAM (ephemeral working memory),
// and SSD (persistent Markdown notes in memory/ + project knowledge).
// Reuses scripts/lib/memory.mjs without duplicating storage or registries.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readSettings } from './settings.mjs';
import { MEMORY_DIR, TYPES, ensureMemoryIndex } from './memory.mjs';
import { ramStats } from './ram.mjs';
import {
  EXTERNAL_READONLY_DIRS,
  LAYERS,
  ROM_CONFIG_FILES,
  ROM_POLICY_DIRS,
  ROM_POLICY_FILES,
  permissionSummary,
} from './permissions.mjs';
import { readFileSafe, safeStat, writeFileSafe } from './safefs.mjs';
import { estimateTokens } from './usage.mjs';
import { listFiles } from './util.mjs';
import { tFor } from './i18n.mjs';

export const ROM_BASELINE_PARTS = Object.freeze(['.tmp', 'rom-baseline.json']);
const ROM_MAX_HASH_BYTES = 1024 * 1024;

const isOsReadOnly = (st) => (st.mode & 0o222) === 0;

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function hashRomPolicies(root, t) {
  const entries = [];
  for (const rel of ROM_POLICY_FILES) {
    const parts = rel.split('/');
    let info;
    try {
      info = safeStat(root, parts, { t });
    } catch {
      continue;
    }
    if (!info || !info.stat.isFile()) continue;
    try {
      const r = readFileSafe(root, parts, { maxBytes: ROM_MAX_HASH_BYTES, truncate: false, t });
      entries.push({
        relPath: rel,
        size: info.stat.size,
        osReadOnly: isOsReadOnly(info.stat),
        sha256: sha256Text(r.content),
      });
    } catch {
      /* skip oversized or unreadable file; inspectFileList reports stat warnings */
    }
  }
  return entries;
}

/**
 * Records a local SHA-256 baseline for all existing locked ROM policy files in `.tmp/rom-baseline.json`.
 * Enables tamper detection when a native AI tool bypasses VFS and edits a protected policy file directly.
 */
export function recordRomBaseline(root, { now = new Date() } = {}) {
  const t = tFor(root);
  const hashed = hashRomPolicies(root, t);
  const files = Object.fromEntries(hashed.map((e) => [e.relPath, { sha256: e.sha256, size: e.size }]));
  const doc = { version: 1, recordedAt: now.toISOString(), files };
  writeFileSafe(root, [...ROM_BASELINE_PARTS], JSON.stringify(doc, null, 2) + '\n', { overwrite: true, maxBytes: 128 * 1024, t });
  return { recordedAt: doc.recordedAt, count: hashed.length, files };
}

/**
 * Verifies current locked ROM policy files against the local SHA-256 baseline and checks OS read-only bits.
 */
export function verifyRomIntegrity(root) {
  const t = tFor(root);
  const live = hashRomPolicies(root, t);
  let baseline = null;
  try {
    const raw = readFileSafe(root, [...ROM_BASELINE_PARTS], { maxBytes: 128 * 1024, t });
    const parsed = JSON.parse(raw.content);
    if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object') baseline = parsed;
  } catch {
    baseline = null;
  }

  const baselineFiles = baseline?.files ?? {};
  const liveByPath = new Map(live.map((e) => [e.relPath, e]));
  const tampered = [];
  const missingFromDisk = [];
  const untracked = [];
  const files = [];

  for (const e of live) {
    const expected = baselineFiles[e.relPath];
    let status = 'no-baseline';
    if (baseline) {
      if (!expected) {
        status = 'untracked';
        untracked.push(e.relPath);
      } else if (expected.sha256 !== e.sha256) {
        status = 'tampered';
        tampered.push({ relPath: e.relPath, expectedSha256: expected.sha256, actualSha256: e.sha256 });
      } else {
        status = 'ok';
      }
    }
    files.push({ ...e, status });
  }

  if (baseline) {
    for (const rel of Object.keys(baselineFiles)) {
      if (!liveByPath.has(rel)) missingFromDisk.push(rel);
    }
  }

  const osLockedCount = live.filter((e) => e.osReadOnly).length;
  return {
    baselineRecorded: Boolean(baseline),
    recordedAt: baseline?.recordedAt ?? null,
    ok: tampered.length === 0 && missingFromDisk.length === 0,
    checkedCount: live.length,
    osLockedCount,
    osTotalCount: live.length,
    osLocked: live.length > 0 && osLockedCount === live.length,
    tampered,
    missingFromDisk,
    untracked,
    files,
    enforcementLayers: ['vfs-policy', 'os-readonly-opt-in', 'sha256-tamper-detection'],
    limitation: t('rom.enforcementLimitation'),
  };
}

/**
 * Opt-in OS-level read-only lock (0o444 on POSIX, FILE_ATTRIBUTE_READONLY on Windows) for locked ROM policy files.
 * Also updates the SHA-256 baseline so subsequent out-of-band modifications are detected immediately.
 */
export function lockRomFiles(root, { recordBaseline = true, now = new Date() } = {}) {
  const t = tFor(root);
  const locked = [];
  for (const rel of ROM_POLICY_FILES) {
    const info = safeStat(root, rel.split('/'), { t });
    if (!info || !info.stat.isFile()) continue;
    fs.chmodSync(info.path, 0o444);
    locked.push(rel);
  }
  const baseline = recordBaseline ? recordRomBaseline(root, { now }) : null;
  return { locked, baseline };
}

/**
 * Restores owner write permission (0o644) on locked ROM policy files after explicit user confirmation.
 */
export function unlockRomFiles(root, { confirm = false } = {}) {
  const t = tFor(root);
  if (confirm !== true) throw new Error(t('rom.unlockConfirmNeeded'));
  const unlocked = [];
  for (const rel of ROM_POLICY_FILES) {
    const info = safeStat(root, rel.split('/'), { t });
    if (!info || !info.stat.isFile()) continue;
    fs.chmodSync(info.path, 0o644);
    unlocked.push(rel);
  }
  return { unlocked };
}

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
  const integrity = verifyRomIntegrity(root);
  const intByPath = new Map(integrity.files.map((f) => [f.relPath, f]));

  const policyFiles = policies.items.map((item) => {
    const info = intByPath.get(item.relPath);
    return {
      ...item,
      osReadOnly: info?.osReadOnly ?? false,
      integrityStatus: info?.status ?? 'no-baseline',
      sha256: info?.sha256 ?? null,
    };
  });

  const bytes = policies.bytes + configs.bytes + policyDirs.bytes + externalDirs.bytes;
  const files = policies.items.length + configs.items.length + policyDirs.files + externalDirs.files;
  const warnings = [...policies.warnings, ...configs.warnings, ...policyDirs.warnings, ...externalDirs.warnings];
  for (const hit of integrity.tampered) {
    warnings.push({
      level: 'error',
      layer: LAYERS.ROM,
      file: hit.relPath,
      message: t('rom.tamperedWarning', { file: hit.relPath }),
    });
  }
  for (const rel of integrity.missingFromDisk) {
    warnings.push({
      level: 'error',
      layer: LAYERS.ROM,
      file: rel,
      message: t('rom.missingBaselineFile', { file: rel }),
    });
  }

  return {
    layer: LAYERS.ROM,
    strict: settings['memory.romStrict'] !== false,
    agentAccess: 'ro',
    gitTracked: true,
    files,
    bytes,
    estimatedTokens: estimateTokens(bytes),
    policyFiles,
    configFiles: configs.items,
    policyDirsCount: policyDirs.files,
    externalManagedCount: externalDirs.files,
    integrity,
    warnings,
  };
}

/** Inspects SSD persistent Markdown memory (memory/) using the lightweight metadata index without re-reading unchanged notes. */
export function inspectSsd(root, settings = readSettings(root)) {
  const { entries: notes, problems, stats: indexStats } = ensureMemoryIndex(root);
  const byType = Object.fromEntries(Object.keys(TYPES).map((k) => [k, 0]));
  const projects = new Set();
  const tags = new Set();
  let bytes = 0;

  for (const n of notes) {
    byType[n.type] = (byType[n.type] ?? 0) + 1;
    if (n.project) projects.add(n.project);
    for (const tg of n.tags ?? []) tags.add(tg);
    bytes += n.size ?? 0;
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
    indexStats,
    problems,
    notes: notes.map((meta) => ({
      file: meta.file,
      type: meta.type,
      title: meta.title,
      date: meta.date,
      tags: meta.tags ?? [],
      project: meta.project ?? null,
      summary: meta.summary ?? '',
      vpath: `/memory/ssd/${meta.file.replace(new RegExp(`^${MEMORY_DIR}/`), '')}`,
      estimatedTokens: meta.estimatedTokens ?? estimateTokens((meta.bodyChars ?? 0) + meta.title.length),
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
