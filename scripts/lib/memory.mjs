// Hub memory: Markdown notes in memory/, openable as an Obsidian vault and synchronized via GitHub.
// Only what has future value: decisions, lessons, metrics. Never secrets: every write passes the secret
// check from repo.mjs plus assignment checks ("password: ..."). Writes only inside memory/, never overwriting,
// and never through a symlink/junction (also not in intermediate folders): see safefs.mjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter, toList } from './frontmatter.mjs';
import { listFiles, slugify, toPosix } from './util.mjs';
import { secretInText } from './repo.mjs';
import { UnsafePathError, appendFileSafe, createFileExclusive, readFileSafe, relParts, safeDir, writeFileSafe } from './safefs.mjs';
import { estimateTokens } from './usage.mjs';
import { norm, stems } from './text.mjs';
import { tFor } from './i18n.mjs';

export const MEMORY_DIR = 'memory';
export const MEMORY_INDEX_PARTS = Object.freeze(['index', 'memoryindex.json']);
export const MEMORY_INDEX_FORMAT = 3;
export const MEMORY_INDEX_MAX_BYTES = 128 * 1024;
const RACY_WINDOW_NS = 2_000_000_000n; // 2s safety window against same-size rapid edits on coarse-timestamp filesystems

/** Note types and their folders (as they appear in Obsidian). */
export const TYPES = {
  decision: { folder: 'decisions', label: 'Decision' },
  lesson: { folder: 'lessons', label: 'Lesson' },
  metric: { folder: 'metrics', label: 'Metric' },
};

export const TITLE_MAX = 120;
export const BODY_MAX = 4000; // a useful note is brief: beyond, summarize
const TAG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ASSIGNED_SECRET = /\b(password|passwd|pwd|api[_-]?key|secret|token|bearer)\b\s*[:=]\s*\S{6,}/i;

/** Reason why text cannot enter memory (secret), or null. */
export function memorySecret(text, t = tFor()) {
  return secretInText(text) ?? (ASSIGNED_SECRET.test(text) ? t('memory.assignedSecret') : null);
}

export class MemoryError extends Error {}

/** Runs a filesystem operation and reports unsafe-path refusals as MemoryError (same type callers already handle). */
function guarded(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof UnsafePathError) throw new MemoryError(e.message);
    throw e;
  }
}

const yaml = (s) => JSON.stringify(String(s));

/** Checks and normalizes a new note. Throws MemoryError with a clear message. */
export function checkNote({ type, title, body, tags = [], project = '' } = {}, t = tFor()) {
  if (!TYPES[type]) throw new MemoryError(t('memory.badType', { types: Object.keys(TYPES).join(', ') }));
  const titleStr = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!titleStr) throw new MemoryError(t('memory.badTitle'));
  if (titleStr.length > TITLE_MAX) throw new MemoryError(t('memory.badTitleTooLong', { max: TITLE_MAX }));
  const b = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (!b) throw new MemoryError(t('memory.badBody'));
  if (b.length > BODY_MAX) throw new MemoryError(t('memory.badBodyTooLong', { max: BODY_MAX }));
  const raw = toList(tags).map((x) => String(x).trim()).filter(Boolean);
  const tg = raw.map((x) => slugify(x));
  const bad = raw.find((x, i) => !TAG_RE.test(tg[i]));
  if (bad !== undefined) throw new MemoryError(t('memory.badTag', { bad: bad.slice(0, 40) }));
  const p = slugify(project ?? '');
  const why = memorySecret(`${titleStr}\n${b}\n${tg.join(' ')}\n${p}`, t);
  if (why) throw new MemoryError(t('memory.secretRejected', { why }));
  return { type, title: titleStr, body: b, tags: [...new Set(tg)], project: p };
}

/** Markdown text of the note (frontmatter with JSON-quoted values). */
export function renderNote(n, date) {
  const fm = [`type: ${n.type}`, `title: ${yaml(n.title)}`, `date: ${date}`];
  if (n.tags.length) fm.push(`tags: [${n.tags.join(', ')}]`);
  if (n.project) fm.push(`project: ${n.project}`);
  return `---\n${fm.join('\n')}\n---\n\n# ${n.title}\n\n${n.body}\n`;
}

