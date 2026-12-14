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

export const ROM_BASELINE_PARTS = Object.freeze(['.cache', 'rom-baseline.json']);
export const ROM_BASELINE_VERSION = 2;
export const ROM_MAX_HASH_BYTES = 1024 * 1024;
export const ROM_MAX_DIR_DEPTH = 6;
export const ROM_MAX_ENTRIES = 2000;
const ROM_BASELINE_MAX_BYTES = 512 * 1024;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Clamps caller-supplied maxEntries strictly to [1, ROM_MAX_ENTRIES] so Infinity/huge values cannot bypass the global cap. */
function clampRomMaxEntries(raw) {
  if (raw === undefined || raw === null) return ROM_MAX_ENTRIES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return ROM_MAX_ENTRIES;
  return Math.min(Math.floor(n), ROM_MAX_ENTRIES);
}

/** Clamps caller-supplied maxBytes strictly to [1, ROM_MAX_HASH_BYTES]. */
function clampRomMaxBytes(raw) {
  if (raw === undefined || raw === null) return ROM_MAX_HASH_BYTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return ROM_MAX_HASH_BYTES;
  return Math.min(Math.floor(n), ROM_MAX_HASH_BYTES);
}

const isOsReadOnly = (st) => (st.mode & 0o222) === 0;

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function canonicalBaselineHash({ version, recordedAt, files }) {
  const sorted = Object.fromEntries(Object.keys(files).sort().map((k) => [k, files[k]]));
  return sha256Text(JSON.stringify({ version, recordedAt, files: sorted }));
}

/**
 * Strictly validates a ROM baseline document (fail-closed):
 * requires supported version, valid recordedAt timestamp, mandatory valid manifestSha256,
 * valid `files` map schema, and matching canonical self-checksum.
 */
function validateBaselineDoc(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'malformed-object' };
  if (parsed.version !== ROM_BASELINE_VERSION) return { ok: false, reason: 'unsupported-version' };
  if (typeof parsed.recordedAt !== 'string' || Number.isNaN(Date.parse(parsed.recordedAt))) return { ok: false, reason: 'invalid-timestamp' };
  if (typeof parsed.manifestSha256 !== 'string' || !SHA256_HEX_RE.test(parsed.manifestSha256)) return { ok: false, reason: 'missing-checksum' };
  if (!parsed.files || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) return { ok: false, reason: 'invalid-files-schema' };
  for (const [rel, rec] of Object.entries(parsed.files)) {
    if (typeof rel !== 'string' || !rel || rel.includes('..') || rel.includes('\\') || path.isAbsolute(rel)) {
      return { ok: false, reason: 'invalid-file-path' };
    }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, reason: 'invalid-file-entry' };
    if (typeof rec.sha256 !== 'string' || !SHA256_HEX_RE.test(rec.sha256)) return { ok: false, reason: 'invalid-file-sha256' };
    if (typeof rec.size !== 'number' || !Number.isInteger(rec.size) || rec.size < 0) return { ok: false, reason: 'invalid-file-size' };
  }
  if (parsed.manifestSha256 !== canonicalBaselineHash(parsed)) return { ok: false, reason: 'checksum-mismatch' };
  return { ok: true, reason: null };
}

/**
 * Collects all existing locked ROM file candidates across `ROM_POLICY_FILES` and `ROM_POLICY_DIRS`
 * (`workflows/`, `templates/`), streaming directories via `opendirSync` with a global `maxEntries` cap
 * so huge directories cannot exhaust memory and always flag `unverifiable` (`max-entries`).
 */
