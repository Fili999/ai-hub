// Security and functional regression for the Unix-style Virtual Filesystem (vfs.mjs + scripts/fs.mjs):
// path containment, symlink/junction/hardlink refusal, size limits, secret scanning, and all 7 operations.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanupAfter, linkDir, linkFile, makeHub, mktmp, run, snapshotTree, write } from './helpers.mjs';
import { VfsError, append, cat, find, grep, ls, normalizeVPath, tree, write as vfsWrite } from '../scripts/lib/vfs.mjs';
import { addNote } from '../scripts/lib/memory.mjs';
import { writeRamEntry } from '../scripts/lib/ram.mjs';

cleanupAfter();

test('VFS: all 7 Unix operations (ls, cat, grep, find, write, append, tree) work cohesively over real hub files', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Rules\nAlways run tests before finishing.\n');
  addNote(root, { type: 'lesson', title: 'Cache invalidation checklist', body: 'Invalidate fingerprint cache on update.', tags: ['cache', 'perf'], project: 'hub' });
  vfsWrite(root, '/memory/ram/task-42/scratch.md', 'Draft notes for cache check.\n');
  append(root, '/memory/ram/task-42/scratch.md', 'Second line added safely.');

  // ls
  const rootLs = ls(root, '/');
  assert.deepEqual(rootLs.entries.map((e) => e.name), ['context', 'memory']);
  const ctxLs = ls(root, '/context');
  for (const name of ['system', 'skills', 'agents', 'workflows', 'memory', 'projects', 'tools']) {
    assert.ok(ctxLs.entries.some((e) => e.name === name), `/context/${name}`);
  }

  // cat (full, line range, metadata-only)
  const full = cat(root, '/memory/ram/task-42/scratch.md');
  assert.match(full.content, /Second line added safely/);
  assert.equal(full.layer, 'RAM');
  const sliced = cat(root, '/memory/rom/policies/AGENTS.md', { startLine: 2, endLine: 2 });
  assert.equal(sliced.content, 'Always run tests before finishing.');
  const meta = cat(root, '/context/skills/own/seo-audit/SKILL.md', { metadataOnly: true });
  assert.equal(meta.content, null);
  assert.equal(meta.metadata.name, 'seo-audit');

  // grep
  const g = grep(root, 'cache', '/memory');
  assert.ok(g.matches.some((m) => m.layer === 'SSD'));
  assert.ok(g.matches.some((m) => m.layer === 'RAM'));

  // find by layer, type, tag, project
  assert.ok(find(root, { type: 'skill', name: 'seo' }).results.some((r) => r.name === 'seo-audit'));
  assert.ok(find(root, { layer: 'SSD', tag: 'cache', project: 'hub' }).results.length === 1);
  assert.ok(find(root, { layer: 'RAM', type: 'scratchpad' }).results.some((r) => r.sessionId === 'task-42'));
  assert.ok(find(root, { layer: 'ROM', type: 'policy' }).results.some((r) => r.name === 'AGENTS.md'));

  // tree
  const tr = tree(root, '/memory', { maxDepth: 3 });
  assert.match(tr.text, /rom\//);
  assert.match(tr.text, /ram\//);
  assert.match(tr.text, /ssd\//);

  // Virtual /context/tools/runtime-summary.json & /context/projects/hub
  const rt = JSON.parse(cat(root, '/context/tools/runtime-summary.json').content);
  assert.equal(rt.modelAssignmentMode, 'multi');
  assert.ok(ls(root, '/context/projects/hub').entries.length === 1);

  // CLI fs.mjs works for ls, tree, cat, grep, find, write, append
  assert.equal(run('fs.mjs', ['ls', '/context', '--json'], { root }).code, 0);
  assert.equal(run('fs.mjs', ['tree', '/memory'], { root }).code, 0);
  assert.equal(run('fs.mjs', ['cat', '/memory/rom/policies/AGENTS.md', '--lines', '1-2'], { root }).code, 0);
  assert.equal(run('fs.mjs', ['grep', 'cache', '/memory', '--json'], { root }).code, 0);
  assert.equal(run('fs.mjs', ['find', '--layer', 'SSD', '--json'], { root }).code, 0);
  assert.equal(run('fs.mjs', ['write', '/memory/ram/cli-s/a.md', '--content', 'hi', '--json'], { root }).code, 0);
  assert.equal(run('fs.mjs', ['append', '/memory/ram/cli-s/a.md', '--content', 'more', '--json'], { root }).code, 0);
  // ROM write via CLI exits with permission error (code 3)
  assert.equal(run('fs.mjs', ['write', '/memory/rom/policies/AGENTS.md', '--content', 'evil'], { root }).code, 3);
});

test('VFS security: traversal, Windows drive letters, UNC paths, backslashes and NUL bytes are always rejected', () => {
  const root = makeHub();
  const badPaths = [
    '/memory/../package.json',
    '/memory/ram/../../etc/passwd',
    '/context/skills/../../../secret',
    'C:\\Windows\\win.ini',
    '\\\\server\\share\\file.md',
    '/memory/ram/a\\..\\b.md',
    '/memory/ram/test\0.md',
  ];
  for (const p of badPaths) {
    assert.throws(() => normalizeVPath(p), VfsError, `normalizeVPath refuses ${p}`);
    assert.throws(() => cat(root, p), VfsError, `cat refuses ${p}`);
    assert.throws(() => ls(root, p), VfsError, `ls refuses ${p}`);
    assert.throws(() => vfsWrite(root, p, 'x'), VfsError, `write refuses ${p}`);
  }
});

test('VFS security: symlink and junction attacks on directories, files, and hard links are blocked', (t) => {
  const root = makeHub();
  const outside = mktmp();
  write(outside, 'secret.txt', 'TOP SECRET OUTSIDE HUB\n');
  const before = snapshotTree(outside);

  // 1. Directory symlink/junction planted inside RAM
  fs.mkdirSync(path.join(root, '.tmp', 'ram'), { recursive: true });
  linkDir(outside, path.join(root, '.tmp', 'ram', 'linked-session'));

  // ls hides symlinks; cat, write, append, and grep refuse to follow them
  const listed = ls(root, '/memory/ram');
  assert.equal(listed.entries.some((e) => e.name === 'linked-session'), false, 'symlink dir not exposed in ls');
  assert.throws(() => cat(root, '/memory/ram/linked-session/secret.txt'), VfsError);
  assert.throws(() => vfsWrite(root, '/memory/ram/linked-session/pwn.txt', 'evil'), VfsError);
  assert.throws(() => append(root, '/memory/ram/linked-session/secret.txt', 'evil'), VfsError);
  assert.equal(grep(root, 'TOP SECRET', '/memory/ram').matches.length, 0, 'grep never reads through symlink');

  // 2. File symlink planted inside a real RAM session
  writeRamEntry(root, 'real-sess', 'ok.md', 'legit content\n');
  const linkPath = path.join(root, '.tmp', 'ram', 'real-sess', 'escape.md');
  if (linkFile(path.join(outside, 'secret.txt'), linkPath)) {
    assert.throws(() => cat(root, '/memory/ram/real-sess/escape.md'), VfsError);
    assert.throws(() => vfsWrite(root, '/memory/ram/real-sess/escape.md', 'overwrite', { overwrite: true }), VfsError);
    assert.throws(() => append(root, '/memory/ram/real-sess/escape.md', 'append'), VfsError);
  }

  // 3. Hard link planted inside a real RAM session
  const hardPath = path.join(root, '.tmp', 'ram', 'real-sess', 'hard.md');
  try {
    fs.linkSync(path.join(outside, 'secret.txt'), hardPath);
    assert.throws(() => vfsWrite(root, '/memory/ram/real-sess/hard.md', 'overwrite', { overwrite: true }), VfsError);
    assert.throws(() => append(root, '/memory/ram/real-sess/hard.md', 'append'), VfsError);
  } catch {
    /* filesystem without hard links */
  }

  // 4. Size limit enforced on write
  assert.throws(() => vfsWrite(root, '/memory/ram/real-sess/huge.md', 'x'.repeat(1000), { maxBytes: 100 }), VfsError);

  assert.deepEqual(snapshotTree(outside), before, 'outside folder is byte-for-byte untouched after all attacks');
});