/**
 * Saves a new note in memory/<folder>/<date>-<title>.md. Never overwrites. Returns relative path.
 * `hooks` is for tests only (simulates a race between the path check and the write).
 */
export function addNote(root, raw, now = new Date(), hooks = {}) {
  const t = tFor(root);
  const n = checkNote(raw, t);
  const date = now.toISOString().slice(0, 10);
  const folder = TYPES[n.type].folder;
  const base = `${date}-${slugify(n.title).slice(0, 60) || 'note'}`;
  for (let i = 1; i < 100; i++) {
    const name = `${base}${i > 1 ? `-${i}` : ''}.md`;
    try {
      // directories are created one at a time and must be real directories; the file is created with O_EXCL|O_NOFOLLOW
      guarded(() => createFileExclusive(root, [MEMORY_DIR, folder, name], renderNote(n, date), { hooks, t }));
      return `${MEMORY_DIR}/${folder}/${name}`;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw new MemoryError(t('memory.tooManyNotesSameDay'));
}

/**
 * Path components of an existing note inside memory/ ([ 'memory', 'lessons', 'x.md' ]): no "..", no absolute
 * paths, .md only. Symlinks (also in intermediate folders) are refused later, when the file is opened.
 */
function notePath(rel, t) {
  let parts;
  try {
    parts = relParts(rel, t);
  } catch {
    throw new MemoryError(t('memory.badAppendPath'));
  }
  if (parts[0] !== MEMORY_DIR || parts.length < 2 || !parts.at(-1).endsWith('.md')) throw new MemoryError(t('memory.badAppendPath'));
  return parts;
}

/** Appends a dated line at the bottom, without touching the rest. Never follows symlinks. */
export function appendNote(root, rel, text, now = new Date(), hooks = {}) {
  const t = tFor(root);
  const parts = notePath(rel, t);
  const textStr = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!textStr) throw new MemoryError(t('memory.badAppendText'));
  const why = memorySecret(textStr, t);
  if (why) throw new MemoryError(t('memory.secretRejectedAppend', { why }));
  try {
    guarded(() =>
      appendFileSafe(
        root,
        parts,
        (current) => {
          if (current.length + textStr.length > BODY_MAX * 2) throw new MemoryError(t('memory.badAppendTooLong'));
          const head = current.includes('\n## Updates\n') ? '' : '\n## Updates\n';
          return `${current.endsWith('\n') ? '' : '\n'}${head}\n- ${now.toISOString().slice(0, 10)}: ${textStr.replace(/\n+/g, ' ')}\n`;
        },
        { hooks, t },
      ),
    );
  } catch (e) {
    if (e.code === 'ENOENT') throw new MemoryError(t('memory.noteNotFound', { rel }));
    throw e;
  }
  return parts.join('/');
}

/** All readable notes: {file, type, title, date, tags, project, body}. Invalid notes are reported separately. */
export function readNotes(root) {
  const t = tFor(root);
  const dir = path.join(root, MEMORY_DIR);
  if (!fs.existsSync(dir)) return { notes: [], problems: [] };
  const notes = [];
  const problems = [];
  // memory/ itself must be a real folder: a link to somewhere else would pull outside files into the search
  try {
    safeDir(root, [MEMORY_DIR], { t });
  } catch {
    return { notes, problems: [{ level: 'error', file: MEMORY_DIR, message: t('memory.problemUnsafeDir') }] };
  }
  for (const rel of listFiles(dir, { maxDepth: 4, maxFiles: 5000 }).filter((f) => f.endsWith('.md') && !f.startsWith('.obsidian/'))) {
    const file = `${MEMORY_DIR}/${rel}`;
    let text;
    try {
      text = fs.readFileSync(path.join(dir, rel), 'utf8');
    } catch {
      continue;
    }
    if (rel === 'README.md') continue;
    const { data, body, error } = parseFrontmatter(text);
    const why = memorySecret(text, t);
    if (why) problems.push({ level: 'error', file, message: t('memory.problemSecret', { file, why }) });
    if (error || !TYPES[data.type] || !data.title) {
      problems.push({ level: 'warn', file, message: t('memory.problemMissingFields', { file, types: Object.keys(TYPES).join(', ') }) });
      continue;
    }
    notes.push({ file, type: data.type, title: String(data.title), date: data.date ? String(data.date) : null, tags: toList(data.tags).map(String), project: data.project ? String(data.project) : null, body: body.trim() });
  }
  return { notes, problems };
}

/**
 * Targeted search: title and tags are weighted more than body text; returns an excerpt rather than the full note.
 * @returns {{file, type, title, date, tags, project, score, excerpt}[]}
 */
export function searchMemory(notes, query, { type, tag, project, limit = 5 } = {}) {
  const q = [...new Set(stems(query))];
  const out = [];
  for (const n of notes) {
    if (type && n.type !== type) continue;
    if (tag && !n.tags.includes(tag)) continue;
    if (project && n.project !== project) continue;
    const title = new Set(stems(n.title));
    const tags = new Set(stems(n.tags.join(' ')));
    const body = new Set(stems(n.body));
    let score = 0;
    for (const s of q) score += (title.has(s) ? 3 : 0) + (tags.has(s) ? 2 : 0) + (body.has(s) ? 1 : 0);
    if (q.length > 1 && norm(n.body).includes(norm(query))) score += 2;
    if (!q.length || score > 0) out.push({ ...n, score, excerpt: excerpt(n.body, q) });
  }
  return out
    .sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)))
    .slice(0, limit)
    .map(({ body, ...rest }) => rest);
}