function collectRomLockedCandidates(root, t, { maxEntries = ROM_MAX_ENTRIES } = {}) {
  const effectiveMaxEntries = clampRomMaxEntries(maxEntries);
  const safeSet = new Set();
  const unverifiable = [];
  const seenUnverifiable = new Set();
  let entriesSeen = 0;
  let limitHit = false;
  const addUnverifiable = (relPath, reason, message, size = null) => {
    const key = `${relPath}:${reason}`;
    if (seenUnverifiable.has(key)) return;
    seenUnverifiable.add(key);
    unverifiable.push({ relPath, reason, message, size });
  };

  for (const rel of ROM_POLICY_FILES) {
    const abs = path.join(root, ...rel.split('/'));
    let rawSt;
    try {
      rawSt = fs.lstatSync(abs);
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      addUnverifiable(rel, 'unreadable', e.message);
      continue;
    }
    entriesSeen++;
    if (entriesSeen > effectiveMaxEntries) {
      limitHit = true;
      addUnverifiable(rel, 'max-entries', t('rom.unverifiableMaxEntries', { dir: rel, max: effectiveMaxEntries }));
      break;
    }
    try {
      const info = safeStat(root, rel.split('/'), { t });
      if (info && info.stat.isFile()) safeSet.add(rel);
      else if (rawSt) addUnverifiable(rel, 'unsafe-path', `ROM entry "${rel}" is not a regular file.`);
    } catch (e) {
      addUnverifiable(rel, 'unsafe-path', e.message);
    }
  }

  const walkDir = (dirRel, absDir, depth = 0) => {
    if (limitHit) return;
    if (depth > ROM_MAX_DIR_DEPTH) {
      addUnverifiable(dirRel, 'max-depth', t('rom.unverifiableMaxDepth', { dir: dirRel, depth: ROM_MAX_DIR_DEPTH }));
      return;
    }
    let dir;
    try {
      dir = fs.opendirSync(absDir);
    } catch (e) {
      addUnverifiable(dirRel, 'unreadable', e.message);
      return;
    }
    try {
      let ent;
      while ((ent = dir.readSync()) !== null) {
        if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db') continue;
        entriesSeen++;
        if (entriesSeen > effectiveMaxEntries) {
          limitHit = true;
          addUnverifiable(dirRel, 'max-entries', t('rom.unverifiableMaxEntries', { dir: dirRel, max: effectiveMaxEntries }));
          break;
        }
        const childRel = `${dirRel}/${ent.name}`;
        const childAbs = path.join(absDir, ent.name);
        if (ent.isSymbolicLink()) {
          addUnverifiable(childRel, 'unsafe-path', `Symlink inside ROM directory: ${childRel}`);
          continue;
        }
        let st;
        try {
          st = fs.lstatSync(childAbs);
        } catch (e) {
          addUnverifiable(childRel, 'unreadable', e.message);
          continue;
        }
        if (st.isSymbolicLink()) {
          addUnverifiable(childRel, 'unsafe-path', `Symlink inside ROM directory: ${childRel}`);
        } else if (st.isDirectory()) {
          walkDir(childRel, childAbs, depth + 1);
          if (limitHit) break;
        } else if (st.isFile()) {
          safeSet.add(childRel);
        } else {
          addUnverifiable(childRel, 'special-file', t('rom.unverifiableSpecialFile', { file: childRel }));
        }
      }
    } catch (e) {
      addUnverifiable(dirRel, 'unreadable', e.message);
    } finally {
      try {
        dir.closeSync();
      } catch {
        /* already closed */
      }
    }
  };

  for (const dirRel of ROM_POLICY_DIRS) {
    if (limitHit) break;
    const absDir = path.join(root, ...dirRel.split('/'));
    try {
      fs.lstatSync(absDir);
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      addUnverifiable(dirRel, 'unreadable', e.message);
      continue;
    }
    try {
      const info = safeStat(root, dirRel.split('/'), { t });
      if (!info || !info.stat.isDirectory()) {
        addUnverifiable(dirRel, 'unsafe-path', `ROM directory "${dirRel}" is not a real directory.`);
        continue;
      }
      walkDir(dirRel, info.path, 0);
    } catch (e) {
      addUnverifiable(dirRel, 'unsafe-path', e.message);
    }
  }

  return { relPaths: [...safeSet].sort(), unverifiable };
}

/**
 * Returns every existing regular locked ROM file relative path (`ROM_POLICY_FILES` + `workflows/` + `templates/`).
 */
export function listRomLockedRelPaths(root, t = tFor(root), opts = {}) {
  return collectRomLockedCandidates(root, t, opts).relPaths;
}

