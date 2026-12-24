# isagentready

Scan any website for AI agent readiness from your terminal. Get scores, letter grades, and fix steps for each checkpoint. Run `isagentready checkpoints` for the live list of checkpoints.

Built for both humans and AI agents. When you pipe the output, the CLI changes to JSON output.

```
$ isagentready scan example.com

  A   example.com  96/100
  Scanned in 1.7s

  Categories

  ███████████████ 100%  Access and discovery (35% weight)
  ██████████████░  93%  Readable content (35% weight)
  ███████████████ 100%  Interaction (15% weight)
  ███████████████ 100%  Agent interfaces (15% weight)
```

## Install

```bash
npm install -g isagentready
```

Or use directly with npx:

```bash
npx isagentready scan example.com
```

## SDK

The same package also provides a typed SDK for Node.js 18 and later. Import
`isagentready/sdk` to use it without starting the CLI.

```bash
npm install isagentready
```

```javascript
import { createClient } from "isagentready/sdk";

const client = createClient();
const result = await client.getCheckpoint("ia.robots-txt");

if (result.ok) {
  console.log(result.data.name, result.data.fix?.summary);
} else {
  console.error(result.error.message, result.error.retryAfter);
}
```

Each method returns `{ ok: true, data }` or `{ ok: false, error }`. Errors
include `kind`, `message`, HTTP `status` when available, and a `retryAfter`
wait in seconds when the server supplies one. The SDK checks response envelopes;
it does not certify report content or execute checkpoint verification commands.
Unavailable scores remain `null`, distinct from measured zeroes.

Use `getScanResults(domain, { contract: true })` to read a cached report.
`getScanReport(domain)` reads the headline categories, their weights and the ranked
findings of a scan under methodology `2027-01`. An older scan gives HTTP status 409.
`listCheckpoints`, `getCheckpoint`, `getMethodology`,
`getMethodologyChangelog`, `getMethodologyScoring` and `getRankings` read the
public API. These calls need no API key. `getScanResults` accepts
`{ failing: true }`, and `listCheckpoints` accepts the CLI's catalog filters.

```javascript
const started = await client.startScan("https://example.com");
if (started.ok) {
  const report = await client.pollUntilComplete(started.data.domain, undefined, {
    firstWaitSeconds: started.data.retry_after,
  });
  if (report.ok) console.log(report.data.overall_score);
}
```

### Monitoring

`createMonitoringClient` reads and changes the monitor of one site. The token goes only
to the monitoring routes. Read it from the environment or a secret store.

```javascript
import { createMonitoringClient } from "isagentready/sdk";

const monitor = createMonitoringClient({
  siteId: process.env.ISAGENTREADY_SITE_ID,
  token: process.env.ISAGENTREADY_TOKEN,
});
const status = await monitor.getStatus();
if (status.ok && status.data.state === "failed") {
  console.log(status.data.violations);
}
```

A failed check is a result with `ok: true` and `state: "failed"`. The client also has
`getSite`, `getPolicy`, `listRuns`, `getRunDiff`, `verifyOwnership`, `updateSite`,
`createPolicy`, `createChannel`, `rotateChannelSecret`, `deleteChannel` and `deleteSite`.
`createMonitoringSite({ url })` and `recoverMonitoringSite(siteId)` need no token. The
result of `createMonitoringSite` holds the token, which the server sends one time.
An error can also hold the `code` of the server and the `details` of a refused request.

### Quota and transport

Starting and polling scans consume API quota. Polling checks every response,
respects server wait hints and aborts after five minutes, including stalled
requests and response decoding. Set a separate origin or fetch-compatible transport
with `createClient({ baseUrl, fetch })`; each client keeps its own configuration.
`baseUrl` must be an HTTP(S) origin without credentials, a path, query or fragment.

## Commands

### `isagentready scan <url>`

Scan a website and wait for results.

```bash
isagentready scan example.com
isagentready scan https://example.com --verbose      # Show all checkpoints, fix steps and verify commands
isagentready scan example.com --json                 # Machine-readable JSON output
isagentready scan example.com --dry-run              # Validate URL without scanning
isagentready scan example.com --no-poll              # Start scan without waiting
isagentready scan example.com --fields domain,overall_score,letter_grade
```

### `isagentready results <domain>`

Get the latest scan results for a domain.

```bash
isagentready results example.com
isagentready results example.com --verbose
isagentready results example.com --json --fields domain,overall_score,letter_grade
isagentready results example.com --failing                       # Only fail and partial checkpoints that apply
isagentready results example.com --checkpoint ia.a2a-agent-card  # One checkpoint (stable or legacy id)
```

