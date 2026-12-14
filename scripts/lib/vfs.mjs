// Unix-style Virtual Filesystem interface over AI-Hub knowledge: ls, cat, grep, find, write, append, tree.
// Maps conceptual namespaces (/context/* and /memory/*) directly onto existing hub sources of truth
// without duplicating files or registries. Enforces path containment, symlink/junction protection (safefs.mjs),
// size caps, secret scanning, and ROM/RAM/SSD permissions (permissions.mjs). Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ensureIndex } from './scan.mjs';
import { readSettings } from './settings.mjs';
import { MEMORY_DIR, MemoryError, TYPES, addNote, appendNote, ensureMemoryIndex, memorySecret } from './memory.mjs';
import {
  RAM_META_FILE,
  RAM_PARTS,
  RAM_REL_DIR,
  RAM_TELEMETRY_FILE,
  RamError,
  appendRamEntry,
  assertRamSessionAccess,
  listRamSessions,
  writeRamEntry,
} from './ram.mjs';
import { loadModelConfig } from './model-config.mjs';
import { loadProviders } from './providers.mjs';
import {
  LAYERS,
  PermissionError,
  ROM_CONFIG_FILES,
  ROM_POLICY_FILES,
  assertPermission,
  classifyHubPath,
  effectiveAccess,
} from './permissions.mjs';
import {
  DEFAULT_MAX_BYTES,
  UnsafePathError,
  createFileExclusive,
  readFileSafe,
  safeStat,
} from './safefs.mjs';
import { estimateTokens } from './usage.mjs';
import { parseFrontmatter } from './frontmatter.mjs';
import { tFor } from './i18n.mjs';

export const VFS_MAX_READ_BYTES = DEFAULT_MAX_BYTES;
export const VFS_MAX_WRITE_BYTES = 256 * 1024;
export const VFS_MAX_GREP_FILES = 250;
export const VFS_MAX_GREP_BYTES = 4 * 1024 * 1024;
const TEXT_EXT_RE = /\.(md|markdown|txt|json|ya?ml|toml|mjs|cjs|js|ts|py|sh|cmd|css|html|csv|xml|jsonl|log)$/i;
const BINARY_SKIP_RE = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|zip|tar|gz|exe|dmg|app|bin|wasm|node)$/i;

export class VfsError extends Error {
  constructor(message, code = 'EINVAL') {
    super(message);
    this.name = 'VfsError';
    this.code = code;
  }
}

/** Curated virtual filename → hub-relative path maps for ROM mounts. */
const ROM_POLICY_MAP = Object.freeze(
  Object.fromEntries(
    ROM_POLICY_FILES.map((rel) => [rel.startsWith('docs/') ? rel.slice('docs/'.length) : rel, rel]),
  ),
);
const ROM_CONFIG_MAP = Object.freeze(
  Object.fromEntries(ROM_CONFIG_FILES.map((rel) => [path.basename(rel), rel])),
);

/**
 * Normalizes a virtual filesystem path to canonical POSIX form ('/' or '/a/b/c').
 * Rejects '..', NUL bytes, Windows drive letters, UNC paths, and invalid escapes.
 */
export function normalizeVPath(raw, t = tFor()) {
  if (raw === undefined || raw === null || raw === '' || raw === '/') return '/';
  const s = String(raw).trim();
  if (!s || s === '/') return '/';
  if (s.includes('\0') || /^[A-Za-z]:/.test(s) || /^\\\\/.test(s) || s.includes('\\')) {
    throw new VfsError(t('vfs.badPath', { path: s.slice(0, 80) }), 'EINVAL');
  }
  const segs = s.split('/').filter((p) => p && p !== '.');
  if (segs.some((p) => p === '..')) {
    throw new VfsError(t('vfs.traversal', { path: s.slice(0, 80) }), 'EACCES');
  }
  return segs.length ? `/${segs.join('/')}` : '/';
}

/** Canonicalizes virtual aliases (/context/system → /memory/rom, /context/memory → /memory). */
function canonicalMountPath(vpath) {
  if (vpath === '/context/system' || vpath.startsWith('/context/system/')) {
    return `/memory/rom${vpath.slice('/context/system'.length)}`;
  }
  if (vpath === '/context/memory' || vpath.startsWith('/context/memory/')) {
    return `/memory${vpath.slice('/context/memory'.length)}`;
  }
  return vpath;
}

function buildToolsRuntimeDoc(root, settings) {
  const providers = loadProviders(root);
  const models = loadModelConfig(root);
  return JSON.stringify(
    {
      modelAssignmentMode: models.mode,
      defaultPolicy: models.default,
      agentOverridesCount: Object.keys(models.agents).length,
      providers: Object.fromEntries(
        Object.entries(providers).map(([id, p]) => [
          id,
          {
            name: p.name,
            enabled: Boolean(settings[`providers.${id}`]),
            agentFormat: p.agentFormat,
            models: p.models,
            efforts: p.efforts,
            tiers: p.tiers,
            effortMap: p.effortMap,
          },
        ]),
      ),
    },
    null,
    2,
  ) + '\n';
}

function projectBuckets(root) {
  const { entries: notes } = ensureMemoryIndex(root);
  const map = new Map();
  for (const n of notes) {
    const key = n.project || 'general';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({
      name: path.basename(n.file),
      vpath: `/context/projects/${key}/${path.basename(n.file)}`,
      targetVpath: `/memory/ssd/${n.file.replace(new RegExp(`^${MEMORY_DIR}/`), '')}`,
      relPath: n.file,
      type: 'file',
      layer: LAYERS.SSD,
      noteType: n.type,
      title: n.title,
      tags: n.tags ?? [],
      project: key,
    });
  }
  return map;
}

/**
 * Resolves any virtual path into a descriptor describing its mount, underlying hub-relative path (if physical),
 * memory layer, protection category, and effective access permissions.
 */