function hashRomPolicies(root, t, { maxBytes = ROM_MAX_HASH_BYTES, maxEntries = ROM_MAX_ENTRIES } = {}) {
  const effectiveMaxBytes = clampRomMaxBytes(maxBytes);
  const effectiveMaxEntries = clampRomMaxEntries(maxEntries);
  const { relPaths, unverifiable } = collectRomLockedCandidates(root, t, { maxEntries: effectiveMaxEntries });
  const entries = [];
  for (const rel of relPaths) {
    const parts = rel.split('/');
    let info;
    try {
      info = safeStat(root, parts, { t });
    } catch (e) {
      unverifiable.push({ relPath: rel, reason: 'unsafe-path', message: e.message, size: null });
      continue;
    }
    if (!info || !info.stat.isFile()) continue;
    if (info.stat.size > effectiveMaxBytes) {
      unverifiable.push({
        relPath: rel,
        reason: 'oversized',
        message: t('rom.unverifiableOversized', { file: rel, size: info.stat.size, max: effectiveMaxBytes }),
        size: info.stat.size,
      });
      continue;
    }
    try {
      const r = readFileSafe(root, parts, { maxBytes: effectiveMaxBytes, truncate: false, t });
      entries.push({
        relPath: rel,
        size: info.stat.size,
        osReadOnly: isOsReadOnly(info.stat),
        sha256: sha256Text(r.content),
      });
    } catch (e) {
      unverifiable.push({
        relPath: rel,
        reason: e.code === 'EFBIG' ? 'oversized' : 'unreadable',
        message: e.message,
        size: info.stat.size,
      });
    }
  }
  return { entries, unverifiable };
}

/**
 * Inspects `.cache/rom-baseline.json` strictly via `safeStat`.
 * Returns `null` ONLY when the baseline file does not exist yet;
 * throws on symlinks/junctions, non-regular files (e.g. directory), or unsafe paths.
 */
function inspectBaselineTarget(root, t) {
  const info = safeStat(root, [...ROM_BASELINE_PARTS], { t });
  if (!info) return null;
  if (!info.stat.isFile()) {
    throw new Error(t('rom.baselineCorrupt', { file: ROM_BASELINE_PARTS.join('/') }));
  }
  return info;
}

/**
 * Captures pre-mutation state (existence, raw bytes, OS mode) of `.cache/rom-baseline.json`.
 * Strict: returns `{ exists: false }` ONLY on ENOENT; throws on symlinks, non-files, or unreadable/oversized baseline.
 */
function captureBaselineSnapshot(root, t, { readContent = true } = {}) {
  const info = inspectBaselineTarget(root, t);
  if (!info) return { exists: false, absPath: null, prevMode: null, wasLocked: false, content: null };
  let content = null;
  if (readContent) {
    content = readFileSafe(root, [...ROM_BASELINE_PARTS], {
      maxBytes: ROM_BASELINE_MAX_BYTES,
      truncate: false,
      encoding: null,
      t,
    }).content;
  }
  return {
    exists: true,
    absPath: info.path,
    prevMode: info.stat.mode & 0o777,
    wasLocked: isOsReadOnly(info.stat),
    content,
  };
}

/**
 * Restores `.cache/rom-baseline.json` to a previously captured snapshot (exact raw content + OS mode,
 * or removes a newly created baseline if it did not exist beforehand).
 * Avoids redundant writes if on-disk content already matches the original snapshot.
 */
function restoreBaselineSnapshot(
  root,
  t,
  snapshot,
  { chmodFn = fs.chmodSync, writeFileFn = writeFileSafe, forceModeRestore = false } = {},
) {
  const baseRel = ROM_BASELINE_PARTS.join('/');
  const current = inspectBaselineTarget(root, t);
  if (snapshot.exists) {
    let needsContentRestore = !current;
    if (current && snapshot.content !== null) {
      try {
        const curBuf = readFileSafe(root, [...ROM_BASELINE_PARTS], {
          maxBytes: ROM_BASELINE_MAX_BYTES,
          truncate: false,
          encoding: null,
          t,
        }).content;
        needsContentRestore = !curBuf.equals(snapshot.content);
      } catch {
        needsContentRestore = true;
      }
    }
    if (needsContentRestore) {
      if (current && isOsReadOnly(current.stat)) chmodFn(current.path, 0o644, baseRel);
      writeFileFn(root, [...ROM_BASELINE_PARTS], snapshot.content, {
        overwrite: true,
        maxBytes: ROM_BASELINE_MAX_BYTES,
        rollback: true,
        t,
      });
    }
    const restored = inspectBaselineTarget(root, t);
    if (restored && (needsContentRestore || forceModeRestore || (restored.stat.mode & 0o777) !== snapshot.prevMode)) {
      chmodFn(restored.path, snapshot.prevMode, baseRel);
    }
  } else if (current) {
    if (isOsReadOnly(current.stat)) chmodFn(current.path, 0o644, baseRel);
    fs.rmSync(current.path, { force: true });
  }
}

