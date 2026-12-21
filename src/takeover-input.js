import fs from 'node:fs';
import { OBJECT_ID } from './takeover-git.js';

const MAX_BYTES = 16 * 1024;
export class InputError extends Error {}

// Reject common credential formats and email addresses instead of copying them into a handoff.
const PRIVATE = [
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u,
  /[^\s@]+@[^\s@]+|:\/\/[^\s/]*@/,
  /(?:password|passwd|token|secret|api[-_ ]?key|access[-_ ]?key|authorization|cookie|signature)["']?\s*[:=]/i,
  /\bbearer\s+\S|\bbasic\s+[a-z0-9+/]{12,}|-----BEGIN .*PRIVATE KEY/i,
  /(?:github_pat_|gh[pousr]_|glpat-|xox[baprs]-|\bsk-[a-z0-9_-]{10}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.)/i,
];

export function privateText(value) {
  return PRIVATE.some(pattern => pattern.test(value));
}

function readJson(file) {
  // A growing file must not turn the size check into an unbounded read.
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error();
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const size = fs.readSync(fd, buffer);
    if (size !== stat.size) throw new Error();
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
    const input = JSON.parse(raw);
    // JSON.parse silently keeps the last duplicate, which could erase a hold or correction.
    const fields = raw.replace(/"(?:\\.|[^"\\])*"/g, '').split(':').length - 1;
    return { input, fields };
  } finally {
    fs.closeSync(fd);
  }
}

function requireInput(condition, message) {
  if (!condition) throw new InputError(message);
}

function record(value, keys) {
  requireInput(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key)), 'Expected a v1 object with known fields.');
}

function note(value, limit = 500) {
  requireInput(typeof value === 'string' && value.trim() && value.length <= limit,
    'Supply nonempty notes within the v1 length limits.');
  requireInput(!privateText(value), 'Use single-line summaries without credentials, email addresses or controls.');
}

function notes(values, limit) {
  requireInput(Array.isArray(values) && values.length <= 8, 'Expected a list of up to eight entries.');
  for (const value of values) note(value, limit);
}

export function unknownOwner(owner) {
  return owner === null || /^@?(unknown|none|tbd|unassigned|n\/?a|\?)$/i.test(owner.trim());
}

export function readTakeoverInput(file) {
  let data;
  try {
    data = readJson(file);
  } catch {
    throw new InputError('Supply a readable UTF-8 JSON file of at most 16 KiB.');
  }
  const { input, fields } = data;
  record(input, ['version', 'goal', 'source', 'corrections', 'reviewFeedback', 'previous', 'hold', 'next', 'credit']);
  requireInput(input.version === 1, 'Expected takeover input version 1.');
  const { source, previous, next, credit } = input;
  record(source, ['head', 'tree', 'pr', 'thread', 'ref', 'digestState']);
  record(previous, ['owner', 'state', 'work']);
  record(next, ['owner', 'step']);
  record(credit, ['source', 'verifiedAuthors', 'verifiedCoAuthors']);
  const objects = [input, source, previous, next, credit];
  requireInput(objects.reduce((n, obj) => n + Object.keys(obj).length, 0) === fields,
    'Remove duplicate keys or unexpected objects from the input.');

  const fullId = id => typeof id === 'string' && OBJECT_ID.test(id);
  requireInput(fullId(source.head) && (!('tree' in source) || fullId(source.tree)),
    'Use full Git object IDs for head and optional tree.');
  const refs = ['pr', 'thread', 'ref'].filter(key => key in source);
  requireInput(refs.length, 'Identify the source PR, thread or ref.');
  for (const key of refs) note(source[key], 200);
  requireInput(['current', 'stale', 'unknown'].includes(source.digestState), 'Specify the source digest state.');
  requireInput(['completed', 'stopped', 'active', 'unknown'].includes(previous.state), 'Specify the previous run state.');
  if (previous.owner !== null) note(previous.owner, 80);
  note(previous.work);
  note(input.goal);
  notes(input.corrections);
  notes(input.reviewFeedback);
  if (input.hold !== null) note(input.hold);
  note(next.owner, 80);
  requireInput(/^@?[a-z0-9][a-z0-9._-]*$/i.test(next.owner) && !unknownOwner(next.owner),
    'Specify one next owner by handle.');
  note(next.step);
  note(credit.source);
  notes(credit.verifiedAuthors, 80);
  notes(credit.verifiedCoAuthors, 80);
  return input;
}