export function resolveVPath(root, rawVpath, { actor = 'agent', settings = null } = {}) {
  const t = tFor(root);
  const s = settings ?? readSettings(root);
  const vpath = normalizeVPath(rawVpath, t);
  const canon = canonicalMountPath(vpath);
  const parts = canon === '/' ? [] : canon.slice(1).split('/');

  // Virtual directories
  if (canon === '/') {
    return { vpath, canon, kind: 'virtual-dir', type: 'dir', layer: LAYERS.ROM, protection: 'locked', access: 'ro', mountWritable: false, children: ['context', 'memory'] };
  }
  if (canon === '/context') {
    return {
      vpath,
      canon,
      kind: 'virtual-dir',
      type: 'dir',
      layer: LAYERS.ROM,
      protection: 'locked',
      access: 'ro',
      mountWritable: false,
      children: ['system', 'skills', 'agents', 'workflows', 'memory', 'projects', 'tools'],
    };
  }
  if (canon === '/memory') {
    return { vpath, canon, kind: 'virtual-dir', type: 'dir', layer: LAYERS.ROM, protection: 'locked', access: 'ro', mountWritable: false, children: ['rom', 'ram', 'ssd'] };
  }
  if (canon === '/memory/rom') {
    return { vpath, canon, kind: 'virtual-dir', type: 'dir', layer: LAYERS.ROM, protection: 'locked', access: 'ro', mountWritable: false, children: ['policies', 'config', 'workflows', 'templates'] };
  }

  // Curated ROM file maps: /memory/rom/policies[/<file>] and /memory/rom/config[/<file>]
  if (parts[0] === 'memory' && parts[1] === 'rom' && (parts[2] === 'policies' || parts[2] === 'config')) {
    const isPolicy = parts[2] === 'policies';
    const fileMap = isPolicy ? ROM_POLICY_MAP : ROM_CONFIG_MAP;
    if (parts.length === 3) {
      return {
        vpath,
        canon,
        kind: 'curated-dir',
        type: 'dir',
        layer: LAYERS.ROM,
        protection: isPolicy ? 'locked' : 'config',
        access: 'ro',
        mountWritable: false,
        fileMap,
      };
    }
    if (parts.length === 4 && Object.prototype.hasOwnProperty.call(fileMap, parts[3])) {
      const relPath = fileMap[parts[3]];
      const meta = classifyHubPath(relPath);
      return {
        vpath,
        canon,
        kind: 'physical',
        relPath,
        relParts: relPath.split('/'),
        ...meta,
        mountWritable: false,
        access: effectiveAccess(meta, s, { actor, mountWritable: false }),
      };
    }
    return {
      vpath,
      canon,
      kind: 'missing',
      relPath: null,
      layer: LAYERS.ROM,
      protection: isPolicy ? 'locked' : 'config',
      mountWritable: false,
      access: 'ro',
    };
  }

  // Virtual /context/tools mount
  if (parts[0] === 'context' && parts[1] === 'tools') {
    const toolsMap = { 'providers.json': 'providers.json', 'dependencies.json': 'dependencies.json' };
    if (parts.length === 2) {
      return {
        vpath,
        canon,
        kind: 'tools-dir',
        type: 'dir',
        layer: LAYERS.ROM,
        protection: 'config',
        access: 'ro',
        mountWritable: false,
        fileMap: toolsMap,
        virtualFiles: ['runtime-summary.json'],
      };
    }
    if (parts.length === 3 && parts[2] === 'runtime-summary.json') {
      return {
        vpath,
        canon,
        kind: 'virtual-file',
        type: 'file',
        layer: LAYERS.ROM,
        protection: 'config',
        access: 'ro',
        mountWritable: false,
        contentFn: () => buildToolsRuntimeDoc(root, s),
      };
    }
    if (parts.length === 3 && Object.prototype.hasOwnProperty.call(toolsMap, parts[2])) {
      const relPath = toolsMap[parts[2]];
      const meta = classifyHubPath(relPath);
      return {
        vpath,
        canon,
        kind: 'physical',
        relPath,
        relParts: [relPath],
        ...meta,
        mountWritable: false,
        access: effectiveAccess(meta, s, { actor, mountWritable: false }),
      };
    }
    return { vpath, canon, kind: 'missing', layer: LAYERS.ROM, protection: 'config', access: 'ro', mountWritable: false };
  }

  // Virtual /context/projects mount (grouped view over SSD memory projects)
  if (parts[0] === 'context' && parts[1] === 'projects') {
    const buckets = projectBuckets(root);
    if (parts.length === 2) {
      return {
        vpath,
        canon,
        kind: 'projects-root',
        type: 'dir',
        layer: LAYERS.SSD,
        protection: 'writable',
        access: 'ro',
        mountWritable: false,
        buckets,
      };
    }
    const proj = parts[2];
    const items = buckets.get(proj);
    if (!items) return { vpath, canon, kind: 'missing', layer: LAYERS.SSD, protection: 'writable', access: 'ro', mountWritable: false };
    if (parts.length === 3) {
      return {
        vpath,
        canon,
        kind: 'project-dir',
        type: 'dir',
        layer: LAYERS.SSD,
        protection: 'writable',
        access: 'ro',
        mountWritable: false,
        project: proj,
        items,
      };
    }
    if (parts.length === 4) {
      const hit = items.find((x) => x.name === parts[3]);
      if (hit) {
        const meta = classifyHubPath(hit.relPath);
        return {
          vpath,
          canon,
          kind: 'physical',
          relPath: hit.relPath,
          relParts: hit.relPath.split('/'),
          ...meta,
          mountWritable: false,
          access: effectiveAccess(meta, s, { actor, mountWritable: false }),
        };
      }
    }
    return { vpath, canon, kind: 'missing', layer: LAYERS.SSD, protection: 'writable', access: 'ro', mountWritable: false };
  }

  // Physical prefix mounts
  const MOUNTS = [
    { prefix: '/memory/ram', baseParts: RAM_PARTS, writable: true, defaultLayer: LAYERS.RAM },
    { prefix: '/memory/ssd', baseParts: [MEMORY_DIR], writable: true, defaultLayer: LAYERS.SSD },
    { prefix: '/memory/rom/workflows', baseParts: ['workflows'], writable: false, defaultLayer: LAYERS.ROM },
    { prefix: '/memory/rom/templates', baseParts: ['templates'], writable: false, defaultLayer: LAYERS.ROM },
    { prefix: '/context/skills', baseParts: ['skills'], writable: false, defaultLayer: LAYERS.SSD },
    { prefix: '/context/agents', baseParts: ['agents'], writable: false, defaultLayer: LAYERS.SSD },
    { prefix: '/context/workflows', baseParts: ['workflows'], writable: false, defaultLayer: LAYERS.ROM },
  ];

  for (const m of MOUNTS) {
    if (canon === m.prefix || canon.startsWith(`${m.prefix}/`)) {
      const tail = canon === m.prefix ? [] : canon.slice(m.prefix.length + 1).split('/');
      const rp = [...m.baseParts, ...tail];
      const relPath = rp.join('/');
      const meta = classifyHubPath(relPath);
      return {
        vpath,
        canon,
        kind: 'physical',
        mountPrefix: m.prefix,
        tail,
        relPath,
        relParts: rp,
        ...meta,
        mountWritable: m.writable,
        access: effectiveAccess(meta, s, { actor, mountWritable: m.writable }),
      };
    }
  }

  return { vpath, canon, kind: 'missing', layer: LAYERS.ROM, protection: 'locked', access: 'ro', mountWritable: false };
}

