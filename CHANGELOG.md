# Changelog

## Unreleased

## [0.5.0](https://github.com/isagentready/isagentready-cli/compare/v0.4.1...v0.5.0) (2026-12-22)

### Breaking Changes

These changes apply to the types of `isagentready/sdk`. The old types did not match the server answers.

* `ScoringDocument` has `category_weights` and `grade_bands` with `min_score`. It had `categories` and bands with `min` and `max`. In its `checkpoints`, `max_score` can be null.
* `CheckpointList` has `count`. It had `total`.
* `ScanResult.stage_summary` is an object with the status counts of each stage. It was a list.
* `Checkpoint.details` and `Failure.message` can be null.
* `Client` has the new method `getScanReport`. Add it to your own implementation of this interface.

### Features

* show the four headline categories, the weight of each scored category and the largest gains in `scan` and `results` for a scan under methodology `2027-01`.
* show why the scanner could not read a site, and the action that solves it.
* add `getScanReport` to the SDK for report contract 4.0.

### Bug Fixes

* remove control characters of server texts from the text output, so page content cannot send escape sequences to the terminal.
* accept a methodology version without a day, such as `2027-01`, in `--version`.
* show the category weights and grade bands in `methodology --scoring`.
* read from report 4.0 if a checkpoint applies to the site, in `verify`, `results --failing` and `results --checkpoint`. `verify` exited 5 for a checkpoint that does not apply under methodology `2027-01`.
* remove the findings that do not apply to the site from `issues` in `results --failing --json`.
* exit 1, not 4, when the checkpoint catalog gives a server error or a rate limit.
* print a failing checkpoint for which the server sends no details. The command stopped with an error.
* find a checkpoint by its stable id in `verify` and `results --checkpoint`. The server sends this id in `checkpoint_id`.
* follow a retired checkpoint id to the checkpoint that replaced it.
* put the checkpoints that change the score first in `results --failing`.
* end the fix loop in `CONTEXT.md` with `verify --rescan`, because a plain `verify` can read a cached scan from before the fix.
* remove the stale version line from the `CONTEXT.md` front matter.
* get 100 sites per request with `rankings --page-all`. The command got 25, so it stopped at the hourly request limit before the end of the list.
* exit 3 when a scan fails in `scan` and `verify --rescan`. Both commands exited 1.
* accept a host that starts with `http`, such as `httpbin.org`, and a scheme in capitals, such as `HTTPS://example.com`.
* refuse a URL with another scheme, such as `ftp://example.com`. The CLI sent `https://ftp//example.com`.
* remove `www.` from a domain in capitals or after a space.
* wait at least one second after a rate limit in `scan`. With `Retry-After: 0`, the command polled without a wait.
* leave out a list of texts when `--fields` asks for a field inside it, such as `ar_practice_ids.name`. The output had `null` for each text.
* give the error kind `network` in the SDK when the connection breaks inside the body. The kind was `operation`.
* show no legacy id in `checkpoints` and `explain` for a checkpoint that has none.

## [0.4.1](https://github.com/BartWaardenburg/isagentready-cli/compare/v0.4.0...v0.4.1) (2026-11-02)

### Bug Fixes

* cancel the active polling wait when the SDK operation times out, so Node can exit immediately.
* resume an accepted npm publication during its visibility delay without hiding authentication failures.

## [0.4.0](https://github.com/BartWaardenburg/isagentready-cli/compare/v0.3.0...v0.4.0) (2026-10-30)

### Features

* add the `isagentready/sdk` import with a typed client for public API reads, scan creation and polling. Methods return a Result and each client has its own origin and transport.

### Bug Fixes

* keep unavailable headline and category scores distinct from measured zeroes in text output and SDK types.
* accept HTTP-date Retry-After values and use a valid JSON retry hint when a rate-limit response has no header.
* reject malformed catalog responses instead of returning an invented empty list.
* validate every polling response, preserve canceled reports and stop canceled operations.
* enforce the polling deadline across requests, response decoding and waiting.
* use the published `isagentready` package name in installation instructions.

## [0.3.0](https://github.com/BartWaardenburg/isagentready-cli/compare/v0.2.2...v0.3.0) (2026-10-23)


### Bug Fixes

* give clearer verify and explain messages on the current server ([58684c2](https://github.com/BartWaardenburg/isagentready-cli/commit/58684c212edbdfe6c4664de037d694e9a00a6dcb))
* handle te ids, non-applicable checkpoints and unsafe placeholder values ([5018f52](https://github.com/BartWaardenburg/isagentready-cli/commit/5018f5252e8ad4eeddcd2ef57ad99e31f4e8ff4f))


### Features

* add the `checkpoints` command. It lists the checkpoint definitions with stable id, legacy id, stage, strength and AR mapping. Filters: `--stage`, `--strength`, `--category`, `--ar` and `--version`.
* add the `explain <id>` command. It shows why a checkpoint matters, the fix steps, the verify command, the agentready.org mapping and the benchmark fail rate.
* add the `methodology` command with `--version`, `--changelog` and `--scoring`. `--changelog` covers all versions, so it cannot be used with `--version` or `--scoring`.
* add the `verify <id> <domain>` command. It shows the status of one checkpoint and prints the read-only verify command. The CLI never runs the command. The exit code is 5 when the checkpoint applies to the site and its status is fail or partial. The `outcome` field tells an agent why the exit code is 0: `pass`, `not_applicable`, `skipped` or `informational`.
* `explain`, `verify` and `results --checkpoint` accept the training exposure ids `te.1` to `te.5`. `verify` and `results --checkpoint` find these checks in `training_exposure.checks`.
* add `--failing` and `--checkpoint <id>` to `results`. `--failing` leaves out checkpoints that do not apply to the site.
* `--fields` accepts dot paths, for example `categories.checkpoints.status`.
* the text output shows the stable id, stage and strength of failing checkpoints. `--verbose` adds fix steps and verify commands. The default output has the same length as before.
* `schema` lists the exit codes and the output JSON shape of each command.
* all checkpoint contract fields are optional, so the CLI works with servers that do not send them.
* the CLI fills `{domain}` and `{origin}` in a verify command only with a strict host name or origin. For any other value the placeholder stays in the command.

### Breaking Changes

* options after a subcommand now belong to that subcommand. This lets `methodology --version` select a methodology version. As a result, `isagentready results example.com --version` now gives an unknown option error. Use `isagentready --version` for the CLI version.

## [0.2.2](https://github.com/BartWaardenburg/isagentready-cli/compare/v0.2.1...v0.2.2) (2026-10-09)


### Bug Fixes

* respect Retry-After when polling and on rate limits ([#1](https://github.com/BartWaardenburg/isagentready-cli/issues/1)) ([392cc9a](https://github.com/BartWaardenburg/isagentready-cli/commit/392cc9a99154ee8c9b9ecce077be027fbd0cffb9))

## [0.2.1](https://github.com/BartWaardenburg/isagentready-cli/compare/v0.2.0...v0.2.1) (2026-03-06)


### Bug Fixes

* resolve 5 bugs found during exhaustive CLI option testing ([c73f596](https://github.com/BartWaardenburg/isagentready-cli/commit/c73f596a67f9d82e1ddca5d3b8c46ed28316ebc5))

# 0.2.0 (2026-03-06)


### Features

* initial release — AI agent readiness CLI ([c912e82](https://github.com/BartWaardenburg/isagentready-cli/commit/c912e82f76e21e001736fbdeb579a854e71bccf9))
