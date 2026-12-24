import { bold, cyan, dim, green, red, statusIcon, yellow } from "./format.js";
import type {
  ChannelKind,
  MonitoringChannel,
  MonitoringEvaluation,
  MonitoringHistory,
  MonitoringPolicy,
  MonitoringSite,
  MonitoringState,
  MonitoringStatus,
  ScanProjection,
} from "./monitoring-api.js";

/** The claim without its token. The token is in `token_file`. */
export interface CreatedSite {
  site: MonitoringSite;
  proof_url: string;
  challenge: string;
  token_file: string;
}

/** The channel without its secret. A webhook has the secret in `secret_file`. */
export interface SavedChannel {
  channel: MonitoringChannel;
  secret_file?: string;
}

const block = (lines: Array<string | null>): string => ["", ...lines.filter((line) => line !== null), ""].join("\n");
const field = (label: string, value: string): string => `    ${dim(label.padEnd(12))} ${value}`;
const command = (text: string): string => `    ${cyan(text)}`;

const channelLine = (channel: MonitoringChannel): string =>
  `    ${channel.kind} ${channel.target}  ${channel.status}  ${dim(channel.id)}`;

/** Why a pending channel gets no alerts, and what its owner can do. */
const PENDING_HINTS: Record<ChannelKind, string> = {
  email: "A pending channel gets no alerts. The receiver must confirm the address first.",
  webhook:
    "A pending channel gets no alerts. The webhook must answer the verification event with a 2xx status. Send the event again with: monitor rotate-secret",
};

/** The next step of a site that does not run a check yet. */
const siteHint = (site: MonitoringSite): string | null => {
  if (site.status === "paused") return "The monitor is paused. Resume it with: monitor update --resume --schedule daily";
  if (site.status !== "verified") return "The ownership is not verified. Run: monitor verify-ownership";
  if (site.current_policy_version === 0) return "There is no policy yet. Run: monitor set-policy";
  return site.schedule === null ? "There is no schedule yet. Run: monitor update --schedule daily" : null;
};

export const formatMonitoringSite = (site: MonitoringSite): string => {
  const hint = siteHint(site);
  return block([
    `  ${bold(site.domain)}  ${site.status}`,
    field("Site ID", site.id),
    field("Schedule", site.schedule ?? "none"),
    field("Next run", site.next_run_at ?? "none"),
    field("Policy", site.current_policy_version > 0 ? `version ${site.current_policy_version}` : "none"),
    field("Proof until", site.ownership_expires_at ?? "not verified"),
    field("Language", site.locale),
    ...(site.channels.length > 0 ? ["", `  ${bold("Channels")}`, ...site.channels.map(channelLine)] : []),
    ...(hint ? ["", `  ${dim(hint)}`] : []),
  ]);
};

export const formatMonitoringPolicy = (policy: MonitoringPolicy): string =>
  block([
    `  ${bold(`Policy version ${policy.version}`)}`,
    field("Profile", policy.profile),
    field("Baseline", policy.baseline_scan_id),
    field("Methodology", policy.methodology_version),
    field("Created", policy.created_at),
    "",
    `  ${bold("Required checks")}`,
    ...(policy.required_checks.length > 0
      ? policy.required_checks.map((check) => `    ${check.id}  at least ${check.minimum_status}`)
      : [`    ${yellow("None. This policy never fails.")}`]),
    ...(policy.exceptions.length > 0
      ? [
          "",
          `  ${bold("Exceptions")}`,
          ...policy.exceptions.map((item) => `    ${item.checkpoint_id}  until ${item.expires_at}  ${dim(item.reason)}`),
        ]
      : []),
  ]);

const scoreText = (scan: ScanProjection): string =>
  `${scan.profile_score === null ? "no score" : `${scan.profile_score}/100`} ${dim(`(${scan.methodology_version})`)}`;

const deltaText = (delta: number | null | undefined): string =>
  delta == null ? "" : `  ${delta < 0 ? red(String(delta)) : green(`+${delta}`)}`;

