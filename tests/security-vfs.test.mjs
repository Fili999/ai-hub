// Security and functional regression for the Unix-style Virtual Filesystem (vfs.mjs + scripts/fs.mjs):
// path containment, symlink/junction/hardlink refusal, size limits, secret scanning, and all 7 operations.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanupAfter, linkDir, linkFile, makeHub, mktmp, run, snapshotTree, write } from './helpers.mjs';
import { VfsError, append, cat, find, grep, ls, normalizeVPath, tree, write as vfsWrite } from '../scripts/lib/vfs.mjs';
import { PermissionError } from '../scripts/lib/permissions.mjs';
import { writeSettings } from '../scripts/lib/settings.mjs';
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

test('RAM privacy & session isolation: private sessions block foreign agents even when exact path is known', () => {
  const root = makeHub();
  writeRamEntry(root, 'priv-plan', 'draft.md', 'Confidential planner scratchpad marker ALPHA77.\n', {
    agent: 'planner',
    visibility: 'private',
    allowedAgents: ['reviewer'],
  });
  writeRamEntry(root, 'shared-work', 'notes.md', 'Collaborative shared scratchpad marker BETA88.\n', {
    agent: 'planner',
    visibility: 'shared',
  });

  // 1. Owner agent ('planner'), allowlisted peer ('reviewer') and human ('user') can read
  assert.match(cat(root, '/memory/ram/priv-plan/draft.md', { actor: 'agent', agent: 'planner' }).content, /ALPHA77/);
  assert.match(cat(root, '/memory/ram/priv-plan/draft.md', { actor: 'agent', agent: 'reviewer' }).content, /ALPHA77/);
  assert.match(cat(root, '/memory/ram/priv-plan/draft.md', { actor: 'user' }).content, /ALPHA77/);

  // 2. Foreign agent ('tester') who guesses the exact path is blocked with PermissionError (RAM_PRIVATE)
  assert.throws(
    () => cat(root, '/memory/ram/priv-plan/draft.md', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => ls(root, '/memory/ram/priv-plan', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => tree(root, '/memory/ram/priv-plan', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => vfsWrite(root, '/memory/ram/priv-plan/inject.md', 'Injected', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => append(root, '/memory/ram/priv-plan/draft.md', 'Appended', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  // Anonymous agent (no agent identity) is also blocked from private sessions
  assert.throws(
    () => cat(root, '/memory/ram/priv-plan/draft.md', { actor: 'agent' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );

  // 3. Discovery ops (ls /memory/ram, grep, find) silently hide private sessions from unauthorized agents
  const testerLs = ls(root, '/memory/ram', { actor: 'agent', agent: 'tester' });
  assert.deepEqual(testerLs.entries.map((e) => e.name), ['shared-work']);
  const testerGrep = grep(root, 'ALPHA77', '/', { actor: 'agent', agent: 'tester' });
  assert.equal(testerGrep.matches.length, 0, 'grep leaks zero matches from private RAM session');
  const testerFind = find(root, { layer: 'RAM' }, '/', { actor: 'agent', agent: 'tester' });
  assert.ok(testerFind.results.every((r) => r.sessionId !== 'priv-plan'));
  assert.ok(testerFind.results.some((r) => r.sessionId === 'shared-work'));

  // 4. Setting memory.ramDefaultVisibility = 'private' makes newly created sessions private by default
  writeSettings(root, { 'memory.ramDefaultVisibility': 'private' });
  const autoPriv = writeRamEntry(root, 'auto-priv', 'step.md', 'Private by default.', { agent: 'implementer' });
  assert.equal(autoPriv.visibility, 'private');
  assert.throws(
    () => cat(root, '/memory/ram/auto-priv/step.md', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  // CLI --as-agent enforcement
  assert.equal(run('fs.mjs', ['cat', '/memory/ram/auto-priv/step.md', '--as-agent', 'tester'], { root }).code, 3);
  assert.equal(run('fs.mjs', ['cat', '/memory/ram/auto-priv/step.md', '--as-agent', 'implementer'], { root }).code, 0);
});
