import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { observeCheckout } from '../src/takeover-git.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoffpack-takeover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'test checkout');
  fs.mkdirSync(repo);
  const write = (file, content) => fs.writeFileSync(path.join(repo, file), content);
  const git = (...args) => execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args,
  ], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();

  git('init', '--quiet', '--template=', '-b', 'main');
  write('two states.txt', 'original\n');
  write('keep.txt', 'keep\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Private log line for the fixture');
  const head = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  return { dir, repo, write, git, head, tree };
}

function snapshot(repo) {
  const files = fs.readdirSync(repo, { recursive: true, withFileTypes: true });
  return Object.fromEntries(files.filter(file => file.isFile()).map(file => {
    const name = path.join(file.parentPath, file.name);
    return [name, [fs.statSync(name, { bigint: true }).mtimeNs, fs.readFileSync(name)]];
  }));
}

test('observes actual object IDs and leaves a refreshable index untouched', t => {
  const { repo, head, tree } = fixture(t);
  fs.utimesSync(path.join(repo, 'keep.txt'), 1000000000, 1000000000);
  const before = snapshot(repo);
  const observed = observeCheckout(repo);
  assert.equal(observed.head, head);
  assert.equal(observed.tree, tree);
  assert.equal(observed.clean, true);
  assert.deepEqual(snapshot(repo), before);
});

test('preserves both halves of a changed file and counts paths beyond the sample', t => {
  const { repo, git, write } = fixture(t);
  write('two states.txt', 'index\n');
  git('add', 'two states.txt');
  write('two states.txt', 'worktree\n');
  for (let i = 0; i < 23; i++) write(`pending ${i}`, 'draft');
  const before = snapshot(repo);
  const observed = observeCheckout(repo);
  assert.equal(observed.clean, false);
  assert.deepEqual(observed.staged, { count: 1, paths: ['two states.txt'] });
  assert.deepEqual(observed.unstaged, observed.staged);
  assert.equal(observed.untracked.count, 23);
  assert.equal(observed.untracked.paths.length, 20);
  assert.deepEqual(snapshot(repo), before);
});

test('avoids configured filter commands, fsmonitor, hooks and external diffs', t => {
  const { repo, write } = fixture(t);
  const marker = 'echo ran > executed.txt';
  fs.mkdirSync(path.join(repo, '.git/hooks'), { recursive: true });
  write('.git/hooks/post-index-change', '#!/bin/sh\n' + marker + '\n');
  fs.chmodSync(path.join(repo, '.git/hooks/post-index-change'), 0o755);
  write('.gitattributes', 'keep.txt filter=demo\n');
  fs.appendFileSync(path.join(repo, '.git/config'), `
[core]
  fsmonitor = .git/hooks/post-index-change
[diff]
  external = .git/hooks/post-index-change
[filter "demo"]
  clean = ${marker}
  process = ${marker}
`);
  // Force a content check even though the size is unchanged.
  write('keep.txt', 'edit\n');
  fs.utimesSync(path.join(repo, 'keep.txt'), 1000000000, 1000000000);
  const before = snapshot(repo);
  assert.throws(() => observeCheckout(repo), /Cannot inspect/);
  assert.deepEqual(snapshot(repo), before);
});

test('refuses to report a clean checkout with hidden index entries', t => {
  const { repo, git, write } = fixture(t);
  git('update-index', '--assume-unchanged', 'keep.txt');
  write('keep.txt', 'pending edits\n');
  assert.throws(() => observeCheckout(repo), /assume-unchanged/);
});