/** Lines containing searched terms (up to 3), or the start of the note. */
function excerpt(body, q) {
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('# '));
  const hits = lines.filter((l) => stems(l).some((s) => q.includes(s)));
  return (hits.length ? hits : lines).slice(0, 3).join(' · ').slice(0, 400);
}

/** Compact summary (first non-heading lines, up to 240 chars) for the lightweight SSD metadata index. */
function compactSummary(body) {
  const lines = String(body ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('# '));
  return lines.slice(0, 3).join(' · ').slice(0, 240);
}

/**
 * Lightweight incremental SSD metadata index (`index/memoryindex.json`, Git-ignored via `index/*.json`).
 * Hybrid cache invalidation:
 *  - Tracks nanosecond `mtimeNs`, `ctimeNs`, inode (`ino`), byte `size`, and content `sha256`.
 *  - Steady-state unchanged notes older than the 2s racy window are reused with ZERO disk reads.
 *  - Racily fresh notes (modified/indexed within 2s, where same-size edits could share a timestamp tick)
 *    are verified by SHA-256 so same-size rapid edits never serve stale metadata.
 *  - Fail-closed on oversized notes (> `maxBytes`, default 128 KB): refuses partial indexing so a secret
 *    beyond the byte cap can never bypass `memorySecret()`, recording an explicit error in `problems`.
 *  - Never stores full note bodies or summary/keywords from files flagged by `memorySecret()`.
 */
