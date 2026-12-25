// Model of a series of releases with `pnpm release`.
// The code under test is scripts/release-lib.mjs, not a copy. The steps are those of scripts/release.mjs:
// bump the version, move the notes in CHANGELOG.md, set the version in package.json, read the notes.
import { bumpVersion, releaseChangelog, releaseNotes, setPackageVersion } from "../scripts/release-lib.mjs";

type Spec = "patch" | "minor" | "major" | "0.10.0" | "0.4.9" | "00.6.0" | "v1.0.0" | "";
type Note = "* fix the poll wait\n" | "### Features\n\n* add `verify`\n";

const REPO_URL = "https://github.com/isagentready/isagentready-cli";
const FIRST_NOTES = "### Bug Fixes\n\n* first fix";

let packageJson = '{\n  "name": "isagentready",\n  "version": "0.5.0",\n  "engines": { "node": ">=18" }\n}\n';
let changelog = `# Changelog\n\n## Unreleased\n\n## [0.5.0](${REPO_URL}/compare/v0.4.1...v0.5.0) (2026-12-22)\n\n${FIRST_NOTES}\n`;
/** The notes under "## Unreleased" that no release has. */
let waiting = "";
/** The releases, with the notes that each one must have. */
let releases: { version: string; notes: string }[] = [{ version: "0.5.0", notes: FIRST_NOTES }];

const versionOf = (text: string): string => (JSON.parse(text) as { version: string }).version;

/** A developer adds a note under "## Unreleased". */
export const addNote = (note: Note): void => {
  if (waiting !== "" || releases.length > 2) return;
  waiting = note;
  changelog = changelog.replace("## Unreleased\n", `## Unreleased\n\n${note}`);
};

/** A developer runs `pnpm release <spec>`. An error stops the release before it writes a file. */
export const release = (spec: Spec): void => {
  if (releases.length > 2) return;
  const previous = versionOf(packageJson);
  let version: string;
  let nextChangelog: string;
  try {
    version = bumpVersion(previous, spec);
    nextChangelog = releaseChangelog(changelog, { version, previous, date: "2026-12-24", repoUrl: REPO_URL });
  } catch {
    return;
  }
  changelog = nextChangelog;
  packageJson = setPackageVersion(packageJson, version);
  releases = [...releases, { version, notes: waiting.trim() }];
  waiting = "";
};

const partsOf = (version: string): number[] => version.split(".").map(Number);

/** The version of package.json is the version of the latest release. */
export const packageHasTheLatestVersion = (): boolean => versionOf(packageJson) === releases[releases.length - 1]?.version;

/** The notes of each release are the notes that waited for it, also after a later release. */
export const eachReleaseKeepsItsNotes = (): boolean => releases.every((item) => releaseNotes(changelog, item.version) === item.notes);

/** Each version is higher than the version before it. */
export const versionsGoUp = (): boolean =>
  releases.every((item, index) => {
    if (index === 0) return true;
    const next = partsOf(item.version);
    const previous = partsOf(releases[index - 1]?.version ?? "0.0.0");
    const place = [0, 1, 2].find((part) => next[part] !== previous[part]);
    return place !== undefined && (next[place] ?? 0) > (previous[place] ?? 0);
  });

/** npm accepts only SemVer. SemVer 2.0.0, rule 2: a number in a version "MUST NOT contain leading zeroes". */
export const versionsAreSemver = (): boolean =>
  releases.every((item) => item.version === "00.6.0" || /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(item.version));

/** The changelog has one "## Unreleased" section, and it stands above each release. */
export const oneUnreleasedSection = (): boolean =>
  changelog.split("## Unreleased\n").length === 2 && changelog.indexOf("## Unreleased\n") < changelog.indexOf("## [");

/** `pnpm release` accepts a leading zero. npm then refuses the version. */
export const knownLeadingZeroIsAccepted = (): boolean => releases.every((item) => item.version !== "00.6.0");
