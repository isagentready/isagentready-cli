---
name: isagentready
description: CLI for scanning websites for AI agent readiness
tools:
  - scan
  - results
  - checkpoints
  - explain
  - methodology
  - verify
  - rankings
  - monitor
  - schema
---

# IsAgentReady CLI: Agent Guidance

## Quick Start

```bash
# Scan a website (auto-detects JSON when piped)
isagentready scan example.com

# Get results as JSON
isagentready results example.com --json

# Browse rankings
isagentready rankings --grade high --json
```

## Fix Loop

Use these steps to improve a site:

1. Get the failing checkpoints with the full contract fields:
   `isagentready results example.com --failing --json`
2. Read the detail of one checkpoint: `isagentready explain ia.a2a-agent-card --json`
3. Apply the steps in `fix.steps`.
4. Run `verify.command` for a fast check. Then run `isagentready verify ia.a2a-agent-card example.com --rescan --json`. The server caches a scan for about 1 hour, so an unchanged `fail` inside that hour can be the old result.

Each checkpoint has a stable id (`ia.<slug>`) and a legacy id (`4.3`). All commands accept both. In scan results, `id` is the legacy id and `checkpoint_id` is the stable id. A checkpoint that started in methodology `2027-01` has no legacy id: its `id` is the stable id. `--failing` and `--checkpoint` always give the stable id in `checkpoint_id`; the plain `results` output can have only `id` there. When a methodology replaced a checkpoint, `verify` and `results --checkpoint` return the checkpoint that replaced it. Read `checkpoint_id` in the answer.

The contract fields for each checkpoint are `stage` (find, read, act), `strength` (MUST, SHOULD, MAY or null), `evidence_type`, `ar_practice_ids`, `ar_mapping`, `failure`, `fix`, `verify`, `aggregate` and `methodology_version`. These fields are optional. An older server does not send them. In a scan result, `profile_applicability` lists the purpose profiles that use the checkpoint, for example `api_tool_readiness`.

### Verify commands

`verify.command` is a read-only `curl` and `jq` check from the server. The CLI prints it and never runs it. Read the command before you run it. `verify.command` is null when no shell check is possible. `verify.rescan` is always present.

`isagentready verify` exits 5 when the checkpoint applies to the site and its status is fail or partial. It exits 0 in all other cases. Read the `outcome` field: `pass`, `fail`, `not_applicable`, `skipped` or `informational` (a training exposure check `te.1` to `te.5`, which has no score).

## Important Patterns

### Limit response size with `--fields`
Scan results include all checkpoints with details, recommendations, code examples and more. A full result is large. Use `--fields` when you need only some fields. `--failing` already limits the output to the checkpoints to fix. A dot path selects a nested field:

```bash
# Just the score and grade
isagentready results example.com --json --fields domain,overall_score,letter_grade

# Category labels and checkpoint status only
isagentready results example.com --json --fields domain,categories.label,categories.checkpoints.id,categories.checkpoints.status

# Failing checkpoints with the reason. `failure` is optional, so read `details` too
isagentready results example.com --failing --json --fields categories.checkpoints.checkpoint_id,categories.checkpoints.failure,categories.checkpoints.details
```

### `--dry-run` validates a URL without a scan
The `scan` command starts a real HTTP scan that takes 15-30 seconds. Use `--dry-run` when the URL comes from untrusted input or when you must not start a scan:

```bash
isagentready scan example.com --dry-run
```

### Use `--no-poll` for async workflows
If you do not need to wait for results, use `--no-poll`. The CLI starts the scan and stops immediately:

```bash
isagentready scan example.com --no-poll --json
# Later:
isagentready results example.com --json
```

### Use `--page-all` for complete rankings data
Stream all ranked websites as NDJSON (one JSON object per line):

```bash
isagentready rankings --page-all --fields domain,overall_score,letter_grade
```

### Use `monitor` for a site with a monitor
`monitor` reads and changes the monitor of a site that the user owns. It needs `ISAGENTREADY_SITE_ID` and `ISAGENTREADY_TOKEN`.

```bash
isagentready monitor status --json --fields state,violations   # Exit 5 for failed, 3 for scan_failed
isagentready monitor history --json --fields runs.id,runs.conclusion
```

- Read `state`: `passed`, `pending`, `failed` or `scan_failed`. `pending` exits 0 and is not a pass.
- Never put the token in an argument, a log or a file under version control. Use the variable or `--token-stdin`.
- A command that changes something needs `--yes`. Add it only when the user asked for this change. `delete`, `rotate-secret` and `remove-channel` cannot be undone.
- `set-policy` replaces the active policy and all of its exceptions. Run `monitor policy` first, and send each exception that must stay.
- `create`, `rotate-secret` and `add-channel webhook` write a secret to a new file. The output gives only the path.

### Runtime introspection
Use the `schema` command to discover available commands and parameters:

```bash
isagentready schema          # Full CLI schema as JSON
isagentready schema scan     # Schema for scan command only
isagentready schema monitor  # Schema for the monitor commands
```

The schema also gives the exit codes and the output JSON shape of each command.

## Output Modes

- **TTY (interactive terminal):** Human-friendly colored output with progress spinners
- **Non-TTY (piped/redirected):** JSON output. You do not need the `--json` flag
- **`OUTPUT_FORMAT=json`:** Environment variable to force JSON output
- **`--output json|text`:** Explicit output format override

## Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | General error (network, API error) |
| 2 | Validation error (invalid input, or a `monitor` change without `--yes`) |
| 3 | Scan failed |
| 4 | Not found (no scan for the domain, an unknown checkpoint id, or a site ID and token that do not match) |
| 5 | `verify`: the checkpoint applies to the site and its status is fail or partial (`outcome` is `fail`). `monitor status`: a required check is below its minimum (`state` is `failed`) |

## Invariants

- Domains are automatically normalized (lowercase, no www, no trailing slash)
- URLs without a protocol are assumed to be `https://`
- The server caches scan results for about 1 hour. A repeated scan can return cached data, also with `verify --rescan`.
- Rankings are sorted by score (descending) by default
- The API is rate-limited (100 requests per IP per hour, and every poll counts). On HTTP 429 the JSON error has `retry_after` in seconds: wait that long, then retry. `scan` waits the server poll hint between polls and waits out a short 429 by itself.
- All timestamps are UTC ISO 8601

## Methodology and Scoring

- **Checkpoints:** a versioned set. Run `isagentready checkpoints` for the live list.
- **Stages:** Find, Read and Act, from the [agentready.org](https://www.agentready.org/) spec.
- **Strength and stage do not change the score.** The spec is separate from the scoring weights.
- **Score:** 0-100 (weighted average of the categories that apply)
- **Categories in JSON:** the five `categories` of a scan hold the evidence. Under methodology `2027-01` their `weight` is 0, because four headline categories make the score. Read `overall_score` for the score. `issues` lists the findings of all evidence, also the ones that do not change the score. A checkpoint with `score_role` `bonus` or `informational` does not change the score. `GET /api/v2/scans/{domain}/report` gives the headline categories and the gain of each finding.
- **Weights and grade bands:** run `isagentready methodology --scoring`.
- **Changes:** run `isagentready methodology --changelog`.
- **Fail rates:** `aggregate.rates` comes from the latest published benchmark. `aggregate.benchmark_version` names it.