function guardedStat(root, rp, t) {
  try {
    return safeStat(root, rp, { t });
  } catch (e) {
    if (e instanceof UnsafePathError) throw new VfsError(e.message, 'EACCES');
    throw e;
  }
}

function guardedRamAccess(root, sessionId, opts) {
  try {
    return assertRamSessionAccess(root, sessionId, opts);
  } catch (e) {
    if (e instanceof UnsafePathError) throw new VfsError(e.message, 'EACCES');
    throw e;
  }
}

function makeDirEntry(vpath, name, extra = {}) {
  return {
    name,
    vpath,
    type: 'dir',
    layer: extra.layer ?? LAYERS.ROM,
    protection: extra.protection ?? 'locked',
    access: extra.access ?? 'ro',
    ...(extra.summary ? { summary: extra.summary } : {}),
  };
}

/**
 * `ls`: lists resources and directories at a virtual path with compact metadata.
 */
export function ls(root, rawVpath = '/', { actor = 'agent', agent = null, recursive = false, depth = 1 } = {}) {
  const t = tFor(root);
  const settings = readSettings(root);
  const resolved = resolveVPath(root, rawVpath, { actor, settings });
  const entries = [];

  if (resolved.kind === 'missing') {
    throw new VfsError(t('vfs.notFound', { path: resolved.vpath }), 'ENOENT');
  }
  if (resolved.mountPrefix === '/memory/ram' && resolved.tail.length >= 1) {
    guardedRamAccess(root, resolved.tail[0], { actor, agent, t });
  }

  if (resolved.kind === 'virtual-dir') {
    for (const child of resolved.children) {
      const childPath = resolved.vpath === '/' ? `/${child}` : `${resolved.vpath}/${child}`;
      const sub = resolveVPath(root, childPath, { actor, settings });
      entries.push(makeDirEntry(childPath, child, { layer: sub.layer, protection: sub.protection, access: sub.access }));
    }
  } else if (resolved.kind === 'curated-dir' || resolved.kind === 'tools-dir') {
    for (const [name, rel] of Object.entries(resolved.fileMap)) {
      const info = guardedStat(root, rel.split('/'), t);
      if (!info || !info.stat.isFile()) continue;
      const childPath = `${resolved.vpath}/${name}`;
      const meta = classifyHubPath(rel);
      entries.push({
        name,
        vpath: childPath,
        relPath: rel,
        type: 'file',
        layer: meta.layer,
        protection: meta.protection,
        access: effectiveAccess(meta, settings, { actor, mountWritable: false }),
        size: info.stat.size,
        tokensEstimate: estimateTokens(info.stat.size),
        mtimeMs: Math.round(info.stat.mtimeMs),
      });
    }
    for (const vname of resolved.virtualFiles ?? []) {
      const childPath = `${resolved.vpath}/${vname}`;
      const content = buildToolsRuntimeDoc(root, settings);
      entries.push({
        name: vname,
        vpath: childPath,
        relPath: null,
        type: 'file',
        virtual: true,
        layer: LAYERS.ROM,
        protection: 'config',
        access: 'ro',
        size: Buffer.byteLength(content, 'utf8'),
        tokensEstimate: estimateTokens(content.length),
      });
    }
  } else if (resolved.kind === 'projects-root') {
    for (const [proj, items] of [...resolved.buckets.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      entries.push(makeDirEntry(`${resolved.vpath}/${proj}`, proj, { layer: LAYERS.SSD, protection: 'writable', access: 'ro', summary: `${items.length} notes` }));
    }
  } else if (resolved.kind === 'project-dir') {
    for (const item of resolved.items) {
      const info = guardedStat(root, item.relPath.split('/'), t);
      if (!info) continue;
      entries.push({
        name: item.name,
        vpath: item.vpath,
        targetVpath: item.targetVpath,
        relPath: item.relPath,
        type: 'file',
        layer: LAYERS.SSD,
        protection: 'writable',
        access: 'ro',
        size: info.stat.size,
        tokensEstimate: estimateTokens(info.stat.size),
        title: item.title,
        tags: item.tags,
        noteType: item.noteType,
      });
    }
  } else if (resolved.kind === 'virtual-file') {
    const content = resolved.contentFn();
    entries.push({
      name: path.posix.basename(resolved.vpath),
      vpath: resolved.vpath,
      type: 'file',
      virtual: true,
      layer: resolved.layer,
      protection: resolved.protection,
      access: resolved.access,
      size: Buffer.byteLength(content, 'utf8'),
      tokensEstimate: estimateTokens(content.length),
    });
  } else if (resolved.kind === 'physical') {
    const info = guardedStat(root, resolved.relParts, t);
    if (!info) {
      // Empty RAM or SSD root returns empty directory list rather than failing when not yet created
      if (resolved.canon === '/memory/ram' || resolved.canon === '/memory/ssd') {
        return { vpath: resolved.vpath, layer: resolved.layer, access: resolved.access, entries: [] };
      }
      throw new VfsError(t('vfs.notFound', { path: resolved.vpath }), 'ENOENT');
    }
    if (info.stat.isFile()) {
      entries.push({
        name: path.posix.basename(resolved.vpath),
        vpath: resolved.vpath,
        relPath: resolved.relPath,
        type: 'file',
        layer: resolved.layer,
        protection: resolved.protection,
        access: resolved.access,
        size: info.stat.size,
        tokensEstimate: estimateTokens(info.stat.size),
        mtimeMs: Math.round(info.stat.mtimeMs),
      });
    } else if (info.stat.isDirectory()) {
      const dirents = fs.readdirSync(info.path, { withFileTypes: true });
      for (const ent of dirents) {
        if (ent.isSymbolicLink()) continue; // never expose or traverse symlinks
        if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === '.obsidian' || ent.name === '.DS_Store' || ent.name === 'Thumbs.db') continue;
        if (resolved.layer === LAYERS.RAM && (ent.name === RAM_META_FILE || ent.name === RAM_TELEMETRY_FILE || ent.name.startsWith('.'))) continue;
        // Enforce per-session privacy when listing /memory/ram root
        let ramMeta = null;
        if (resolved.mountPrefix === '/memory/ram' && resolved.tail.length === 0 && ent.isDirectory()) {
          try {
            ramMeta = guardedRamAccess(root, ent.name, { actor, agent, t });
          } catch (e) {
            if (e instanceof PermissionError || e instanceof VfsError) continue;
            throw e;
          }
        }
        const childVpath = `${resolved.vpath}/${ent.name}`;
        const childRel = `${resolved.relPath}/${ent.name}`;
        const childMeta = classifyHubPath(childRel);
        const childAccess = effectiveAccess(childMeta, settings, { actor, mountWritable: resolved.mountWritable });
        if (ent.isDirectory()) {
          entries.push({
            name: ent.name,
            vpath: childVpath,
            relPath: childRel,
            type: 'dir',
            layer: childMeta.layer,
            protection: childMeta.protection,
            access: childAccess,
            ...(ramMeta ? { visibility: ramMeta.visibility ?? 'shared', ownerAgent: ramMeta.ownerAgent || ramMeta.agent || '' } : {}),
          });
        } else if (ent.isFile()) {
          let st;
          try {
            st = fs.lstatSync(path.join(info.path, ent.name));
            if (st.isSymbolicLink() || !st.isFile()) continue;
          } catch {
            continue;
          }
          entries.push({
            name: ent.name,
            vpath: childVpath,
            relPath: childRel,
            type: 'file',
            layer: childMeta.layer,
            protection: childMeta.protection,
            access: childAccess,
            size: st.size,
            tokensEstimate: estimateTokens(st.size),
            mtimeMs: Math.round(st.mtimeMs),
          });
        }
      }
      entries.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name));
    }
  }

  if (recursive && depth > 1) {
    const expanded = [];
    for (const e of entries) {
      expanded.push(e);
      if (e.type === 'dir') {
        try {
          const sub = ls(root, e.vpath, { actor, agent, recursive: true, depth: depth - 1 });
          expanded.push(...sub.entries);
        } catch {
          /* unreadable subdir */
        }
      }
    }
    return { vpath: resolved.vpath, layer: resolved.layer, access: resolved.access, entries: expanded };
  }

  return { vpath: resolved.vpath, layer: resolved.layer, access: resolved.access, entries };
}

