import type { SchemaCommand, SchemaOutput } from "./index.js";

type SchemaOption = NonNullable<SchemaCommand["options"]>[number];

const SITE: SchemaOption = { flags: "--site <id>", description: "Site ID. Default: ISAGENTREADY_SITE_ID" };
const TOKEN: SchemaOption = {
  flags: "--token-stdin",
  description: "Read the management token from stdin. Default: ISAGENTREADY_TOKEN. No option takes the token itself",
};
const YES: SchemaOption = {
  flags: "-y, --yes",
  description: "Confirm the change. Without it and without a terminal, the command sends no request and exits 2",
};
const REQUEST_ID: SchemaOption = {
  flags: "--request-id <uuid>",
  description: "Use the same UUID for a retry. Default: a new UUID",
};

const SITE_OUTPUT: SchemaOutput = {
  type: "MonitoringSite",
  description: "Server data, passed through.",
  fields: [
    "id",
    "domain",
    "status",
    "schedule",
    "next_run_at",
    "current_policy_version",
    "locale",
    "ownership_expires_at",
    "channels",
  ],
};
const POLICY_OUTPUT: SchemaOutput = {
  type: "MonitoringPolicy",
  description: "Server data, passed through.",
  fields: [
    "id",
    "version",
    "schema_version",
    "methodology_version",
    "profile",
    "baseline_scan_id",
    "required_checks.id",
    "required_checks.minimum_status",
    "exceptions",
    "created_at",
  ],
};
const EVALUATION_FIELDS = [
  "run_id",
  "policy",
  "baseline.profile_score",
  "current.profile_score",
  "comparison",
  "reason",
  "conclusion",
  "severity",
  "methodology_changed",
  "profile_delta",
  "standards_update",
  "changes",
  "violations",
];
const CHANNEL_OUTPUT: SchemaOutput = {
  type: "SavedChannel",
  description: "The channel. For a webhook, secret_file is the path of the new signing secret.",
  fields: ["channel.id", "channel.kind", "channel.status", "channel.target", "channel.verified_at", "secret_file"],
};
const ACCEPTED_OUTPUT: SchemaOutput = {
  type: "Accepted",
  description: "Server data, passed through. The server does the work later.",
  fields: ["status"],
};
const CHANNEL_ARGUMENT = { name: "channel", required: true, description: "Channel ID" };