For a scan under methodology `2027-01`, the text output shows the four headline categories, the weight of each scored category, and the findings with the largest gain first. `--verbose` puts the checkpoints that do not change the score in their own groups. A scan under an older methodology keeps its five categories and weights.

The JSON output is the response of `GET /api/v1/scan/{domain}`. Its five `categories` hold the evidence. Their `weight` is 0 for a scan under methodology `2027-01`. Its `issues` list the findings of all evidence, also the ones that do not change the score. For the headline categories and the gain of each finding, call `getScanReport` of the SDK or read `GET /api/v2/scans/{domain}/report`.

For such a scan, `--failing`, `--checkpoint` and `verify` also read that report. It decides if a checkpoint applies to the site, so they need one more request. Without this report they exit 1.

`--checkpoint` and `verify` accept each id of a checkpoint. When a methodology replaced a checkpoint, they show the checkpoint that replaced it.

For failing checkpoints, the text output shows the stable id, the stage and the strength. `--verbose` adds the fix steps and the verify command.

### `isagentready checkpoints`

List the checkpoint definitions of the current methodology: stable id, legacy id, stage (Find, Read, Act), strength (MUST, SHOULD, MAY) and name.

```bash
isagentready checkpoints
isagentready checkpoints --stage act --strength MUST
isagentready checkpoints --category agent_protocols --json
isagentready checkpoints --ar AR-FIND-01
```

### `isagentready explain <id>`