export function ensureMemoryIndex(root, { force = false, nowMs = Date.now(), maxBytes = MEMORY_INDEX_MAX_BYTES } = {}) {
  const t = tFor(root);
  const dir = path.join(root, MEMORY_DIR);
  if (!fs.existsSync(dir)) {
    return { entries: [], problems: [], stats: { total: 0, reused: 0, parsed: 0, hashVerified: 0, unreadable: 0, oversized: 0, indexWritten: false } };
  }

  try {
    safeDir(root, [MEMORY_DIR], { t });
  } catch {
    return {
      entries: [],
      problems: [{ level: 'error', file: MEMORY_DIR, message: t('memory.problemUnsafeDir') }],
      stats: { total: 0, reused: 0, parsed: 0, hashVerified: 0, unreadable: 0, oversized: 0, indexWritten: false },
    };
  }

  let prevDoc = null;
  if (!force) {
    try {
      const raw = readFileSafe(root, [...MEMORY_INDEX_PARTS], { maxBytes: 2 * 1024 * 1024, truncate: false, t });
      const parsed = JSON.parse(raw.content);
      if (parsed?.format === MEMORY_INDEX_FORMAT && parsed.entries && typeof parsed.entries === 'object') prevDoc = parsed;
    } catch {
      prevDoc = null;
    }
  }
  const prevEntries = prevDoc?.entries ?? {};
  const nowNs = BigInt(Math.round(nowMs)) * 1_000_000n;
  let prevIndexedAtNs = 0n;
  try {
    if (prevDoc?.indexedAtNs) prevIndexedAtNs = BigInt(prevDoc.indexedAtNs);
  } catch {
    prevIndexedAtNs = 0n;
  }

  const files = listFiles(dir, { maxDepth: 4, maxFiles: 5000 }).filter(
    (f) => f.endsWith('.md') && !f.startsWith('.obsidian/') && f !== 'README.md',
  );
  const nextMap = {};
  const entries = [];
  const problems = [];
  let reused = 0;
  let parsed = 0;
  let hashVerified = 0;
  let unreadable = 0;
  let oversized = 0;
  let changed = !prevDoc;

  for (const rel of files) {
    const file = `${MEMORY_DIR}/${rel}`;
    const full = path.join(dir, rel);
    let st;
    try {
      st = fs.lstatSync(full, { bigint: true });
      if (st.isSymbolicLink() || !st.isFile()) continue;
    } catch {
      unreadable++;
      problems.push({ level: 'warn', file, message: t('memory.problemUnreadable', { file }) });
      continue;
    }
    const mtimeNs = String(st.mtimeNs);
    const ctimeNs = String(st.ctimeNs);
    const ino = String(st.ino);
    const size = Number(st.size);
    const mtimeMs = Number(st.mtimeNs / 1_000_000n);
    const prev = prevEntries[file];

    // Fail-closed: refuse partial indexing of notes exceeding maxBytes (prevents uninspected secret tails)
    if (size > maxBytes) {
      oversized++;
      const prob = { level: 'error', file, message: t('memory.problemTooLarge', { file, size, max: maxBytes }) };
      problems.push(prob);
      const rec = { file, valid: false, oversized: true, size, mtimeMs, mtimeNs, ctimeNs, ino, problems: [prob] };
      if (!prev || !prev.oversized || prev.size !== size || prev.mtimeNs !== mtimeNs) changed = true;
      nextMap[file] = rec;
      continue;
    }

    const statMatches =
      !force &&
      Boolean(prev) &&
      !prev.oversized &&
      prev.mtimeNs === mtimeNs &&
      prev.ctimeNs === ctimeNs &&
      prev.ino === ino &&
      prev.size === size &&
      typeof prev.sha256 === 'string';

    const isRacilyFresh =
      prevIndexedAtNs === 0n ||
      prevIndexedAtNs - st.mtimeNs < RACY_WINDOW_NS ||
      nowNs - st.mtimeNs < RACY_WINDOW_NS;

    if (statMatches && !isRacilyFresh) {
      reused++;
      nextMap[file] = prev;
      if (Array.isArray(prev.problems)) problems.push(...prev.problems);
      if (prev.valid) entries.push(prev);
      continue;
    }

    let readRes;
    try {
      readRes = readFileSafe(root, [MEMORY_DIR, ...rel.split('/')], { maxBytes, truncate: false, t });
    } catch (e) {
      changed = true;
      if (e.code === 'EFBIG') {
        oversized++;
        const prob = { level: 'error', file, message: t('memory.problemTooLarge', { file, size, max: maxBytes }) };
        problems.push(prob);
        nextMap[file] = { file, valid: false, oversized: true, size, mtimeMs, mtimeNs, ctimeNs, ino, problems: [prob] };
      } else {
        unreadable++;
        problems.push({ level: 'warn', file, message: t('memory.problemUnreadable', { file }) });
      }
      continue;
    }
    if (readRes.truncated) {
      oversized++;
      changed = true;
      const prob = { level: 'error', file, message: t('memory.problemTooLarge', { file, size: readRes.size, max: maxBytes }) };
      problems.push(prob);
      nextMap[file] = { file, valid: false, oversized: true, size: readRes.size, mtimeMs, mtimeNs, ctimeNs, ino, problems: [prob] };
      continue;
    }
    const text = readRes.content;

    const sha256 = crypto.createHash('sha256').update(text, 'utf8').digest('hex');

    if (statMatches && prev.sha256 === sha256) {
      // Racily fresh file verified byte-identical by SHA-256: keep parsed metadata without reparsing
      hashVerified++;
      reused++;
      nextMap[file] = prev;
      if (Array.isArray(prev.problems)) problems.push(...prev.problems);
      if (prev.valid) entries.push(prev);
      continue;
    }

    changed = true;
    parsed++;

    const fileProblems = [];
    const { data, body, error } = parseFrontmatter(text);
    const why = memorySecret(text, t);
    if (why) fileProblems.push({ level: 'error', file, message: t('memory.problemSecret', { file, why }) });
    if (error || !TYPES[data.type] || !data.title) {
      fileProblems.push({ level: 'warn', file, message: t('memory.problemMissingFields', { file, types: Object.keys(TYPES).join(', ') }) });
      const rec = { file, valid: false, size, mtimeMs, mtimeNs, ctimeNs, ino, sha256, problems: fileProblems };
      nextMap[file] = rec;
      problems.push(...fileProblems);
      continue;
    }

    const title = String(data.title);
    const tags = toList(data.tags).map(String);
    const project = data.project ? String(data.project) : null;
    const cleanBody = body.trim();
    const titleTagStems = new Set([...stems(title), ...stems(tags.join(' '))]);
    // Never cache summary or body keywords from a file flagged as containing a secret
    const keywords = why ? [] : [...new Set(stems(cleanBody).filter((s) => !titleTagStems.has(s)))].slice(0, 48);
    const rec = {
      file,
      valid: true,
      type: data.type,
      title,
      date: data.date ? String(data.date) : null,
      tags,
      project,
      summary: why ? '' : compactSummary(cleanBody),
      keywords,
      size,
      mtimeMs,
      mtimeNs,
      ctimeNs,
      ino,
      sha256,
      bodyChars: cleanBody.length,
      estimatedTokens: estimateTokens(cleanBody.length + title.length),
      ...(fileProblems.length ? { problems: fileProblems } : {}),
    };
    nextMap[file] = rec;
    if (fileProblems.length) problems.push(...fileProblems);
    entries.push(rec);
  }

  // Detect deleted or renamed files removed since previous index build
  if (!changed) {
    const prevKeys = Object.keys(prevEntries);
    const nextKeys = Object.keys(nextMap);
    if (prevKeys.length !== nextKeys.length || prevKeys.some((k) => !Object.prototype.hasOwnProperty.call(nextMap, k))) {
      changed = true;
    }
  }

  let indexWritten = false;
  if (changed) {
    try {
      const doc = {
        format: MEMORY_INDEX_FORMAT,
        updatedAt: new Date(nowMs).toISOString(),
        indexedAtNs: String(nowNs),
        entries: nextMap,
      };
      writeFileSafe(root, [...MEMORY_INDEX_PARTS], JSON.stringify(doc, null, 2) + '\n', { overwrite: true, maxBytes: 2 * 1024 * 1024, t });
      indexWritten = true;
    } catch {
      /* read-only or restricted root: in-memory metadata still returned cleanly */
    }
  }

  return { entries, problems, stats: { total: entries.length, reused, parsed, hashVerified, unreadable, oversized, indexWritten } };
}

