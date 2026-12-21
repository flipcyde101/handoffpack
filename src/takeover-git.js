import { spawnSync } from 'node:child_process';
import path from 'node:path';

const PATH_LIMIT = 20;
const PATH_LENGTH = 240;
export const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
export class GitReadError extends Error {}

function gitReader(repoDir) {
  // Keep inherited repository selectors, trace files and command overrides out of the read.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_ALLOW_PROTOCOL = '';
  env.GIT_TERMINAL_PROMPT = '0';
  const base = [
    '--no-pager', '--no-optional-locks', '--no-replace-objects', '-C', path.resolve(repoDir),
    '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.untrackedCache=false', '-c', 'status.submoduleSummary=false',
  ];

  function read(...args) {
    const result = spawnSync('git', [...base, ...args], {
      // Resolve Git outside the target checkout, including on Windows.
      cwd: path.dirname(process.execPath),
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const noFilters = args[0] === 'config' && result.status === 1 && !result.stdout;
    if (result.error || result.stderr || (result.status !== 0 && !noFilters)) {
      throw new GitReadError('Cannot inspect this checkout reliably. Check Git, HEAD and the working tree.');
    }
    return result.stdout;
  }

  // Even status can start an external clean or process filter. Never read its command.
  const keys = read('config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$');
  const filters = new Set(keys.split('\0').filter(Boolean).map(key => key.slice(7, key.lastIndexOf('.'))));
  for (const name of filters) {
    if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(name)) {
      throw new GitReadError('Cannot disable a configured Git filter safely.');
    }
    base.push(
      '-c', `filter.${name}.clean=`,
      '-c', `filter.${name}.process=`,
      '-c', `filter.${name}.required=true`,
    );
  }
  return read;
}

function changes(raw) {
  const staged = { count: 0, paths: [] };
  const unstaged = { count: 0, paths: [] };
  const untracked = { count: 0, paths: [] };
  function add(group, file) {
    group.count++;
    if (group.count <= PATH_LIMIT) {
      group.paths.push(file.length <= PATH_LENGTH ? file : '[long path omitted]');
    }
  }

  // With rename detection off, each NUL-delimited record is exactly XY, space, path.
  for (const entry of raw.split('\0')) {
    if (!entry) continue;
    const file = entry.slice(3);
    if (entry.startsWith('?? ')) {
      add(untracked, file);
    } else {
      if (entry[0] !== ' ') add(staged, file);
      if (entry[1] !== ' ') add(unstaged, file);
    }
  }
  return { clean: raw.length === 0, staged, unstaged, untracked };
}

export function observeCheckout(repoDir) {
  const read = gitReader(repoDir);
  const revision = () => read('rev-parse', 'HEAD', 'HEAD^{tree}').trim();
  const before = revision();
  const [head, tree] = before.split(/\r?\n/);
  // Do not recurse into other repositories or claim that hidden edits were checked.
  const index = read('ls-files', '-v', '--stage', '-z', '--full-name', '--', ':/');
  if (/(?:^|\0)(?:[a-zS] |. 160000 )/.test(index)) {
    throw new GitReadError('Inspect submodules, skipped files or assume-unchanged entries separately.');
  }
  const raw = read(
    'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
    '--ignore-submodules=dirty',
  );
  if (!OBJECT_ID.test(head) || !OBJECT_ID.test(tree) || revision() !== before) {
    throw new GitReadError('HEAD changed during inspection. Recheck the source and retry.');
  }
  return { head, tree, ...changes(raw) };
}