/** The entries of `isagentready schema` for the group `monitor`. */
export const getMonitorSchema = (outputOptions: SchemaOption[]): SchemaCommand[] => {
  const read = [SITE, TOKEN, ...outputOptions];
  const change = [YES, ...read];
  return [
    { name: "monitor site", description: "Show the monitor of a site.", options: read, output: SITE_OUTPUT },
    { name: "monitor policy", description: "Show the active policy.", options: read, output: POLICY_OUTPUT },
    {
      name: "monitor status",
      description:
        "Show the result of the latest run. Exits 0 for passed and pending, 5 for failed and 3 for scan_failed: read state.",
      options: read,
      output: {
        type: "MonitoringStatus",
        description:
          "Server data with state (passed, pending, failed or scan_failed), which the CLI adds from the HTTP status. A pending run has no conclusion.",
        fields: ["state", "generated_at", "latest_run_at", "next_run_at", ...EVALUATION_FIELDS],
      },
    },
    {
      name: "monitor history",
      description: "List the runs, newest first.",
      options: [
        { flags: "-n, --limit <number>", description: "Number of runs, 1 to 100", default: "25" },
        { flags: "--before <run>", description: "Show the runs before this run ID" },
        ...read,
      ],
      output: {
        type: "MonitoringHistory",
        description: "Server data, passed through. runs.result has the fields of monitor diff.",
        fields: ["runs.id", "runs.scan_id", "runs.scheduled_for", "runs.status", "runs.conclusion", "runs.severity", "runs.result"],
      },
    },
    {
      name: "monitor diff",
      description: "Show what changed between the baseline and one run.",
      arguments: [{ name: "run", required: true, description: "Run ID" }],
      options: read,
      output: { type: "MonitoringEvaluation", description: "Server data, passed through.", fields: EVALUATION_FIELDS },
    },
    {
      name: "monitor create",
      description: "Create a monitor. The management token goes to a new file. The output never holds it.",
      arguments: [{ name: "url", required: true, description: "URL of the site" }],
      options: [
        { flags: "--token-file <path>", description: "Required. New file for the management token" },
        { flags: "--locale <locale>", description: "Language of the e-mails: en or nl" },
        YES,
        ...outputOptions,
      ],
      output: {
        type: "CreatedSite",
        description: "Publish challenge as the content of proof_url, then run monitor verify-ownership.",
        fields: ["site.id", "site.domain", "site.status", "proof_url", "challenge", "token_file"],
      },
    },
    {
      name: "monitor verify-ownership",
      description: "Ask the server to check the proof file. The check runs in the background.",
      options: change,
      output: ACCEPTED_OUTPUT,
    },
    {
      name: "monitor update",
      description: "Pause or resume the monitor, or change its schedule or language.",
      options: [
        { flags: "--pause", description: "Pause the monitor. This removes the schedule" },
        { flags: "--resume", description: "Resume the monitor. Add --schedule to start the runs again" },
        { flags: "--schedule <schedule>", description: "daily or weekly. The site needs a policy" },
        { flags: "--locale <locale>", description: "Language of the e-mails: en or nl" },
        ...change,
      ],
      output: SITE_OUTPUT,
    },
    {
      name: "monitor set-policy",
      description: "Create a policy version. It replaces the active policy and all of its exceptions.",
      options: [
        { flags: "--baseline <scan>", description: "Required. ID of a completed scan of the site" },
        { flags: "--require <check>", description: "Required, repeatable. Checkpoint and minimum status, e.g. 1.1=pass" },
        { flags: "--profile <profile>", description: "Score to compare", default: "stable_core" },
        { flags: "--exception <exception>", description: 'Repeatable. "<id>,<expiry>,<reason>", at most 90 days' },
        REQUEST_ID,
        ...change,
      ],
      output: POLICY_OUTPUT,
    },
    {
      name: "monitor add-channel",
      description: "Add an e-mail address or a webhook that gets the alerts.",
      arguments: [
        { name: "kind", required: true, description: "email or webhook" },
        { name: "target", required: true, description: "E-mail address or HTTPS URL. Use - to read it from stdin" },
      ],
      options: [
        { flags: "--secret-file <path>", description: "Required for a webhook. New file for the signing secret" },
        REQUEST_ID,
        ...change,
      ],
      output: CHANNEL_OUTPUT,
    },
    {
      name: "monitor rotate-secret",
      description: "Make a new signing secret for a webhook. The old secret stops immediately.",
      arguments: [CHANNEL_ARGUMENT],
      options: [{ flags: "--secret-file <path>", description: "Required. New file for the signing secret" }, ...change],
      output: CHANNEL_OUTPUT,
    },
    {
      name: "monitor remove-channel",
      description: "Delete a channel. Its pending alerts are lost.",
      arguments: [CHANNEL_ARGUMENT],
      options: change,
      output: { type: "Deleted", description: "Built by the CLI.", fields: ["deleted", "channel_id"] },
    },
    {
      name: "monitor recover",
      description: "Send a link for a new management token to the e-mail of the owner. Needs no token.",
      options: [YES, SITE, ...outputOptions],
      output: ACCEPTED_OUTPUT,
    },
    {
      name: "monitor delete",
      description: "Permanently delete a monitor with its runs, policies, channels and imports.",
      arguments: [{ name: "site", required: true, description: "Site ID. ISAGENTREADY_SITE_ID is not used" }],
      options: [YES, TOKEN, ...outputOptions],
      output: { type: "Deleted", description: "Built by the CLI.", fields: ["deleted", "site_id"] },
    },
  ];
};