/**
 * Metadata-only search over `ensureMemoryIndex()` entries — zero full Markdown file reads on disk.
 * Mirrors `searchMemory()` weighting (title: 3, tags: 2, keywords: 1, phrase in summary: +2).
 */
export function searchMemoryIndex(entries, query, { type, tag, project, limit = 5 } = {}) {
  const q = [...new Set(stems(query))];
  const qNorm = norm(query);
  const out = [];
  for (const n of entries) {
    if (type && n.type !== type) continue;
    if (tag && !(n.tags ?? []).includes(tag)) continue;
    if (project && n.project !== project) continue;
    const titleSet = new Set(stems(n.title));
    const tagSet = new Set(stems((n.tags ?? []).join(' ')));
    const kwSet = new Set(n.keywords ?? []);
    let score = 0;
    for (const s of q) score += (titleSet.has(s) ? 3 : 0) + (tagSet.has(s) ? 2 : 0) + (kwSet.has(s) ? 1 : 0);
    if (q.length > 1 && qNorm && norm(`${n.title} ${n.summary ?? ''}`).includes(qNorm)) score += 2;
    if (!q.length || score > 0) {
      out.push({
        file: n.file,
        type: n.type,
        title: n.title,
        date: n.date,
        tags: n.tags ?? [],
        project: n.project ?? null,
        score,
        summary: n.summary ?? '',
        size: n.size ?? 0,
        estimatedTokens: n.estimatedTokens ?? estimateTokens((n.bodyChars ?? 0) + n.title.length),
      });
    }
  }
  return out
    .sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)))
    .slice(0, limit);
}
