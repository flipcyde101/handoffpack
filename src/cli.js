import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildHandoffPack, verifyHandoffRepo } from './handoffpack.js';

const pkgUrl = new URL('../package.json', import.meta.url);
const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf8'));

export const HELP_TEXT = `handoffpack v${pkg.version}
Generate structured Git repo handoff prompts and verify post-handoff state.

Usage:
  handoffpack build [repoDir] [--target codex|antigravity|claude] [--task <text>] [--out <file>] [--json]
  handoffpack verify [repoDir] [--expect-clean] [--expect-sha <sha>] [--cmd <testCmd>] [--timeout-ms <ms>] [--json]
  handoffpack --help | --version

Commands:
  build    Inspect a Git repository and emit a copy-paste Markdown (or JSON)
           handoff pack with Windows .cmd verification commands and guardrails.
  verify   Verify post-handoff revision, working tree cleanliness, and optional test command.

Options:
  --target <agent>   Target agent profile: codex (default), antigravity, claude
  --task <text>      Task summary to embed in the handoff prompt
  --out <file>       Write handoff output to file path
  --expect-clean     Fail verify if git working tree has uncommitted/untracked files (before or after --cmd)
  --expect-sha <sha> Require HEAD to match this exact full 40- or 64-character Git SHA
  --cmd <command>    Run time-bounded verification shell command inside repoDir during verify
  --timeout-ms <ms>  Timeout in milliseconds for --cmd (default: 120000)
  --json             Emit structured JSON output
  -h, --help         Show help
  -v, --version      Show version
`;

function formatVerifyHuman(report) {
  const lines = [];
  lines.push(`Verify: ${report.repoDir} (${report.branch} @ ${report.headSha.slice(0, 7)})`);
  if (report.expectSha) {
    lines.push(
      `Expected SHA: ${report.expectSha} (${report.shaPassed ? 'PASS' : `FAIL, actual ${report.headSha}`})`,
    );
  }
  lines.push(
    `Working tree: ${report.clean ? 'CLEAN' : `DIRTY (${report.modifiedFiles.length} file(s))`}${
      report.expectClean ? (report.cleanPassed ? ' [PASS]' : ' [FAIL --expect-clean]') : ''
    }`,
  );
  if (report.cleanBefore && !report.cleanAfter) {
    lines.push('  Note: working tree became dirty after verification command ran.');
  }
  if (!report.clean && report.modifiedFiles.length > 0) {
    for (const file of report.modifiedFiles) {
      lines.push(`  - ${file}`);
    }
  }
  if (report.commandSkipped) {
    lines.push('Command: SKIPPED (HEAD SHA did not match --expect-sha)');
  } else if (report.commandResult) {
    const c = report.commandResult;
    const detail = c.timedOut
      ? `timed out after ${c.timeoutMs}ms, ${c.durationMs}ms`
      : `exit ${c.exitCode}, ${c.durationMs}ms`;
    lines.push(`Command "${c.command}": ${c.passed ? 'PASS' : 'FAIL'} (${detail})`);
    if (!c.passed && c.error) {
      lines.push(c.error);
    }
    if (!c.passed && c.stderr) {
      lines.push(c.stderr);
    }
  }
  lines.push(`Result: ${report.ok ? 'PASS' : 'FAIL'}`);
  return lines.join('\n');
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout || ((msg) => process.stdout.write(`${msg}\n`));
  const stderr = io.stderr || ((msg) => process.stderr.write(`${msg}\n`));

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        target: { type: 'string' },
        task: { type: 'string' },
        out: { type: 'string' },
        'expect-clean': { type: 'boolean', default: false },
        'expect-sha': { type: 'string' },
        cmd: { type: 'string' },
        'timeout-ms': { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (err) {
    stderr(`Error: ${err.message}`);
    return 1;
  }

  const { values, positionals } = parsed;

  if (values.version) {
    stdout(pkg.version);
    return 0;
  }

  const command = positionals[0];
  if (values.help || !command || command === 'help') {
    stdout(HELP_TEXT.trimEnd());
    return 0;
  }

  try {
    if (command === 'build') {
      const repoDir = positionals[1] || process.cwd();
      const pack = buildHandoffPack({
        repoDir,
        target: values.target || 'codex',
        task: values.task,
      });

      let outFile = null;
      if (values.out) {
        outFile = path.resolve(values.out);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        const filePayload =
          values.json && outFile.toLowerCase().endsWith('.json')
            ? `${JSON.stringify(pack, null, 2)}\n`
            : pack.markdown;
        fs.writeFileSync(outFile, filePayload, 'utf8');
      }

      if (values.json) {
        stdout(JSON.stringify(outFile ? { ...pack, outFile } : pack, null, 2));
      } else if (outFile) {
        stdout(`Wrote handoff pack (${pack.target}) to ${outFile}`);
      } else {
        stdout(pack.markdown.trimEnd());
      }
      return 0;
    }

    if (command === 'verify') {
      const repoDir = positionals[1] || process.cwd();
      const report = verifyHandoffRepo({
        repoDir,
        expectClean: values['expect-clean'],
        expectSha: values['expect-sha'],
        cmd: values.cmd,
        timeoutMs: values['timeout-ms'],
      });

      if (values.json) {
        stdout(JSON.stringify(report, null, 2));
      } else {
        stdout(formatVerifyHuman(report));
      }
      return report.ok ? 0 : 1;
    }

    stderr(`Error: Unknown command "${command}". Run "handoffpack --help" for usage.`);
    return 1;
  } catch (err) {
    if (values.json) {
      stdout(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      stderr(`Error: ${err.message}`);
    }
    return 1;
  }
}
