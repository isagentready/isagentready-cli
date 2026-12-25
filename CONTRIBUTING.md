# Contributing

Thanks for contributing.

## Local Development

1. Install dependencies: `pnpm install`
2. Run tests: `pnpm test`
3. Run type checks: `pnpm typecheck`
4. Build: `pnpm build`
5. Check the TLA-ts models: `pnpm models` (see `tla/README.md`)

## Pull Requests

- Keep changes focused and small.
- Add or update tests for behavior changes.
- Update `README.md` when user-facing behavior changes.
- Use clear commit messages (Conventional Commits preferred).

## Release Notes

If your change affects users, include a short changelog-style summary in the PR description.

## Release

The release workflow is in `.agents/skills/isagentready-cli-release/SKILL.md`. The repo has no `.claude/skills/` copy. Link the skill into your client to call it as `/isagentready-cli-release`.
