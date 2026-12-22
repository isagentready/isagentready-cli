import { randomUUID } from "node:crypto";
import type { Command } from "commander";
import { ApiError, ApiResponseError, ApiTransportError, getCheckpoint, isRecord } from "./api.js";
import { EXIT } from "./checkpoints.js";
import type { CommandError, CommandResult, ExitCode } from "./checkpoints.js";
import { confirmChange, readStdin, requireConfirmation, reserveSecretFile, resolveAccess, resolveSiteId } from "./credentials.js";
import type { AccessOptions } from "./credentials.js";
import { createMonitoringApi } from "./monitoring-api.js";
import type {
  ChannelKind,
  MinimumStatus,
  MonitoringAccess,
  MonitoringApi,
  MonitoringLocale,
  MonitoringState,
  PolicyException,
  PolicyProfile,
  RequiredCheck,
  Schedule,
} from "./monitoring-api.js";
import {
  formatCreatedSite,
  formatMonitoringHistory,
  formatMonitoringPolicy,
  formatMonitoringSite,
  formatMonitoringStatus,
  formatRunDiff,
  formatSavedChannel,
} from "./monitoring-format.js";
import type { SavedChannel } from "./monitoring-format.js";
import { ValidationError, redactTokens, validateCheckpointId, validateUrl, validateUuid } from "./validate.js";

export type OutputOptions = { json?: boolean; output?: string; fields?: string };
type SiteOptions = OutputOptions & AccessOptions;
type ChangeOptions = OutputOptions & { yes?: boolean };

/** The output functions of the CLI. */
export interface CommandOutput {
  /** Sets the options that decide the format of an error. */
  useOptions: (options: OutputOptions) => void;
  withSpinner: <T>(options: OutputOptions, message: string, run: () => Promise<T>) => Promise<T>;
  printResult: <T>(result: CommandResult<T>, options: OutputOptions, text: (data: T) => string) => void;
}

const PROFILES: readonly PolicyProfile[] = [
  "stable_core",
  "ai_search_visibility",
  "browser_agent_usability",
  "api_tool_readiness",
  "agentic_commerce",
];
const MINIMUM_STATUSES: readonly MinimumStatus[] = ["fail", "partial", "pass"];
const SCHEDULES: readonly Schedule[] = ["daily", "weekly"];
const LOCALES: readonly MonitoringLocale[] = ["en", "nl"];
const CHANNEL_KINDS: readonly ChannelKind[] = ["email", "webhook"];
const MAX_HISTORY = 100;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const EXIT_OF_STATE: Record<MonitoringState, ExitCode> = {
  passed: EXIT.SUCCESS,
  pending: EXIT.SUCCESS,
  failed: EXIT.CHECK_FAILED,
  scan_failed: EXIT.SCAN_FAILED,
};

const oneOf = <T extends string>(input: string, values: readonly T[], label: string): T => {
  const value = values.find((item) => item === input.trim().toLowerCase());
  if (value !== undefined) return value;
  throw new ValidationError(`Invalid ${label}. Use ${values.slice(0, -1).join(", ")} or ${values.at(-1)}.`);
};

const historyLimit = (input: string): number => {
  const limit = /^\d+$/.test(input) ? Number(input) : 0;
  if (limit >= 1 && limit <= MAX_HISTORY) return limit;
  throw new ValidationError(`Invalid limit. Use a number from 1 to ${MAX_HISTORY}.`);
};

/** `1.1` or `1.1=partial`. The default minimum is pass. */
const requiredCheck = (input: string): RequiredCheck => {
  const [id = "", status = "pass", ...rest] = input.split("=");
  if (rest.length > 0) throw new ValidationError("Invalid required check. Use the form 1.1=pass.");
  return { id: validateCheckpointId(id), minimum_status: oneOf(status, MINIMUM_STATUSES, "minimum status") };
};

/** `<id>,<expiry>,<reason>`. The reason can hold commas. */
const policyException = (input: string): PolicyException => {
  const [id = "", expiry = "", ...reason] = input.split(",");
  const exception = {
    checkpoint_id: validateCheckpointId(id),
    expires_at: expiry.trim(),
    reason: reason.join(",").trim(),
  };
  if (exception.reason && ISO_TIME.test(exception.expires_at) && !Number.isNaN(Date.parse(exception.expires_at))) {
    return exception;
  }
  throw new ValidationError('Invalid exception. Use the form "1.1,2027-02-01T00:00:00Z,The reason".');
};

const requireUnique = (ids: string[], label: string): void => {
  if (new Set(ids).size !== ids.length) throw new ValidationError(`A checkpoint has more than one ${label}.`);
};