/**
 * `cat`: safely reads a file with symlink/junction protection, size caps, optional line range / excerpting,
 * and optional metadata-only inspection (for progressive disclosure).
 */
export function cat(root, rawVpath, { actor = 'agent', agent = null, startLine = null, endLine = null, maxBytes = VFS_MAX_READ_BYTES, maxChars = null, metadataOnly = false } = {}) {
  const t0 = performance.now();
  const t = tFor(root);
  const settings = readSettings(root);
  const resolved = resolveVPath(root, rawVpath, { actor, settings });
  if (resolved.kind === 'missing') throw new VfsError(t('vfs.notFound', { path: resolved.vpath }), 'ENOENT');
  if (resolved.type === 'dir' && resolved.kind !== 'physical') throw new VfsError(t('vfs.isDirectory', { path: resolved.vpath }), 'EISDIR');
  if (resolved.mountPrefix === '/memory/ram' && resolved.tail.length >= 1) {
    guardedRamAccess(root, resolved.tail[0], { actor, agent, t });
  }

  if (resolved.kind === 'virtual-file') {
    const raw = resolved.contentFn();
    const lines = raw.split('\n');
    let content = metadataOnly ? '' : raw;
    if (!metadataOnly && Number.isInteger(maxChars) && maxChars > 0 && content.length > maxChars) {
      content = `${content.slice(0, maxChars)}\n…(truncated)`;
    }
    return {
      vpath: resolved.vpath,
      relPath: null,
      virtual: true,
      layer: resolved.layer,
      protection: resolved.protection,
      access: resolved.access,
      size: Buffer.byteLength(raw, 'utf8'),
      lines: lines.length,
      truncated: !metadataOnly && content.length < raw.length,
      metadata: { format: 'json', virtual: true },
      content,
      tokensEstimate: estimateTokens(content.length),
      fullTokensEstimate: estimateTokens(raw.length),
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  if (resolved.kind !== 'physical') throw new VfsError(t('vfs.notFound', { path: resolved.vpath }), 'ENOENT');

  const stat = guardedStat(root, resolved.relParts, t);
  if (!stat) throw new VfsError(t('vfs.notFound', { path: resolved.vpath }), 'ENOENT');
  if (stat.stat.isDirectory()) throw new VfsError(t('vfs.isDirectory', { path: resolved.vpath }), 'EISDIR');

  if (metadataOnly) {
    // Only inspect header bytes (up to 4 KB) for Markdown frontmatter metadata without reading full body
    let fm = {};
    if (/\.md$/i.test(resolved.relPath)) {
      try {
        const head = readFileSafe(root, resolved.relParts, { maxBytes: 4096, truncate: true, t });
        fm = parseFrontmatter(head.content).data ?? {};
      } catch {
        fm = {};
      }
    }
    return {
      vpath: resolved.vpath,
      relPath: resolved.relPath,
      layer: resolved.layer,
      protection: resolved.protection,
      access: resolved.access,
      gitTracked: resolved.gitTracked,
      size: stat.stat.size,
      mtimeMs: Math.round(stat.stat.mtimeMs),
      metadata: fm,
      content: null,
      tokensEstimate: 0,
      fullTokensEstimate: estimateTokens(stat.stat.size),
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  let r;
  try {
    r = readFileSafe(root, resolved.relParts, { maxBytes, truncate: true, t });
  } catch (e) {
    if (e instanceof UnsafePathError) throw new VfsError(e.message, e.code ?? 'EACCES');
    throw e;
  }

  const allLines = r.content.split('\n');
  let out = r.content;
  let truncated = r.truncated;

  if (Number.isInteger(startLine) || Number.isInteger(endLine)) {
    const s = Math.max(1, Number.isInteger(startLine) ? startLine : 1);
    const e = Math.min(allLines.length, Number.isInteger(endLine) ? endLine : allLines.length);
    out = allLines.slice(s - 1, e).join('\n');
    truncated = truncated || s > 1 || e < allLines.length;
  }
  if (Number.isInteger(maxChars) && maxChars > 0 && out.length > maxChars) {
    out = `${out.slice(0, maxChars)}\n…(truncated)`;
    truncated = true;
  }

  const metadata = /\.md$/i.test(resolved.relPath) ? (parseFrontmatter(r.content).data ?? {}) : {};
  return {
    vpath: resolved.vpath,
    relPath: resolved.relPath,
    layer: resolved.layer,
    protection: resolved.protection,
    access: resolved.access,
    gitTracked: resolved.gitTracked,
    size: r.size,
    lines: allLines.length,
    truncated,
    metadata,
    content: out,
    tokensEstimate: estimateTokens(out.length),
    fullTokensEstimate: estimateTokens(r.size),
    mtimeMs: r.mtimeMs,
    durationMs: Math.round((performance.now() - t0) * 100) / 100,
  };
}

/** Collects unique readable files under a virtual path (bounded, skips duplicates across aliases). */
function collectFiles(root, startVpath, { actor = 'agent', agent = null, maxFiles = VFS_MAX_GREP_FILES, layer = null } = {}) {
  const files = [];
  const seenRel = new Set();
  const seenDirs = new Set();

  function walk(vp, depth) {
    if (depth > 8 || files.length >= maxFiles) return;
    let listed;
    try {
      listed = ls(root, vp, { actor, agent });
    } catch {
      return;
    }
    const ordered = vp === '/' ? [...listed.entries].sort((a, b) => (a.name === 'memory' ? -1 : b.name === 'memory' ? 1 : 0)) : listed.entries;
    for (const ent of ordered) {
      if (files.length >= maxFiles) break;
      if (ent.type === 'dir') {
        const canonDir = canonicalMountPath(ent.vpath);
        // Avoid walking /context/memory or /context/system duplicates if starting from '/'
        if (seenDirs.has(canonDir)) continue;
        seenDirs.add(canonDir);
        walk(ent.vpath, depth + 1);
      } else if (ent.type === 'file') {
        if (layer && ent.layer !== layer) continue;
        const key = ent.relPath ?? ent.vpath;
        if (seenRel.has(key)) continue;
        seenRel.add(key);
        files.push(ent);
      }
    }
  }

  const start = resolveVPath(root, startVpath, { actor });
  if (start.kind === 'missing') return files;
  if (start.mountPrefix === '/memory/ram' && start.tail.length >= 1) {
    guardedRamAccess(root, start.tail[0], { actor, agent, t: tFor(root) });
  }
  if (start.kind === 'virtual-file' || (start.kind === 'physical' && guardedStat(root, start.relParts, tFor(root))?.stat.isFile())) {
    const single = ls(root, startVpath, { actor, agent }).entries[0];
    if (single && (!layer || single.layer === layer)) files.push(single);
    return files;
  }
  seenDirs.add(canonicalMountPath(start.vpath));
  walk(start.vpath, 0);
  return files;
}

/**
 * `grep`: searches text contents across virtual filesystem files with strict byte/file caps and zero symlink following.
 */
export function grep(
  root,
  pattern,
  rawVpath = '/',
  { actor = 'agent', agent = null, caseSensitive = false, regex = false, maxMatches = 50, maxFiles = VFS_MAX_GREP_FILES, contextLines = 0, layer = null } = {},
) {
  const t0 = performance.now();
  const t = tFor(root);
  const query = String(pattern ?? '').trim();
  if (!query) throw new VfsError(t('vfs.emptyPattern'), 'EINVAL');
  if (query.length > 200) throw new VfsError(t('vfs.patternTooLong'), 'EINVAL');

  let matcher;
  if (regex) {
    try {
      const re = new RegExp(query, caseSensitive ? '' : 'i');
      matcher = (line) => re.test(line);
    } catch (e) {
      throw new VfsError(t('vfs.badRegex', { message: e.message }), 'EINVAL');
    }
  } else {
    const needle = caseSensitive ? query : query.toLowerCase();
    matcher = (line) => (caseSensitive ? line : line.toLowerCase()).includes(needle);
  }

  const vpath = normalizeVPath(rawVpath, t);
  const candidates = collectFiles(root, vpath, { actor, agent, maxFiles: Math.min(maxFiles, VFS_MAX_GREP_FILES), layer });
  const matches = [];
  let bytesBudget = VFS_MAX_GREP_BYTES;
  let filesScanned = 0;
  const matchedFiles = new Set();
  let truncated = false;

  for (const f of candidates) {
    if (matches.length >= maxMatches || bytesBudget <= 0) {
      truncated = true;
      break;
    }
    if (BINARY_SKIP_RE.test(f.name) || (!TEXT_EXT_RE.test(f.name) && f.size > 32 * 1024)) continue;
    let res;
    try {
      res = cat(root, f.vpath, { actor, agent, maxBytes: Math.min(VFS_MAX_READ_BYTES, bytesBudget) });
    } catch {
      continue;
    }
    filesScanned++;
    bytesBudget -= res.size;
    const lines = res.content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (matcher(lines[i])) {
        matchedFiles.add(f.vpath);
        const ctx = Math.min(Math.max(Number(contextLines) || 0, 0), 3);
        matches.push({
          vpath: f.vpath,
          relPath: f.relPath ?? null,
          layer: f.layer,
          access: f.access,
          line: i + 1,
          text: lines[i].slice(0, 260),
          ...(ctx > 0
            ? {
                before: lines.slice(Math.max(0, i - ctx), i).map((l) => l.slice(0, 200)),
                after: lines.slice(i + 1, i + 1 + ctx).map((l) => l.slice(0, 200)),
              }
            : {}),
        });
        if (matches.length >= maxMatches) {
          truncated = true;
          break;
        }
      }
    }
  }

  return {
    pattern: query,
    vpath,
    matches,
    filesScanned,
    filesMatched: matchedFiles.size,
    truncated,
    durationMs: Math.round((performance.now() - t0) * 100) / 100,
  };
}

/**
 * `find`: locates resources by name, type, layer, tag, project, capability, category, or access
 * using the authoritative catalog index and metadata (never reading full file bodies).
 */
export function find(root, query = {}, rawVpath = '/', { actor = 'agent', agent = null } = {}) {
  const t0 = performance.now();
  const t = tFor(root);
  const vpath = normalizeVPath(rawVpath, t);
  const settings = readSettings(root);
  const index = ensureIndex(root);
  const { entries: notes } = ensureMemoryIndex(root);
  const ramSessions = listRamSessions(root, { actor, agent });

  const nameNeedle = query.name ? String(query.name).toLowerCase() : '';
  const wantType = query.type ? String(query.type).toLowerCase() : '';
  const wantLayer = query.layer ? String(query.layer).toUpperCase() : '';
  const wantTag = query.tag ? String(query.tag).toLowerCase() : '';
  const wantProject = query.project ? String(query.project).toLowerCase() : '';
  const wantCap = query.capability ? String(query.capability).toLowerCase() : '';
  const wantCat = query.category ? String(query.category).toLowerCase() : '';
  const wantAccess = query.access ? String(query.access).toLowerCase() : '';
  const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 500);

  const resources = [];

  // 1. Catalog skills, agents, workflows (from authoritative index — zero extra disk reads!)
  for (const sk of index.skills) {
    const vp = `/context/skills/${sk.file.replace(/^skills\//, '')}`;
    const meta = classifyHubPath(sk.file);
    resources.push({
      vpath: vp,
      relPath: sk.file,
      name: sk.name,
      type: 'skill',
      layer: meta.layer,
      protection: meta.protection,
      access: effectiveAccess(meta, settings, { actor, mountWritable: false }),
      origin: sk.origin,
      description: sk.description,
      categories: sk.categories.length ? sk.categories : sk.inferredCategories,
      capabilities: sk.capabilities,
      tags: [...sk.categories, ...sk.capabilities],
      tokensEstimate: sk.tokens?.body ?? null,
    });
  }
  for (const ag of index.agents) {
    const vp = `/context/agents/${ag.file.replace(/^agents\//, '')}`;
    const meta = classifyHubPath(ag.file);
    resources.push({
      vpath: vp,
      relPath: ag.file,
      name: ag.name,
      type: 'agent',
      layer: meta.layer,
      protection: meta.protection,
      access: effectiveAccess(meta, settings, { actor, mountWritable: false }),
      origin: ag.origin,
      description: ag.description,
      categories: ag.categories.length ? ag.categories : ag.inferredCategories,
      capabilities: ag.capabilities,
      tags: [...ag.categories, ...ag.capabilities],
      tokensEstimate: ag.tokens?.body ?? null,
    });
  }
  for (const wf of index.workflows ?? []) {
    const vp = `/context/workflows/${wf.file.replace(/^workflows\//, '')}`;
    const meta = classifyHubPath(wf.file);
    resources.push({
      vpath: vp,
      relPath: wf.file,
      name: wf.name,
      type: 'workflow',
      layer: LAYERS.ROM,
      protection: meta.protection,
      access: 'ro',
      description: wf.description,
      categories: wf.categories,
      capabilities: wf.capabilities,
      tags: [...wf.categories, ...wf.capabilities],
    });
  }

  // 2. ROM policies & configs
  for (const [fname, rel] of Object.entries(ROM_POLICY_MAP)) {
    const st = guardedStat(root, rel.split('/'), t);
    if (!st?.stat.isFile()) continue;
    resources.push({
      vpath: `/memory/rom/policies/${fname}`,
      relPath: rel,
      name: fname,
      type: 'policy',
      layer: LAYERS.ROM,
      protection: 'locked',
      access: 'ro',
      size: st.stat.size,
      tokensEstimate: estimateTokens(st.stat.size),
      tags: ['rom', 'policy'],
    });
  }
  for (const [fname, rel] of Object.entries(ROM_CONFIG_MAP)) {
    const st = guardedStat(root, rel.split('/'), t);
    if (!st?.stat.isFile()) continue;
    resources.push({
      vpath: `/memory/rom/config/${fname}`,
      relPath: rel,
      name: fname,
      type: 'config',
      layer: LAYERS.ROM,
      protection: 'config',
      access: effectiveAccess(classifyHubPath(rel), settings, { actor, mountWritable: false }),
      size: st.stat.size,
      tokensEstimate: estimateTokens(st.stat.size),
      tags: ['rom', 'config'],
    });
  }

  // 3. SSD persistent memory notes (from lightweight metadata index — zero full body reads)
  for (const n of notes) {
    const vp = `/memory/ssd/${n.file.replace(new RegExp(`^${MEMORY_DIR}/`), '')}`;
    const meta = classifyHubPath(n.file);
    resources.push({
      vpath: vp,
      relPath: n.file,
      name: path.basename(n.file),
      title: n.title,
      type: 'memory',
      noteType: n.type,
      layer: LAYERS.SSD,
      protection: meta.protection,
      access: effectiveAccess(meta, settings, { actor, mountWritable: true }),
      project: n.project,
      tags: n.tags ?? [],
      date: n.date,
      tokensEstimate: n.estimatedTokens ?? estimateTokens((n.bodyChars ?? 0) + n.title.length),
    });
  }

  // 4. RAM session entries (already filtered by visibility / agent ownership)
  for (const sess of ramSessions) {
    for (const ent of sess.entries) {
      const vp = `/memory/ram/${sess.sessionId}/${ent.name}`;
      const meta = classifyHubPath(`${RAM_REL_DIR}/${sess.sessionId}/${ent.name}`);
      resources.push({
        vpath: vp,
        relPath: `${RAM_REL_DIR}/${sess.sessionId}/${ent.name}`,
        name: ent.name,
        sessionId: sess.sessionId,
        visibility: sess.visibility,
        ownerAgent: sess.ownerAgent,
        type: 'scratchpad',
        layer: LAYERS.RAM,
        protection: meta.protection,
        access: effectiveAccess(meta, settings, { actor, mountWritable: true }),
        size: ent.size,
        tokensEstimate: ent.tokensEstimate,
        tags: ['ram', sess.sessionId, sess.visibility],
      });
    }
  }

  const scopePrefix = canonicalMountPath(vpath);
  const matches = resources.filter((r) => {
    const c = canonicalMountPath(r.vpath);
    if (scopePrefix !== '/' && c !== scopePrefix && !c.startsWith(`${scopePrefix}/`)) return false;
    if (nameNeedle && !r.name.toLowerCase().includes(nameNeedle) && !(r.title ?? '').toLowerCase().includes(nameNeedle) && !r.vpath.toLowerCase().includes(nameNeedle)) return false;
    if (wantType && r.type !== wantType && r.noteType !== wantType) return false;
    if (wantLayer && r.layer !== wantLayer) return false;
    if (wantTag && !(r.tags ?? []).some((tg) => String(tg).toLowerCase() === wantTag)) return false;
    if (wantProject && String(r.project ?? '').toLowerCase() !== wantProject) return false;
    if (wantCap && !(r.capabilities ?? []).some((cp) => cp.toLowerCase() === wantCap)) return false;
    if (wantCat && !(r.categories ?? []).some((ct) => ct.toLowerCase() === wantCat)) return false;
    if (wantAccess && r.access !== wantAccess) return false;
    return true;
  });

  return {
    vpath,
    total: matches.length,
    results: matches.slice(0, limit),
    durationMs: Math.round((performance.now() - t0) * 100) / 100,
  };
}

/**
 * `write`: creates an authorized file in RAM (/memory/ram/<session>/<file>) or SSD (/memory/ssd/...).
 * Always enforces ROM read-only protection, SSD/RAM permissions, secret detection, size limits and safefs.mjs.
 */
export function write(
  root,
  rawVpath,
  content,
  { actor = 'agent', overwrite = false, type = null, title = null, tags = [], project = '', task, agent, visibility, allowedAgents, now = new Date(), maxBytes = VFS_MAX_WRITE_BYTES } = {},
) {
  const t = tFor(root);
  const settings = readSettings(root);
  const resolved = resolveVPath(root, rawVpath, { actor, settings });

  assertPermission({
    op: 'write',
    vpath: resolved.vpath,
    meta: { layer: resolved.layer, protection: resolved.protection, category: resolved.category },
    settings,
    actor,
    mountWritable: resolved.mountWritable,
    t,
  });

  if (resolved.mountPrefix === '/memory/ram') {
    if (resolved.tail.length < 2) throw new VfsError(t('vfs.ramNeedSessionFile'), 'EINVAL');
    const [sessionId, ...entryParts] = resolved.tail;
    try {
      return writeRamEntry(root, sessionId, entryParts.join('/'), content, {
        overwrite,
        task,
        agent,
        visibility,
        allowedAgents,
        actor,
        now,
        maxBytes,
        settings,
      });
    } catch (e) {
      if (e instanceof RamError) throw new VfsError(e.message, 'EINVAL');
      throw e;
    }
  }

  if (resolved.mountPrefix === '/memory/ssd') {
    // If structured note options (type & title) are supplied, route directly through memory.mjs addNote()
    if (type && title) {
      try {
        const file = addNote(root, { type, title, body: content, tags, project }, now);
        return {
          vpath: `/memory/ssd/${file.replace(new RegExp(`^${MEMORY_DIR}/`), '')}`,
          relPath: file,
          layer: LAYERS.SSD,
        };
      } catch (e) {
        if (e instanceof MemoryError) throw new VfsError(e.message, 'EINVAL');
        throw e;
      }
    }
    // Otherwise create an authorized new Markdown note inside memory/<folder>/<file>.md (never overwriting)
    const text = String(content ?? '').replace(/\r\n/g, '\n');
    if (!text.trim()) throw new VfsError(t('memory.badBody'), 'EINVAL');
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new VfsError(t('safefs.fileTooLarge', { size: Buffer.byteLength(text, 'utf8'), max: maxBytes }), 'EFBIG');
    const why = memorySecret(text, t);
    if (why) throw new VfsError(t('memory.secretRejected', { why }), 'EINVAL');
    if (resolved.tail.length < 2 || !resolved.tail.at(-1).endsWith('.md')) {
      throw new VfsError(t('vfs.ssdMarkdownOnly'), 'EINVAL');
    }
    const allowedFolders = Object.values(TYPES).map((x) => x.folder);
    if (!allowedFolders.includes(resolved.tail[0])) {
      throw new VfsError(t('vfs.ssdFolderOnly', { folders: allowedFolders.join(', ') }), 'EINVAL');
    }
    try {
      createFileExclusive(root, resolved.relParts, text, { t });
    } catch (e) {
      if (e instanceof UnsafePathError) throw new VfsError(e.message, 'EACCES');
      if (e.code === 'EEXIST') throw new VfsError(t('vfs.existsNoOverwrite', { path: resolved.vpath }), 'EEXIST');
      throw e;
    }
    return { vpath: resolved.vpath, relPath: resolved.relPath, layer: LAYERS.SSD };
  }

  throw new PermissionError(t('permissions.mountReadOnly', { path: resolved.vpath }), 'EACCES');
}

/**
 * `append`: safely appends to an authorized file in RAM or SSD without overwriting existing content or following links.
 */
export function append(root, rawVpath, content, { actor = 'agent', agent = null, createIfMissing = false, now = new Date(), maxBytes = VFS_MAX_WRITE_BYTES } = {}) {
  const t = tFor(root);
  const settings = readSettings(root);
  const resolved = resolveVPath(root, rawVpath, { actor, settings });

  assertPermission({
    op: 'append',
    vpath: resolved.vpath,
    meta: { layer: resolved.layer, protection: resolved.protection, category: resolved.category },
    settings,
    actor,
    mountWritable: resolved.mountWritable,
    t,
  });

  if (resolved.mountPrefix === '/memory/ram') {
    if (resolved.tail.length < 2) throw new VfsError(t('vfs.ramNeedSessionFile'), 'EINVAL');
    const [sessionId, ...entryParts] = resolved.tail;
    try {
      return appendRamEntry(root, sessionId, entryParts.join('/'), content, { createIfMissing, actor, agent, now, maxBytes, settings });
    } catch (e) {
      if (e instanceof RamError) throw new VfsError(e.message, 'EINVAL');
      throw e;
    }
  }

  if (resolved.mountPrefix === '/memory/ssd') {
    try {
      const file = appendNote(root, resolved.relPath, content, now);
      return { vpath: `/memory/ssd/${file.replace(new RegExp(`^${MEMORY_DIR}/`), '')}`, relPath: file, layer: LAYERS.SSD };
    } catch (e) {
      if (e instanceof MemoryError) throw new VfsError(e.message, 'EINVAL');
      throw e;
    }
  }

  throw new PermissionError(t('permissions.mountReadOnly', { path: resolved.vpath }), 'EACCES');
}

/**
 * `tree`: hierarchical overview of the logical filesystem starting at `rawVpath`.
 */
export function tree(root, rawVpath = '/', { actor = 'agent', agent = null, maxDepth = 4, maxNodes = 400 } = {}) {
  const t = tFor(root);
  const vpath = normalizeVPath(rawVpath, t);
  const settings = readSettings(root);
  const start = resolveVPath(root, vpath, { actor, settings });
  if (start.kind === 'missing') throw new VfsError(t('vfs.notFound', { path: vpath }), 'ENOENT');
  if (start.mountPrefix === '/memory/ram' && start.tail.length >= 1) {
    guardedRamAccess(root, start.tail[0], { actor, agent, t });
  }

  const counts = { dirs: 0, files: 0, truncated: false };
  let nodes = 0;

  function build(vp, depth) {
    const listed = ls(root, vp, { actor, agent });
    const children = [];
    for (const ent of listed.entries) {
      if (nodes >= maxNodes) {
        counts.truncated = true;
        break;
      }
      nodes++;
      if (ent.type === 'dir') {
        counts.dirs++;
        const node = { ...ent, children: [] };
        if (depth < maxDepth) {
          try {
            node.children = build(ent.vpath, depth + 1);
          } catch {
            node.children = [];
          }
        } else {
          node.truncated = true;
        }
        children.push(node);
      } else {
        counts.files++;
        children.push(ent);
      }
    }
    return children;
  }

  const rootNode = {
    name: vpath === '/' ? '/' : path.posix.basename(vpath),
    vpath,
    type: 'dir',
    layer: start.layer,
    access: start.access,
    children: build(vpath, 0),
  };

  const lines = [`${rootNode.vpath === '/' ? '/' : `${rootNode.vpath}/`}`];
  const render = (list, prefix) => {
    list.forEach((n, i) => {
      const last = i === list.length - 1;
      const badge = `[${n.layer}:${n.access}]`;
      lines.push(`${prefix}${last ? '└── ' : '├── '}${n.name}${n.type === 'dir' ? '/' : ''}  ${badge}`);
      if (n.children?.length) render(n.children, prefix + (last ? '    ' : '│   '));
    });
  };
  render(rootNode.children, '');

  return { tree: rootNode, text: lines.join('\n'), counts };
}