/**
 * Records a local SHA-256 baseline for all locked ROM files (policies, workflows/, templates/)
 * in `.cache/rom-baseline.json` (outside `.tmp/` scratch space) with a mandatory self-integrity digest.
 * Fail-closed & transactional:
 *  - Refuses to record a partial baseline if any locked ROM file is unreadable, oversized, or unsafe.
 *  - Never ignores symlinked/invalid baseline paths.
 *  - Snapshots any existing baseline (content + OS mode) before unlocking/writing and restores it
 *    automatically if writing or re-locking fails (attaching `err.partial` if rollback itself fails).
 */
export function recordRomBaseline(
  root,
  { now = new Date(), lockBaseline = null, maxBytes = ROM_MAX_HASH_BYTES, maxEntries = ROM_MAX_ENTRIES, hooks = {} } = {},
) {
  const t = tFor(root);
  const chmodFn = hooks.chmod ?? fs.chmodSync;
  const writeFileFn = hooks.writeFile ?? writeFileSafe;
  const baseRel = ROM_BASELINE_PARTS.join('/');

  const { entries: hashed, unverifiable } = hashRomPolicies(root, t, { maxBytes, maxEntries });
  if (unverifiable.length > 0) {
    throw new Error(t('rom.baselineRefusedUnverifiable', { files: unverifiable.map((u) => `${u.relPath} (${u.reason})`).join(', ') }));
  }
  const files = Object.fromEntries(hashed.map((e) => [e.relPath, { sha256: e.sha256, size: e.size }]));
  const base = { version: ROM_BASELINE_VERSION, recordedAt: now.toISOString(), files };
  const doc = { ...base, manifestSha256: canonicalBaselineHash(base) };

  // Inspect & snapshot existing baseline strictly BEFORE any permission or file mutation.
  const snapshot = captureBaselineSnapshot(root, t, { readContent: true });
  const shouldLock = lockBaseline === null ? snapshot.wasLocked : Boolean(lockBaseline);

  let unlockedBeforeWrite = false;
  let writeAttempted = false;
  try {
    if (snapshot.exists && snapshot.wasLocked) {
      chmodFn(snapshot.absPath, 0o644, baseRel);
      unlockedBeforeWrite = true;
    }
    writeAttempted = true;
    writeFileFn(root, [...ROM_BASELINE_PARTS], JSON.stringify(doc, null, 2) + '\n', {
      overwrite: true,
      maxBytes: ROM_BASELINE_MAX_BYTES,
      t,
    });
    if (shouldLock) {
      const written = inspectBaselineTarget(root, t);
      if (written) chmodFn(written.path, 0o444, baseRel);
    }
  } catch (err) {
    if (unlockedBeforeWrite || writeAttempted) {
      try {
        restoreBaselineSnapshot(root, t, snapshot, {
          chmodFn,
          writeFileFn,
          forceModeRestore: unlockedBeforeWrite,
        });
      } catch (rbErr) {
        err.partial = {
          applied: [baseRel],
          rollbackFailed: [{ relPath: baseRel, message: rbErr.message }],
        };
      }
    }
    throw err;
  }

  return { recordedAt: doc.recordedAt, count: hashed.length, files, baselineLocked: shouldLock };
}

