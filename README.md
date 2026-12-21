# handoffpack

Zero-dependency Node 24 ESM CLI to build structured Git repository handoff prompts across Codex, Antigravity, and Claude, and verify post-handoff repository state.

## Features

- **`handoffpack build`**: Inspects a Git repository (`branch`, `HEAD` SHA, recent commits, `git status --short`, `git diff --stat`, modified/untracked files, and `package.json` scripts) and generates a copy-paste Markdown or `--json` handoff prompt with Windows `.cmd` verification commands and workspace guardrails.
- **`handoffpack takeover`** reviews a proposed transfer of an existing PR, thread or branch against the local checkout. It preserves contributor credit and flags work that needs reconciliation.
- **`handoffpack verify`**: Checks post-handoff working tree cleanliness (`--expect-clean`) and runs a verification command (`--cmd`) inside the repository.

## Requirements

- Node.js 24+
- Git on `PATH`

## Takeover Quick Start

`handoffpack takeover [repoDir] --input <file.json> [--json]` defaults to the current directory. It only recommends a next step. It never claims a thread, starts work, runs supplied commands, writes Git state or publishes anything.

Run this example in PowerShell from a clean HandoffPack checkout. It uses the current commit and sample owners. For a real transfer, keep the IDs captured at the source. Replacing them with the destination IDs would hide drift.

```powershell
$notes = Join-Path $env:TEMP ("takeover-" + [guid]::NewGuid() + ".json")
$handoff = @{
  version = 1
  source = @{
    ref = "HEAD"
    head = (git --no-optional-locks -c core.fsmonitor=false rev-parse --verify HEAD)
    tree = (git --no-optional-locks -c core.fsmonitor=false rev-parse --verify 'HEAD^{tree}')
    digestState = "current"
  }
  goal = "Review the handoff report"
  corrections = @("Keep the original goal visible")
  reviewFeedback = @("Check the held case too")
  previous = @{
    owner = "agent-1"
    state = "stopped"
    work = "Prepared the first example"
  }
  hold = $null
  next = @{
    owner = "agent-2"
    step = "Compare the reported HEAD with the source"
  }
  credit = @{
    source = "Original example from the local branch"
    verifiedAuthors = @()
    verifiedCoAuthors = @()
  }
}
$handoff | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $notes -Encoding utf8
node ./bin/handoffpack.js takeover . --input $notes
node ./bin/handoffpack.js takeover --input $notes --json
```

Try a held transfer with the same source IDs. The original goal and ordered corrections stay visible.

```powershell
$handoff.source.thread = "review-7"
$handoff.previous.state = "unknown"
$handoff.hold = "Confirm that the first owner stopped"
$handoff.corrections += "Keep pending edits with their original owner"
$handoff | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $notes -Encoding utf8
node ./bin/handoffpack.js takeover . --input $notes --json
```

### Takeover input v1

Use a UTF-8 JSON object of at most 16 KiB. The example shows every required field. Unknown or duplicate fields are errors. Use single-line summaries up to 500 UTF-16 units each and lists of up to eight entries. Keep logs, credentials and email addresses out of the file. Screening catches common patterns only.

| Field | Contract |
| --- | --- |
| `version`, `goal`, `corrections`, `reviewFeedback` | Supply the number `1`, the original goal and two lists in chronological order. Use empty lists when appropriate. |
| `source` | Include at least one of `pr`, `thread` or `ref` as text up to 200 units each. Use a full 40 or 64 digit hexadecimal `head` and optionally `tree`. Set `digestState` to `current` only after checking the latest instructions and feedback. Otherwise use `stale` or `unknown`. |
| `previous`, `hold` | Give the previous `owner` label up to 80 units or `null`, a `work` summary and a `state` of `stopped`, `completed`, `active` or `unknown`. At the top level set `hold` to a reason or explicitly to `null`. |
| `next` | Name one `owner` handle up to 80 units and a single proposed `step` or proof. Handles start with a letter or digit, optionally preceded by `@`, and allow ASCII letters, digits, dots, underscores and hyphens. |
| `credit` | Give the original `source` credit and lists of `verifiedAuthors` and `verifiedCoAuthors` as names or handles up to 80 units each. Supply only identities you verified. Use `[]` for missing credit lists. |

### Reading the result

- **0** returns `recommend` only for a clean match, current summary, known prior owner, stopped or completed run and no hold.
- **2** returns `hold` with every reason in `reconcile`. Preserve pending edits and resolve the reasons before reassessing.
- **1** reports an input or inspection error. With `--json` it emits `decision = "error"` on stdout. Text errors go to stderr.

The report separates `inherited` work from the proposed `next` step. `checkout` records the observed HEAD, commit tree and staged, unstaged and non-ignored untracked counts. Each group samples up to 20 paths of at most 240 units each. A file can appear in both tracked groups. `matches.tree` is null when omitted. Source history, run state and credit come from the caller. No remote or agent is queried.

Use a trusted Git installation and a stable local checkout. Inspection disables optional index writes, hooks, fsmonitor and external clean filters. It stops on Git diagnostics, required filter failures, submodules, skipped or assume-unchanged entries, or a changing HEAD. Each Git read is limited to 15 seconds and 16 MiB.

## Usage

```powershell
# Show CLI help or version
node ./bin/handoffpack.js --help
node ./bin/handoffpack.js --version

# Build a Markdown handoff prompt for Codex, Antigravity, or Claude
node ./bin/handoffpack.js build . --target antigravity --task "Add retry backoff to API client"

# Write handoff prompt to a file or emit JSON
node ./bin/handoffpack.js build "D:\Codex\Projects\my-app" --target claude --out handoff.md
node ./bin/handoffpack.js build . --json

# Verify clean working tree and test suite after handoff
node ./bin/handoffpack.js verify . --expect-clean --cmd "npm.cmd test" --json
```

## Development and Testing (Windows PowerShell)

Use `npm.cmd` in Windows PowerShell to avoid `.ps1` execution policy blocks:

```powershell
node --test
npm.cmd test
```

## License

MIT