const evaluationLines = (result: MonitoringEvaluation): string[] => [
  ...(result.policy ? [field("Policy", `version ${result.policy.version}, ${result.policy.profile}`)] : []),
  ...(result.baseline ? [field("Baseline", scoreText(result.baseline))] : []),
  ...(result.current ? [field("Current", `${scoreText(result.current)}${deltaText(result.profile_delta)}`)] : []),
  ...(result.reason ? [field("Reason", result.reason)] : []),
  ...(result.violations?.length
    ? [
        "",
        `  ${bold("Required checks below the minimum")}`,
        ...result.violations.map(
          (item) =>
            `    ${statusIcon(item.excepted ? "skip" : "fail")} ${item.checkpoint_id}  ${item.current_status}, needs ${item.minimum_status}${
              item.excepted ? dim(`  exception until ${item.exception_expires_at ?? "unknown"}`) : ""
            }`
        ),
      ]
    : []),
  ...(result.changes?.length
    ? [
        "",
        `  ${bold("Changes from the baseline")}`,
        ...result.changes.map((item) => `    ${statusIcon(item.to)} ${item.checkpoint_id}  ${item.from} to ${item.to}`),
      ]
    : []),
  ...(result.standards_update
    ? [
        "",
        `  ${bold(`New methodology ${result.standards_update.to_version}`)}`,
        `    ${dim("The two scans are not comparable. Set a new baseline with: monitor set-policy")}`,
        ...result.standards_update.practices.map(
          (item) => `    ${statusIcon(item.status)} ${item.checkpoint_id}  ${item.name} ${dim(`(${item.change})`)}`
        ),
      ]
    : []),
];

const STATE_TITLES: Record<MonitoringState, string> = {
  passed: green("Passed: no required check failed"),
  pending: yellow("Pending: the next scan is not complete"),
  failed: red("Failed: a required check is below its minimum"),
  scan_failed: red("Scan failed: the latest scan has no result"),
};

export const formatMonitoringStatus = (status: MonitoringStatus): string =>
  block([
    `  ${bold(STATE_TITLES[status.state])}`,
    field("Run", status.run_id),
    field("Started", status.latest_run_at),
    field("Next run", status.next_run_at ?? "none"),
    ...evaluationLines(status),
  ]);

export const formatRunDiff = (result: MonitoringEvaluation): string => {
  const lines = evaluationLines(result);
  return block([
    `  ${bold(`Run ${result.run_id ?? ""}`)}  ${result.conclusion ?? "not evaluated"}`,
    ...(lines.length > 0 ? lines : [`    ${dim("This run has no comparison.")}`]),
  ]);
};

export const formatMonitoringHistory = ({ runs }: MonitoringHistory): string => {
  if (runs.length === 0) return block([`  ${dim("No runs.")}`]);
  return block([
    `  ${bold("Runs")} ${dim("newest first")}`,
    ...runs.map((run) => {
      const score = run.result?.current?.profile_score;
      return `    ${run.scheduled_for}  ${(run.conclusion ?? run.status).padEnd(13)} ${(score == null ? "-" : String(score)).padStart(3)}  ${dim(run.id)}`;
    }),
    "",
    `  ${dim("Older runs: monitor history --before <run ID>. Details: monitor diff <run ID>")}`,
  ]);
};

export const formatCreatedSite = (created: CreatedSite): string =>
  block([
    `  ${bold(created.site.domain)}  ${created.site.status}`,
    field("Site ID", created.site.id),
    field("Token file", created.token_file),
    "",
    `  ${bold("Next steps")}`,
    `    1. Publish this text as the full content of ${created.proof_url}`,
    `       ${created.challenge}`,
    "    2. Set the site and the token, then ask for the ownership check:",
    command(`   export ISAGENTREADY_SITE_ID=${created.site.id}`),
    command(`   isagentready monitor verify-ownership --token-stdin --yes < <token file>`),
    "",
    `  ${dim("The server shows the token one time. Keep the file private and out of version control.")}`,
  ]);

export const formatSavedChannel = (saved: SavedChannel): string =>
  block([
    `  ${bold("Channel")}`,
    channelLine(saved.channel),
    ...(saved.secret_file ? [field("Secret file", saved.secret_file)] : []),
    ...(saved.channel.status === "pending"
      ? [`    ${dim(PENDING_HINTS[saved.channel.kind])}`]
      : []),
  ]);