/**
 * Verifies all locked ROM files (policies + workflows/ + templates/) against `.cache/rom-baseline.json`
 * and inspects OS read-only bits.
 * Status is strictly:
 *   - 'tampered'    : corrupt/unsigned/unsupported baseline, modified file, or missing baseline file (verified=false, ok=false)
 *   - 'incomplete'  : unverifiable ROM files (oversized/unreadable/unsafe) OR untracked ROM files not in baseline (verified=false, ok=false)
 *   - 'no-baseline' : no baseline recorded yet and zero unverifiable ROM files (verified=false, ok=false)
 *   - 'verified'    : baseline valid and EVERY locked ROM file verified with zero tampered/missing/untracked/unverifiable files (verified=true, ok=true)
 */
export function verifyRomIntegrity(root, { maxBytes = ROM_MAX_HASH_BYTES, maxEntries = ROM_MAX_ENTRIES } = {}) {
  const t = tFor(root);
  const { entries: live, unverifiable } = hashRomPolicies(root, t, { maxBytes, maxEntries });
  let baseline = null;
  let baselinePresent = false;
  let baselineCorrupt = false;
  let baselineCorruptReason = null;
  let baselineOsReadOnly = false;

  const baseInfo = (() => {
    try {
      return safeStat(root, [...ROM_BASELINE_PARTS], { t });
    } catch {
      baselinePresent = true;
      baselineCorrupt = true;
      baselineCorruptReason = 'unsafe-baseline-path';
      return null;
    }
  })();

  if (baseInfo && baseInfo.stat.isFile()) {
    baselinePresent = true;
    baselineOsReadOnly = isOsReadOnly(baseInfo.stat);
    try {
      const raw = readFileSafe(root, [...ROM_BASELINE_PARTS], { maxBytes: 512 * 1024, truncate: false, t });
      const parsed = JSON.parse(raw.content);
      const check = validateBaselineDoc(parsed);
      if (!check.ok) {
        baselineCorrupt = true;
        baselineCorruptReason = check.reason;
      } else {
        baseline = parsed;
      }
    } catch {
      baselineCorrupt = true;
      baselineCorruptReason = 'unreadable-or-malformed';
    }
  } else if (baseInfo) {
    baselinePresent = true;
    baselineCorrupt = true;
    baselineCorruptReason = 'not-a-file';
  }

  const baselineFiles = baseline?.files ?? {};
  const liveByPath = new Map(live.map((e) => [e.relPath, e]));
  const unverifiableSet = new Set(unverifiable.map((u) => u.relPath));
  const tampered = [];
  const missingFromDisk = [];
  const untracked = [];
  const files = [];

  for (const e of live) {
    const expected = baselineFiles[e.relPath];
    let status = 'no-baseline';
    if (baselineCorrupt) {
      status = 'tampered';
    } else if (baseline) {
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

  for (const u of unverifiable) {
    files.push({
      relPath: u.relPath,
      size: u.size,
      osReadOnly: false,
      sha256: null,
      status: 'unverifiable',
      reason: u.reason,
      message: u.message,
    });
  }

  if (baseline && !baselineCorrupt) {
    for (const rel of Object.keys(baselineFiles)) {
      if (!liveByPath.has(rel) && !unverifiableSet.has(rel)) missingFromDisk.push(rel);
    }
  }

  const osLockedCount = live.filter((e) => e.osReadOnly).length;
  const osTotalCount = live.length + unverifiable.length;
  const status = baselineCorrupt || tampered.length > 0 || missingFromDisk.length > 0
    ? 'tampered'
    : unverifiable.length > 0
      ? 'incomplete'
      : !baselinePresent
        ? 'no-baseline'
        : untracked.length > 0
          ? 'incomplete'
          : 'verified';

  return {
    status,
    verified: status === 'verified',
    ok: status === 'verified',
    baselineRecorded: Boolean(baseline && !baselineCorrupt),
    baselineCorrupt,
    baselineCorruptReason,
    baselineOsReadOnly,
    baselinePath: ROM_BASELINE_PARTS.join('/'),
    recordedAt: baseline?.recordedAt ?? null,
    checkedCount: live.length,
    osLockedCount,
    osTotalCount,
    osLocked: osTotalCount > 0 && unverifiable.length === 0 && osLockedCount === osTotalCount,
    tampered,
    missingFromDisk,
    untracked,
    unverifiable,
    files,
    enforcementLayers: ['vfs-policy', 'os-readonly-opt-in', 'sha256-tamper-detection'],
    limitation: t('rom.enforcementLimitation'),
  };
}

function applyChmodWithRollback(targets, targetMode, { chmodFn = fs.chmodSync, onRollback = null } = {}) {
  const applied = [];
  try {
    for (const item of targets) {
      chmodFn(item.absPath, targetMode, item.rel);
      applied.push(item);
    }
    return applied;
  } catch (err) {
    const rollbackFailed = [];
    for (const item of [...applied].reverse()) {
      try {
        chmodFn(item.absPath, item.prevMode, item.rel);
      } catch (rbErr) {
        rollbackFailed.push({ relPath: item.rel, message: rbErr.message });
      }
    }
    if (onRollback) {
      try {
        onRollback(rollbackFailed);
      } catch (rbErr) {
        rollbackFailed.push({ relPath: ROM_BASELINE_PARTS.join('/'), message: rbErr.message });
      }
    }
    if (rollbackFailed.length) {
      err.partial = { applied: applied.map((x) => x.rel), rollbackFailed };
    }
    throw err;
  }
}

/**
 * Opt-in OS-level read-only lock (0o444 on POSIX, FILE_ATTRIBUTE_READONLY on Windows) for all locked ROM files
 * (`ROM_POLICY_FILES` + `workflows/` + `templates/`) and the baseline file itself.
 * All-or-nothing preflight:
 *  - Validates baseline path strictly (only ENOENT is ignored; symlinks/non-files abort immediately).
 *  - Completes full ROM scan and confirms zero `unverifiable` entries BEFORE mutating any file.
 *  - Captures initial baseline existence, content, and file mode before rewriting, restoring them on rollback.
 */
export function lockRomFiles(
  root,
  { recordBaseline = true, now = new Date(), maxBytes = ROM_MAX_HASH_BYTES, maxEntries = ROM_MAX_ENTRIES, hooks = {} } = {},
) {
  const t = tFor(root);
  const effectiveMaxEntries = clampRomMaxEntries(maxEntries);
  const effectiveMaxBytes = clampRomMaxBytes(maxBytes);
  const chmodFn = hooks.chmod ?? fs.chmodSync;
  const writeFileFn = hooks.writeFile ?? writeFileSafe;

  // Preflight 1: validate baseline target strictly (throws on symlink/non-file; null ONLY when absent)
  const baselineSnapshot = captureBaselineSnapshot(root, t, { readContent: recordBaseline });

  // Preflight 2: refuse before changing ANY file permission if scan is incomplete or any file is unverifiable
  const preflight = recordBaseline
    ? hashRomPolicies(root, t, { maxBytes: effectiveMaxBytes, maxEntries: effectiveMaxEntries })
    : collectRomLockedCandidates(root, t, { maxEntries: effectiveMaxEntries });
  if (preflight.unverifiable.length > 0) {
    throw new Error(t('rom.lockRefusedUnverifiable', { files: preflight.unverifiable.map((u) => `${u.relPath} (${u.reason})`).join(', ') }));
  }

  const relList = recordBaseline ? preflight.entries.map((e) => e.relPath) : preflight.relPaths;
  const targets = [];
  for (const rel of relList) {
    const info = safeStat(root, rel.split('/'), { t });
    if (!info || !info.stat.isFile()) continue;
    targets.push({ rel, absPath: info.path, prevMode: info.stat.mode & 0o777 });
  }

  // Record baseline before locking files if requested; recordRomBaseline handles its own transactional rollback
  // if writing fails, while baselineSnapshot allows lockRomFiles to roll it back if a later chmod fails.
  let baseline = null;
  let baselineModified = false;
  if (recordBaseline) {
    baseline = recordRomBaseline(root, {
      now,
      lockBaseline: false,
      maxBytes: effectiveMaxBytes,
      maxEntries: effectiveMaxEntries,
      hooks: { chmod: chmodFn, writeFile: writeFileFn },
    });
    baselineModified = true;
  }

  const baselineAfterInfo = inspectBaselineTarget(root, t);
  if (baselineAfterInfo) {
    targets.push({
      rel: ROM_BASELINE_PARTS.join('/'),
      absPath: baselineAfterInfo.path,
      // Restore ORIGINAL pre-operation mode if baseline existed, or 0644 prior to removal in onRollback
      prevMode: baselineSnapshot.exists ? baselineSnapshot.prevMode : 0o644,
      isBaseline: true,
    });
  }

  const restoreBaselineOnRollback = (rollbackFailed) => {
    if (!baselineModified) return;
    const baseRel = ROM_BASELINE_PARTS.join('/');
    try {
      restoreBaselineSnapshot(root, t, baselineSnapshot, { chmodFn, writeFileFn, forceModeRestore: true });
    } catch (rbErr) {
      rollbackFailed.push({ relPath: baseRel, message: rbErr.message });
    }
  };

  const applied = applyChmodWithRollback(targets, 0o444, { chmodFn, onRollback: restoreBaselineOnRollback });
  const locked = applied.filter((x) => !x.isBaseline).map((x) => x.rel);
  if (baseline) baseline.baselineLocked = applied.some((x) => x.isBaseline);
  return { locked, baseline };
}

/**
 * Restores owner write permission (0o644) on all locked ROM files and the baseline file after explicit confirmation.
 * All-or-nothing preflight: validates baseline path strictly (only ENOENT is ignored) and refuses partial unlock
 * if ROM scan hits `max-entries`, `max-depth`, or other unverifiable entries.
 */
export function unlockRomFiles(root, { confirm = false, maxEntries = ROM_MAX_ENTRIES, hooks = {} } = {}) {
  const t = tFor(root);
  if (confirm !== true) throw new Error(t('rom.unlockConfirmNeeded'));
  const effectiveMaxEntries = clampRomMaxEntries(maxEntries);
  const chmodFn = hooks.chmod ?? fs.chmodSync;

  // Preflight 1: validate baseline target strictly (throws on symlink/non-file; null ONLY when absent)
  const baseInfo = inspectBaselineTarget(root, t);

  // Preflight 2: confirm complete ROM scan before mutating any file permission
  const { relPaths, unverifiable } = collectRomLockedCandidates(root, t, { maxEntries: effectiveMaxEntries });
  if (unverifiable.length > 0) {
    throw new Error(t('rom.unlockRefusedUnverifiable', { files: unverifiable.map((u) => `${u.relPath} (${u.reason})`).join(', ') }));
  }

  const targets = [];
  for (const rel of relPaths) {
    const info = safeStat(root, rel.split('/'), { t });
    if (!info || !info.stat.isFile()) continue;
    targets.push({ rel, absPath: info.path, prevMode: info.stat.mode & 0o777 });
  }
  if (baseInfo) {
    targets.push({ rel: ROM_BASELINE_PARTS.join('/'), absPath: baseInfo.path, prevMode: baseInfo.stat.mode & 0o777, isBaseline: true });
  }

  const applied = applyChmodWithRollback(targets, 0o644, { chmodFn });
  return { unlocked: applied.filter((x) => !x.isBaseline).map((x) => x.rel) };
}

/** Formats explicit manual-recovery details when a ROM lock/unlock rollback fails partially (`err.partial`). */
export function formatRomPartialError(err, t = tFor()) {
  if (!err?.partial) return [];
  const lines = [`⚠ ${t('rom.partialRecoveryHint')}`];
  if (err.partial.applied?.length) lines.push(`  Applied before failure: ${err.partial.applied.join(', ')}`);
  if (err.partial.rollbackFailed?.length) {
    lines.push(`  Rollback failed: ${err.partial.rollbackFailed.map((f) => `${f.relPath} (${f.message})`).join(', ')}`);
  }
  return lines;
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
  if (integrity.baselineCorrupt) {
    warnings.push({
      level: 'error',
      layer: LAYERS.ROM,
      file: integrity.baselinePath,
      message: t('rom.baselineCorrupt', { file: integrity.baselinePath }),
    });
  }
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
  for (const rel of integrity.untracked) {
    warnings.push({
      level: 'warn',
      layer: LAYERS.ROM,
      file: rel,
      message: t('rom.untrackedWarning', { file: rel }),
    });
  }
  for (const u of integrity.unverifiable) {
    warnings.push({
      level: 'error',
      layer: LAYERS.ROM,
      file: u.relPath,
      message: t('rom.unverifiableWarning', { file: u.relPath, reason: u.reason }),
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
