# TLA-ts models

These models check the CLI with [TLA-ts](https://tla-ts.com). A model lists the actions of a user, the server and the clock. The tool tries each order of these actions and checks each rule after each step.

The models call the real code in `src/` and `scripts/`. Each model supplies the server and the clock itself, so a check sends no request.

## Run

```bash
pnpm models              # all models, one after the other
pnpm models poll sdk     # only these models
pnpm models --jobs 4     # four at the same time, as in CI
```

For a violated rule, the output shows the shortest list of steps that causes it.

## Models

| Model | Subject |
| --- | --- |
| `checkpoints` | `verify` and `results --failing` when a new scan completes during the command |
| `format` | The text output of `results`, `checkpoints` and `explain` |
| `ids` | Stable, legacy and replaced checkpoint ids |
| `output` | `--fields` and the removal of control characters |
| `placeholders` | The values that go into a verify command for a shell |
| `poll` | The waits, the deadline and the errors of the scan poll |
| `rankings` | `rankings --page-all` within the hourly limit, and during a new scan |
| `release` | Versions and release notes over a series of releases |
| `retry-after` | The wait that a 429 answer gives |
| `scan-exit-code` | The exit codes of `scan` and `verify --rescan` |
| `sdk` | The errors of each SDK method |
| `validate` | Domains, scan URLs and checkpoint ids |

`host.ts` replaces `URL`, `URLSearchParams` and `AbortController`, which the tool does not have.

## Rule names

Each exported function that returns a boolean is a rule. A normal rule must hold in each state. Two prefixes turn this around:

- `reaches...` must be violated. The violation proves that the search gets to that case. Without it, a model that does nothing also passes.
- `known...` must be violated. It describes a defect that we know and did not fix. When you fix the defect, remove `known` from the name.

Put these rules at the end of the file. When one state violates two rules, the tool reports only the first one in the file.

`pnpm models` fails when a rule does the opposite, when a normal rule stands too low, when the tool skips an action, or when the search is not complete.

## Limits

- A pass is valid only for the inputs in the model. Add an input to the type of the action to check it.
- `src/index.ts` starts the CLI when it loads, so a model cannot import it. `scan-exit-code` has a copy of the `scan` action, and `rankings` has a copy of the `--page-all` loop. When you change that code in `src/index.ts`, change the copy too.
- `poll` does not mix `Retry-After: 0` with each other answer in one poll. That search takes too long.