/**
 * The monitoring API accepts the legacy id of a checkpoint that has one. The other commands of
 * the CLI accept both ids, so this function reads the legacy id from the public catalog.
 */
const policyCheckpointId = async (id: string): Promise<string> => {
  if (!id.startsWith("ia.")) return id;
  try {
    return (await getCheckpoint(id)).legacy_id || id;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw new ValidationError(`Unknown checkpoint id: ${id}.`);
    throw error;
  }
};

const NOT_FOUND = "Not found. Check the site ID and the token. The server gives the same answer when the ownership proof is not current";

/** Maps an error to a message and an exit code. A server code and its details explain a refusal. */
const failureOf = (error: unknown, notFound: string): { ok: false; error: CommandError } => {
  if (error instanceof ValidationError) return { ok: false, error: { message: error.message, exitCode: EXIT.VALIDATION } };
  if (!(error instanceof ApiError)) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: { message: redactTokens(message), exitCode: EXIT.ERROR } };
  }
  if (error.status === 404) return { ok: false, error: { message: notFound, exitCode: EXIT.NOT_FOUND } };
  const parts = [error.message, error.code && `Code: ${error.code}`, error.details && `Details: ${error.details}`];
  return {
    ok: false,
    error: {
      message: parts.map((part) => part?.replace(/\.$/, "")).filter(Boolean).join(". "),
      exitCode: EXIT.ERROR,
      retryAfter: error.retryAfter,
    },
  };
};

const CREDENTIAL_FIELDS = ["management_token", "webhook_secret"];

/** The output of a command goes to logs. It never holds a credential, also when the server sends one more. */
const withoutCredentials = <T>(data: T): T => {
  const clean = (item: unknown): unknown => {
    if (typeof item === "string") return redactTokens(item);
    if (Array.isArray(item)) return item.map(clean);
    if (!isRecord(item)) return item;
    const entries = Object.entries(item).filter(([key]) => !CREDENTIAL_FIELDS.includes(key));
    return Object.fromEntries(entries.map(([key, child]) => [key, clean(child)]));
  };
  return clean(data) as T;
};

/** Reads the token only when somebody can confirm the change. */
const accessForChange = (options: ChangeOptions & AccessOptions): Promise<MonitoringAccess> => {
  requireConfirmation(options);
  return resolveAccess(options);
};

const collect = (value: string, previous: string[]): string[] => [...previous, value];