Show one checkpoint: why it matters, the fix steps, the verify command, the [agentready.org](https://www.agentready.org/) practice mapping and the fail rate in the latest benchmark. The id can be a stable id (`ia.robots-txt`) or a legacy id (`1.1`, or `te.1` for a training exposure check).

```bash
isagentready explain ia.a2a-agent-card
isagentready explain 4.3 --json
```

### `isagentready methodology`

Show the versioned methodology. The scoring weights are a separate document.

```bash
isagentready methodology                       # Current version, stages, latest change
isagentready methodology --version 2027-01     # One version. An older one has a full date: 2026-10-30
isagentready methodology --changelog
isagentready methodology --scoring             # Category weights and grade bands
```

### `isagentready verify <id> <domain>`

Get the status of one checkpoint and print its read-only verify command. The CLI prints the command for you to run. It never runs the command. The exit code is 5 when the checkpoint applies to the site and its status is fail or partial. In all other cases the exit code is 0. The `outcome` field in the JSON output tells you why: `pass`, `fail`, `not_applicable`, `skipped` or `informational`.

```bash
isagentready verify ia.a2a-agent-card example.com
isagentready verify ia.a2a-agent-card example.com --rescan   # Start a new scan first
```

### `isagentready rankings`

Browse the AI agent readiness leaderboard.

```bash
isagentready rankings
isagentready rankings --page 2 --per-page 10
isagentready rankings --grade high                   # Score 75 or more: grade A or B
isagentready rankings --search "example"
isagentready rankings --sort newest --json
isagentready rankings --page-all --fields domain,overall_score   # Stream all as NDJSON
```

### `isagentready monitor`

Read and change the monitor of a site that you own. The server scans the site on a schedule and compares each scan with a policy. See [the readiness check for CI](https://github.com/isagentready/isagentready/blob/main/docs/features/readiness-badge.md#ci-flow) for the rules of a policy.

```bash
export ISAGENTREADY_SITE_ID=123e4567-e89b-42d3-a456-426614174000
export ISAGENTREADY_TOKEN="$(cat isagentready.token)"

isagentready monitor status                          # Result of the latest run, for a CI job
isagentready monitor site                            # Status, schedule, policy version and channels
isagentready monitor policy                          # Active policy
isagentready monitor history --limit 10              # Runs, newest first
isagentready monitor diff <run ID>                   # Changes between the baseline and one run
```

`monitor status` gives the result in the exit code and in the `state` field:

| `state` | Exit code | Meaning |
|---|---|---|
| `passed` | 0 | No required check failed |
| `pending` | 0 | The next scan is not complete |
| `failed` | 5 | A required check is below its minimum |
| `scan_failed` | 3 | The latest scan failed or has no score |

Exit code 4 is an HTTP 404. An unknown site, a wrong token, an expired proof and a site before its first run give the same answer.

**The token.** Set `ISAGENTREADY_TOKEN`, or send the token to stdin with `--token-stdin`. No option takes the token itself, because other users of a machine can see the arguments of a process. The CLI never prints a token. `--site <id>` replaces `ISAGENTREADY_SITE_ID`.

Set up a monitor:

```bash
isagentready monitor create example.com --token-file isagentready.token
# Publish the challenge at the proof URL. Set the site ID and the token as above. Then:
isagentready monitor verify-ownership
isagentready monitor set-policy --baseline <scan ID> --require ia.robots-txt --require 1.3=partial
isagentready monitor update --schedule daily
```

The other changes:

```bash
isagentready monitor update --pause                  # Also removes the schedule
isagentready monitor update --resume --schedule weekly
isagentready monitor add-channel email owner@example.com
isagentready monitor add-channel webhook - --secret-file hook.secret --yes < webhook-url.txt
isagentready monitor rotate-secret <channel ID> --secret-file new-hook.secret
isagentready monitor remove-channel <channel ID>
isagentready monitor recover                         # Sends a recovery e-mail to the owner
isagentready monitor delete <site ID>                # Permanent. Takes the site only as an argument
```

- Each command that changes something asks for a confirmation. A script needs `--yes`. Without a terminal and without `--yes`, the command sends no request and exits 2.
- The server shows a token or a signing secret one time. The CLI writes it to a new file that only you can read. It never writes over a file.
- `set-policy` replaces the active policy and all of its exceptions. Add each exception again with `--exception "<id>,<expiry>,<reason>"`.
- A webhook gets a verification event and must answer with a 2xx status. Without it, the channel stays `pending`, or becomes `disabled` after a 410, and gets no alerts. `rotate-secret` sends the event again.
- For a safe retry of `set-policy` or `add-channel`, give both calls the same `--request-id <uuid>`.

### `isagentready schema [command]`

Dump CLI schema as JSON for runtime introspection by AI agents.

```bash
isagentready schema              # Full CLI schema
isagentready schema scan         # Schema for scan command only
isagentready schema monitor      # Schema for the monitor commands
```

The schema also describes the output JSON shape of each command.

## Agent-friendly features

This CLI follows the patterns from [Rewrite Your CLI for AI Agents](https://justin.poehnelt.com/posts/rewrite-your-cli-for-ai-agents/):

### Auto-detect non-TTY

When you pipe or redirect stdout, the CLI writes JSON. You do not need the `--json` flag:

```bash
# Piped: JSON output
isagentready results example.com | jq '.overall_score'

# Interactive terminal: colored text output
isagentready results example.com
```

### Output format control

```bash
--json                       # Explicit JSON flag
--output json|text           # Explicit format override
OUTPUT_FORMAT=json           # Environment variable
```

### Field masks

Limit response size to stay within context windows:

```bash
isagentready results example.com --fields domain,overall_score,letter_grade
isagentready results example.com --failing --fields domain,categories.checkpoints.checkpoint_id,categories.checkpoints.failure,categories.checkpoints.details
```

`failure` is not present for each checkpoint. `details` always has a text or null.

A dot path selects a nested field. A path step into an array applies the rest of the path to each element.

### NDJSON streaming

Stream all ranked websites as newline-delimited JSON:

```bash
isagentready rankings --page-all --fields domain,overall_score | wc -l
```

### Dry run

Validate inputs without hitting the API:

```bash
isagentready scan example.com --dry-run
```

### Runtime introspection

AI agents can discover capabilities at runtime:

```bash
isagentready schema          # All commands as JSON
isagentready schema scan     # Single command schema
```

### Input validation

All inputs are validated against adversarial patterns (path traversal, control characters, URL-encoded sequences, embedded query params).

### Meaningful exit codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | General error (network, API) |
| 2 | Validation error (invalid input) |
| 3 | Scan failed |
| 4 | Not found |
| 5 | `verify`: the checkpoint applies to the site and its status is fail or partial. `monitor status`: a required check is below its minimum |

### Agent guidance

The package includes `CONTEXT.md`. This file tells AI agents the CLI conventions, invariants and good practices.

## What it checks

The scanner uses a versioned set of checkpoints. Under methodology `2027-01`, an access gate runs first, followed by four headline categories (Agent interfaces applies only when an API or MCP interface is advertised). Additional checkpoints report emerging bonus adoption, experimental protocols, web security hygiene, and AI usage preferences without affecting the headline score. Run `isagentready checkpoints` for the live list, and `isagentready methodology --scoring` for the current category weights.

| Category | Weight | Examples |
|---|---|---|
| Access and discovery | 35% | robots.txt, AI crawler directives, meta robots, XML sitemap, soft-404 hygiene |
| Readable content | 35% | Server-rendered content, heading hierarchy, title, language, semantic structure, alt text, link text, site identity JSON-LD, Schema.org, trust pages |
| Interaction | 15% | Button names, aria-hidden usage, form labels, autocomplete, keyboard navigation, widget state |
| Agent interfaces (when advertised) | 15% | OpenAPI specification and quality, live OpenAPI check, API errors, live MCP verification, agent auth metadata |

## Requirements

- Node.js 18+ (uses native `fetch`)

## License

MIT