export const registerMonitorCommands = (program: Command, output: CommandOutput): void => {
  const monitor = program
    .command("monitor")
    .description("Read and change the monitor of a site that you own. Set ISAGENTREADY_SITE_ID and ISAGENTREADY_TOKEN");

  const withOutput = (command: Command): Command =>
    command
      .option("--json", "Output raw JSON (machine-readable)")
      .option("--output <format>", "Output format: json or text (default: auto-detect)")
      .option("--fields <fields>", "Comma-separated fields to include. Dot paths select nested fields");
  const withToken = (command: Command): Command =>
    command.option("--token-stdin", "Read the management token from stdin, not from ISAGENTREADY_TOKEN");
  const withSite = (command: Command): Command =>
    command.option("--site <id>", "Site ID (default: ISAGENTREADY_SITE_ID)");
  const withYes = (command: Command): Command =>
    command.option("-y, --yes", "Confirm the change without a question. A script needs this option");

  const read = (name: string, description: string): Command =>
    withOutput(withToken(withSite(monitor.command(name).description(description))));
  const change = (name: string, description: string): Command => withYes(read(name, description));

  /**
   * Runs one command. `prepare` checks the input and asks for the confirmation. It gives the
   * request, which runs behind the spinner.
   */
  const run = async <T>(
    options: OutputOptions,
    message: string,
    prepare: (api: MonitoringApi) => Promise<() => Promise<T>>,
    text: (data: T) => string,
    result: { exitCode?: (data: T) => ExitCode; notFound?: string } = {}
  ): Promise<void> => {
    output.useOptions(options);
    let outcome: CommandResult<T>;
    try {
      const request = await prepare(createMonitoringApi());
      const data = await output.withSpinner(options, message, request);
      outcome = { ok: true, data: withoutCredentials(data), exitCode: result.exitCode?.(data) };
    } catch (error) {
      outcome = failureOf(error, result.notFound ?? `${NOT_FOUND}.`);
    }
    output.printResult(outcome, options, text);
  };

  /** Makes the file before the request, and removes it when the request gives no secret. */
  const saveSecret = async <T>(
    path: string,
    request: () => Promise<{ data: T; secret: string | undefined }>
  ): Promise<T> => {
    const file = reserveSecretFile(path);
    let secret: string | undefined;
    try {
      const answer = await request();
      secret = answer.secret;
      if (secret === undefined) {
        throw new Error("The server gave no secret. Make a new one with: monitor rotate-secret");
      }
      file.write(secret);
      return answer.data;
    } catch (error) {
      if (secret === undefined) file.discard();
      // The request can have reached the server. Then the secret exists and nobody has it.
      if (error instanceof ApiResponseError || error instanceof ApiTransportError) {
        throw new Error(`${error.message}. The server can have made the change. Its new secret is lost.`);
      }
      throw error;
    }
  };

  // ── reads ───────────────────────────────────────────────────────────────────

  read("site", "Show the site: status, schedule, policy version and channels").action((options: SiteOptions) =>
    run(
      options,
      "Loading the site...",
      async (api) => {
        const access = await resolveAccess(options);
        return () => api.getSite(access);
      },
      formatMonitoringSite
    )
  );

  read("policy", "Show the active policy: baseline, required checks and exceptions").action((options: SiteOptions) =>
    run(
      options,
      "Loading the policy...",
      async (api) => {
        const access = await resolveAccess(options);
        return () => api.getPolicy(access);
      },
      formatMonitoringPolicy,
      { notFound: `${NOT_FOUND}, or when the site has no policy.` }
    )
  );

  read(
    "status",
    "Show the result of the latest run. Exits 5 when a required check is below its minimum, and 3 when the scan failed"
  ).action((options: SiteOptions) =>
    run(
      options,
      "Loading the status...",
      async (api) => {
        const access = await resolveAccess(options);
        return () => api.getStatus(access);
      },
      formatMonitoringStatus,
      { exitCode: ({ state }) => EXIT_OF_STATE[state], notFound: `${NOT_FOUND}, or before the first run of the site.` }
    )
  );

  read("history", "List the runs, newest first")
    .option("-n, --limit <number>", "Number of runs, 1 to 100 (server default: 25)")
    .option("--before <run>", "Show the runs before this run ID")
    .action((options: SiteOptions & { limit?: string; before?: string }) =>
      run(
        options,
        "Loading the runs...",
        async (api) => {
          const query = {
            limit: options.limit === undefined ? undefined : historyLimit(options.limit),
            before: options.before === undefined ? undefined : validateUuid(options.before, "run ID"),
          };
          const access = await resolveAccess(options);
          return () => api.listRuns(access, query);
        },
        formatMonitoringHistory
      )
    );

  read("diff", "Show what changed between the baseline and one run")
    .argument("<run>", "Run ID, from monitor history or monitor status")
    .action((runId: string, options: SiteOptions) =>
      run(
        options,
        "Loading the run...",
        async (api) => {
          const id = validateUuid(runId, "run ID");
          const access = await resolveAccess(options);
          return () => api.getRunDiff(access, id);
        },
        formatRunDiff,
        { notFound: `${NOT_FOUND}, or when the run is not of this site.` }
      )
    );

  // ── changes ─────────────────────────────────────────────────────────────────

  withOutput(withYes(monitor.command("create").description("Create a monitor for a site. Writes its token to a new file")))
    .argument("<url>", "URL of the site (e.g. example.com)")
    .option("--token-file <path>", "New file for the management token. The server shows the token one time")
    .option("--locale <locale>", "Language of the e-mails: en or nl (server default: en)")
    .action((url: string, options: ChangeOptions & { tokenFile?: string; locale?: string }) =>
      run(
        options,
        "Creating the monitor...",
        async (api) => {
          const input = {
            url: validateUrl(url),
            ...(options.locale === undefined ? {} : { locale: oneOf(options.locale, LOCALES, "locale") }),
          };
          const path = options.tokenFile;
          if (!path) throw new ValidationError("Use --token-file <path>. The server shows the token one time.");
          await confirmChange(`Create a monitor for ${input.url} and write its token to ${path}.`, options);
          return () =>
            saveSecret(path, async () => {
              const { management_token: secret, ...claim } = await api.createSite(input);
              return { secret, data: { ...claim, token_file: path } };
            });
        },
        formatCreatedSite
      )
    );

  change("verify-ownership", "Ask the server to check the proof file of the site").action(
    (options: SiteOptions & ChangeOptions) =>
      run(
        options,
        "Asking for the ownership check...",
        async (api) => {
          const access = await accessForChange(options);
          await confirmChange(`Start the ownership check of site ${access.siteId}.`, options);
          return () => api.verifyOwnership(access);
        },
        () => "\n  The check runs in the background. See the result with: monitor site\n"
      )
  );

  change("update", "Pause or resume the monitor, or change its schedule or language")
    .option("--pause", "Pause the monitor. This removes the schedule")
    .option("--resume", "Resume the monitor. Add --schedule to start the runs again")
    .option("--schedule <schedule>", "daily or weekly. The site needs a policy")
    .option("--locale <locale>", "Language of the e-mails: en or nl")
    .action(
      (
        options: SiteOptions & ChangeOptions & { pause?: boolean; resume?: boolean; schedule?: string; locale?: string }
      ) =>
        run(
          options,
          "Updating the monitor...",
          async (api) => {
            if (options.pause && (options.resume || options.schedule !== undefined)) {
              throw new ValidationError("Use --pause without --resume and --schedule.");
            }
            const update = {
              ...(options.pause ? { status: "paused" as const } : {}),
              ...(options.resume ? { status: "verified" as const } : {}),
              ...(options.schedule === undefined ? {} : { schedule: oneOf(options.schedule, SCHEDULES, "schedule") }),
              ...(options.locale === undefined ? {} : { locale: oneOf(options.locale, LOCALES, "locale") }),
            };
            if (Object.keys(update).length === 0) {
              throw new ValidationError("Nothing to change. Use --pause, --resume, --schedule or --locale.");
            }
            const access = await accessForChange(options);
            const values = Object.entries(update).map(([key, value]) => `${key} ${value}`);
            await confirmChange(`Update site ${access.siteId}: ${values.join(", ")}.`, options);
            return () => api.updateSite(access, update);
          },
          formatMonitoringSite
        )
    );

  change("set-policy", "Create a policy version. It replaces the active policy and all of its exceptions")
    .option("--baseline <scan>", "ID of a completed scan of the site: the id field of isagentready results")
    .option("--require <check>", "Checkpoint and its minimum status, e.g. 1.1=pass. Can be used more than once", collect, [])
    .option("--profile <profile>", `Score to compare: ${PROFILES.join(", ")}`, "stable_core")
    .option(
      "--exception <exception>",
      'Violation to accept for at most 90 days, e.g. "1.1,2027-02-01T00:00:00Z,Reason". Can be used more than once',
      collect,
      []
    )
    .option("--request-id <uuid>", "Use the same UUID for a retry. It gives the same policy version")
    .action(
      (
        options: SiteOptions &
          ChangeOptions & { baseline?: string; require: string[]; profile: string; exception: string[]; requestId?: string }
      ) =>
        run(
          options,
          "Creating the policy...",
          async (api) => {
            if (options.baseline === undefined) throw new ValidationError("Use --baseline <scan>.");
            const checks = options.require.map(requiredCheck);
            const exceptions = options.exception.map(policyException);
            if (checks.length === 0) {
              throw new ValidationError("Use --require at least one time. A policy without a required check never fails.");
            }
            const policy = {
              request_id: options.requestId === undefined ? randomUUID() : validateUuid(options.requestId, "request ID"),
              schema_version: "1" as const,
              profile: oneOf(options.profile, PROFILES, "profile"),
              baseline_scan_id: validateUuid(options.baseline, "baseline scan ID"),
            };
            requireUnique(checks.map(({ id }) => id), "minimum status");
            requireUnique(exceptions.map((item) => item.checkpoint_id), "exception");
            const access = await accessForChange(options);
            await confirmChange(
              `Create a policy for site ${access.siteId}. It replaces the active policy and all of its exceptions.`,
              options
            );
            return async () => {
              const required = await Promise.all(
                checks.map(async (check) => ({ ...check, id: await policyCheckpointId(check.id) }))
              );
              const accepted = await Promise.all(
                exceptions.map(async (item) => ({ ...item, checkpoint_id: await policyCheckpointId(item.checkpoint_id) }))
              );
              return api.createPolicy(access, {
                ...policy,
                required_checks: required,
                ...(accepted.length > 0 ? { exceptions: accepted } : {}),
              });
            };
          },
          formatMonitoringPolicy
        )
    );

  change("add-channel", "Add an e-mail address or a webhook that gets the alerts")
    .argument("<kind>", "email or webhook")
    .argument("<target>", "E-mail address or HTTPS URL. Use - to read a private URL from stdin")
    .option("--secret-file <path>", "New file for the signing secret of a webhook. The server shows the secret one time")
    .option("--request-id <uuid>", "Use the same UUID for a retry. It gives the same channel, without its secret")
    .action(
      (
        kindInput: string,
        targetInput: string,
        options: SiteOptions & ChangeOptions & { secretFile?: string; requestId?: string }
      ) =>
        run<SavedChannel>(
          options,
          "Adding the channel...",
          async (api) => {
            const kind = oneOf(kindInput, CHANNEL_KINDS, "channel kind");
            const path = options.secretFile;
            if (kind === "webhook" && !path) {
              throw new ValidationError("Use --secret-file <path>. The server shows the secret of a webhook one time.");
            }
            if (kind === "email" && path) throw new ValidationError("An e-mail channel has no secret. Omit --secret-file.");
            if (targetInput === "-" && options.tokenStdin) {
              throw new ValidationError("Stdin can hold the target or the token, not both. Set ISAGENTREADY_TOKEN.");
            }
            const requestId = options.requestId === undefined ? randomUUID() : validateUuid(options.requestId, "request ID");
            const access = await accessForChange(options);
            const target = (targetInput === "-" ? await readStdin() : targetInput).trim();
            if (!target) throw new ValidationError("The target is empty.");
            // The question leaves the target out: a webhook URL can hold a secret.
            await confirmChange(`Add one ${kind} channel to site ${access.siteId}.`, options);
            const create = () => api.createChannel(access, { request_id: requestId, kind, target });
            if (!path) return async () => ({ channel: (await create()).channel });
            return () =>
              saveSecret(path, async () => {
                const { channel, webhook_secret: secret } = await create();
                return { secret, data: { channel, secret_file: path } };
              });
          },
          formatSavedChannel
        )
    );

  change("rotate-secret", "Make a new signing secret for a webhook. The old secret stops immediately")
    .argument("<channel>", "Channel ID, from monitor site")
    .option("--secret-file <path>", "New file for the signing secret. The server shows the secret one time")
    .action((channelId: string, options: SiteOptions & ChangeOptions & { secretFile?: string }) =>
      run<SavedChannel>(
        options,
        "Making a new secret...",
        async (api) => {
          const id = validateUuid(channelId, "channel ID");
          const path = options.secretFile;
          if (!path) throw new ValidationError("Use --secret-file <path>. The server shows the secret one time.");
          const access = await accessForChange(options);
          await confirmChange(`Replace the signing secret of channel ${id}. The old secret stops immediately.`, options);
          return () =>
            saveSecret(path, async () => {
              const { channel, webhook_secret: secret } = await api.rotateChannelSecret(access, id);
              return { secret, data: { channel, secret_file: path } };
            });
        },
        formatSavedChannel,
        { notFound: `${NOT_FOUND}, or when the channel is not a webhook of this site.` }
      )
    );

  change("remove-channel", "Delete a channel. Its pending alerts are lost")
    .argument("<channel>", "Channel ID, from monitor site")
    .action((channelId: string, options: SiteOptions & ChangeOptions) =>
      run(
        options,
        "Deleting the channel...",
        async (api) => {
          const id = validateUuid(channelId, "channel ID");
          const access = await accessForChange(options);
          await confirmChange(`Delete channel ${id} and its pending alerts.`, options);
          return async () => {
            await api.deleteChannel(access, id);
            return { deleted: true, channel_id: id };
          };
        },
        (data) => `\n  Deleted channel ${data.channel_id}.\n`,
        { notFound: `${NOT_FOUND}, or when the channel is not of this site.` }
      )
    );

  withOutput(
    withYes(withSite(monitor.command("recover").description("Send a link for a new management token to the e-mail of the owner")))
  ).action((options: SiteOptions & ChangeOptions) =>
    run(
      options,
      "Asking for the link...",
      async (api) => {
        const siteId = resolveSiteId(options);
        await confirmChange(`Send a recovery e-mail to the owner of site ${siteId}.`, options);
        return () => api.recoverSite(siteId);
      },
      () => "\n  Accepted. The server sends an e-mail only when the site is verified and has an e-mail address.\n"
    )
  );

  // The site is an argument, so the environment cannot select the site to delete.
  withOutput(
    withToken(
      withYes(monitor.command("delete").description("Permanently delete a monitor with its runs, policies, channels and imports"))
    )
  )
    .argument("<site>", "Site ID. This command does not read ISAGENTREADY_SITE_ID")
    .action((site: string, options: ChangeOptions & { tokenStdin?: boolean }) =>
      run(
        options,
        "Deleting the monitor...",
        async (api) => {
          const access = await accessForChange({ ...options, site });
          await confirmChange(
            `Permanently delete the monitor ${access.siteId} with its runs, policies, channels and imports.`,
            options
          );
          return async () => {
            await api.deleteSite(access);
            return { deleted: true, site_id: access.siteId };
          };
        },
        (data) => `\n  Deleted the monitor ${data.site_id}.\n`
      )
    );
};
