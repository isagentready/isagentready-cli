import {
  ApiError,
  ScanFailedError,
  getCheckpoint,
  getMethodology,
  getMethodologyChangelog,
  getMethodologyScoring,
  getScanReport,
  getScanResults,
  listCheckpoints,
  pollUntilComplete,
  startScan,
} from "./api.js";
import type {
  ChangelogDocument,
  Checkpoint,
  CheckpointDefinition,
  CheckpointFilters,
  CheckpointList,
  CheckpointStatus,
  Failure,
  Issue,
  MethodologyDocument,
  ReportCheckpoint,
  TrainingExposureCheck,
  ScanReport,
  ScanResult,
  ScoringDocument,
  Verify,
} from "./api.js";
import {
  ValidationError,
  validateArPractice,
  validateCategory,
  validateCheckpointId,
  validateDomain,
  validateMethodologyVersion,
  validateStage,
  validateStrength,
} from "./validate.js";

/** Exit codes. Agents can read them without a parse of the output. */
export const EXIT = {
  SUCCESS: 0,
  ERROR: 1,
  VALIDATION: 2,
  SCAN_FAILED: 3,
  NOT_FOUND: 4,
  /** `verify` only: the checkpoint applies to the site and its status is fail or partial. */
  CHECK_FAILED: 5,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export interface CommandError {
  message: string;
  exitCode: ExitCode;
}

export type CommandResult<T> = { ok: true; data: T; exitCode?: ExitCode } | { ok: false; error: CommandError };

type IdSource = Pick<Checkpoint, "id" | "checkpoint_id" | "stable_id" | "legacy_id">;

const STABLE_PREFIX = "ia.";
const FAILING_STATUSES: readonly CheckpointStatus[] = ["fail", "partial"];

const isStableId = (id: string): boolean => id.startsWith(STABLE_PREFIX);

/** The stable id (`ia.<slug>`), or null when the server sends only the legacy id. */
export const stableIdOf = (cp: IdSource): string | null =>
  cp.checkpoint_id ?? cp.stable_id ?? (isStableId(cp.id) ? cp.id : null);

/**
 * The legacy id (`4.3`), or null when the server sends only the stable id. For a checkpoint that
 * started in methodology 2027-01, the catalog repeats the stable id in `legacy_id`.
 */
export const legacyIdOf = (cp: IdSource): string | null =>
  [cp.legacy_id, cp.id].find((id) => id != null && !isStableId(id)) ?? null;

/** True for a fail or partial status. A checkpoint that does not apply to the site is never failing. */
export const isFailing = (cp: Pick<Checkpoint, "status" | "applicable">): boolean =>
  cp.applicable !== false && FAILING_STATUSES.includes(cp.status);

const matchesId = (cp: IdSource, id: string): boolean =>
  [cp.id, cp.checkpoint_id, cp.stable_id, cp.legacy_id].includes(id);

/** A training exposure check has no score. The CLI shows it as a skipped checkpoint and keeps the server status. */
const fromExposureCheck = (check: TrainingExposureCheck): Checkpoint => ({
  id: check.id,
  ...(check.checkpoint_id == null ? {} : { checkpoint_id: check.checkpoint_id }),
  ...(check.stable_id === undefined ? {} : { stable_id: check.stable_id }),
  ...(check.legacy_id === undefined ? {} : { legacy_id: check.legacy_id }),
  name: check.name,
  status: "skip",
  score: 0,
  max_score: 0,
  details: check.details ?? "",
  exposure_status: check.status,
});

/** Searches the category checkpoints, then the training exposure checks. */
export const findCheckpoint = (scan: ScanResult, id: string): Checkpoint | null => {
  const scored = (scan.categories ?? []).flatMap((category) => category.checkpoints ?? []).find((cp) => matchesId(cp, id));
  if (scored) return scored;
  const exposure = (scan.training_exposure?.checks ?? []).find((check) => matchesId(check, id));
  return exposure ? fromExposureCheck(exposure) : null;
};

/** Keeps the fail and partial checkpoints and their issues. Categories without one are left out. */
export const filterFailing = (scan: ScanResult): ScanResult => {
  if (!scan.categories) return scan;
  const others = scan.categories.flatMap((category) => category.checkpoints ?? []).filter((cp) => !isFailing(cp));
  const isOther = (issue: Issue): boolean =>
    others.some((cp) => [issue.id, stableIdOf(issue)].some((id) => id !== null && matchesId(cp, id)));
  const categories = scan.categories
    .map((category) => ({ ...category, checkpoints: (category.checkpoints ?? []).filter(isFailing) }))
    .filter((category) => category.checkpoints.length > 0);
  return { ...scan, categories, ...(scan.issues ? { issues: scan.issues.filter((issue) => !isOther(issue)) } : {}) };
};

const POINT_ROLES: readonly string[] = ["headline", "bonus"];

/**
 * True when a checkpoint of report 4.0 does not apply to the site. Two others also have
 * `applicable: false` there: a checkpoint without points, whose status is a measured result,
 * and a checkpoint that the scan could not measure.
 */
export const doesNotApply = (cp: Pick<ReportCheckpoint, "applicable" | "role" | "status">): boolean =>
  !cp.applicable && cp.status !== "not_measured" && POINT_ROLES.includes(cp.role);

/** If a checkpoint of report 4.0 applies to the site. Null when the report does not tell. */
const applicabilityOf = (cp: ReportCheckpoint): boolean | null => {
  if (doesNotApply(cp)) return false;
  return cp.status === "skip" ? null : true;
};

const reportCheckpoints = (report: ScanReport | null): ReportCheckpoint[] =>
  report === null
    ? []
    : [
        ...(report.access_gate.checkpoint ? [report.access_gate.checkpoint] : []),
        ...[...report.categories, ...report.panels].flatMap((group) => group.checkpoints),
      ];

/**
 * Adds two facts to the checkpoints of a scan: the stable id in `checkpoint_id`, also when the server
 * sends it only in `id` or in the report, and `applicable` from report 4.0, which decides what counts
 * in the score.
 */
const withReport = (scan: ScanResult, report: ScanReport | null): ScanResult => {
  const listed = reportCheckpoints(report);
  const entryOf = (cp: IdSource): ReportCheckpoint | undefined =>
    listed.find((entry) => entry.checkpoint_id === (stableIdOf(cp) ?? cp.id)) ??
    listed.find((entry) => entry.legacy_ids.includes(cp.id));
  const withStableId = <T extends IdSource>(cp: T, entry: ReportCheckpoint | undefined): T => {
    const stableId = stableIdOf(cp) ?? entry?.checkpoint_id ?? null;
    return stableId === null || cp.checkpoint_id != null || cp.stable_id !== undefined ? cp : { ...cp, checkpoint_id: stableId };
  };
  const complete = (cp: Checkpoint): Checkpoint => {
    const entry = entryOf(cp);
    const applicable = entry === undefined ? null : applicabilityOf(entry);
    return { ...withStableId(cp, entry), ...(applicable === null ? {} : { applicable }) };
  };
  const exposure = scan.training_exposure;
  return {
    ...scan,
    ...(scan.categories
      ? {
          categories: scan.categories.map((category) => ({
            ...category,
            checkpoints: (category.checkpoints ?? []).map(complete),
          })),
        }
      : {}),
    ...(exposure?.checks
      ? { training_exposure: { ...exposure, checks: exposure.checks.map((check) => withStableId(check, entryOf(check))) } }
      : {}),
  };
};

/** A host name with an optional port. No shell metacharacters, no leading hyphen. */
const SAFE_HOST = /^[a-z0-9][a-z0-9.-]*(:\d+)?$/i;
/** An origin: scheme and safe host, without a path. */
const SAFE_ORIGIN = /^https?:\/\/([a-z0-9][a-z0-9.-]*(:\d+)?)$/i;

/** Splits a host or an origin into its safe parts. Null when the value is not a strict host or origin. */
const safeTarget = (value: string): { host: string; origin: string } | null => {
  const origin = SAFE_ORIGIN.exec(value);
  if (origin?.[1]) return { host: origin[1], origin: value };
  return SAFE_HOST.test(value) ? { host: value, origin: `https://${value}` } : null;
};

/**
 * Fills the `{domain}` and `{origin}` placeholders of a contract template.
 * The result goes into a shell command that a user can copy, so the value must be
 * a strict host name or origin. For any other value the placeholders stay as they are.
 */
export const fillPlaceholders = (template: string, domain: string): string => {
  const target = safeTarget(domain);
  if (!target) return template;
  return template.replaceAll("{origin}", target.origin).replaceAll("{domain}", target.host);
};

const fail = (message: string, exitCode: ExitCode): { ok: false; error: CommandError } => ({
  ok: false,
  error: { message, exitCode },
});

const isNotFound = (err: unknown): boolean => err instanceof ApiError && err.status === 404;

const toFailure = (err: unknown): { ok: false; error: CommandError } => {
  if (err instanceof ValidationError) return fail(err.message, EXIT.VALIDATION);
  if (err instanceof ScanFailedError) return fail(err.message, EXIT.SCAN_FAILED);
  if (isNotFound(err)) return fail((err as ApiError).message, EXIT.NOT_FOUND);
  return fail(err instanceof Error ? err.message : String(err), EXIT.ERROR);
};

const validateFilters = (filters: CheckpointFilters): CheckpointFilters => ({
  stage: filters.stage === undefined ? undefined : validateStage(filters.stage),
  strength: filters.strength === undefined ? undefined : validateStrength(filters.strength),
  category: filters.category === undefined ? undefined : validateCategory(filters.category),
  ar: filters.ar === undefined ? undefined : validateArPractice(filters.ar),
  version: filters.version === undefined ? undefined : validateMethodologyVersion(filters.version),
});

const CATALOG_MISSING = "The checkpoint catalog is not available on this server yet.";

/** A 404 on one id can also mean that the server has no catalog yet. */
const catalogExists = async (): Promise<boolean> => {
  try {
    await listCheckpoints();
    return true;
  } catch (err) {
    if (isNotFound(err)) return false;
    throw err;
  }
};

export const runCheckpoints = async (filters: CheckpointFilters): Promise<CommandResult<CheckpointList>> => {
  try {
    return { ok: true, data: await listCheckpoints(validateFilters(filters)) };
  } catch (err) {
    if (isNotFound(err)) return fail(CATALOG_MISSING, EXIT.NOT_FOUND);
    return toFailure(err);
  }
};

export const runExplain = async (id: string): Promise<CommandResult<CheckpointDefinition>> => {
  try {
    const cleanId = validateCheckpointId(id);
    try {
      return { ok: true, data: await getCheckpoint(cleanId) };
    } catch (err) {
      if (!isNotFound(err)) throw err;
      if (!(await catalogExists())) return fail(CATALOG_MISSING, EXIT.NOT_FOUND);
      return fail(`Unknown checkpoint id: ${cleanId}. Run isagentready checkpoints for the list.`, EXIT.NOT_FOUND);
    }
  } catch (err) {
    return toFailure(err);
  }
};

export type MethodologyView =
  | { kind: "methodology"; document: MethodologyDocument }
  | { kind: "changelog"; document: ChangelogDocument }
  | { kind: "scoring"; document: ScoringDocument };

export interface MethodologyOptions {
  version?: string;
  changelog?: boolean;
  scoring?: boolean;
}

export const runMethodology = async (options: MethodologyOptions): Promise<CommandResult<MethodologyView>> => {
  try {
    if (options.changelog && options.scoring) throw new ValidationError("Use --changelog or --scoring, not both.");
    if (options.changelog && options.version !== undefined) {
      throw new ValidationError("Use --changelog without --version. The changelog covers all versions.");
    }
    const version = options.version === undefined ? undefined : validateMethodologyVersion(options.version);
    try {
      if (options.changelog) return { ok: true, data: { kind: "changelog", document: await getMethodologyChangelog() } };
      if (options.scoring) {
        const scoringVersion = version ?? (await getMethodology()).version;
        return { ok: true, data: { kind: "scoring", document: await getMethodologyScoring(scoringVersion) } };
      }
      return { ok: true, data: { kind: "methodology", document: await getMethodology(version) } };
    } catch (err) {
      if (!isNotFound(err)) throw err;
      const subject = version ? `Methodology version ${version}` : "The methodology document";
      return fail(`${subject} is not available on this server.`, EXIT.NOT_FOUND);
    }
  } catch (err) {
    return toFailure(err);
  }
};

const notCompleted = (scan: ScanResult, domain: string): { ok: false; error: CommandError } | null => {
  if (scan.status === "completed") return null;
  if (scan.status === "failed") return fail(`Scan failed for ${domain}`, EXIT.SCAN_FAILED);
  return fail(`Scan for ${domain} is ${scan.status}. Run: isagentready scan ${domain}`, EXIT.ERROR);
};

/** The server has no report 4.0 for the latest scan. */
const NO_REPORT_STATUSES = [404, 409];

/**
 * Gets report 4.0 for a scan whose categories have no weight (methodology 2027-01). Null for a scan
 * under an older methodology. Only this report tells if a checkpoint applies to the site, so a missing
 * report is an error.
 */
const fetchReport = async (scan: ScanResult): Promise<ScanReport | null> => {
  const categories = scan.categories ?? [];
  if (scan.status !== "completed" || categories.length === 0 || categories.some((category) => category.weight > 0)) return null;
  const report = await getScanReport(scan.domain).catch((err: unknown) => {
    if (err instanceof ApiError && NO_REPORT_STATUSES.includes(err.status)) return null;
    throw err;
  });
  if (report?.id === scan.id) return report;
  throw new Error(
    report === null
      ? `The server has no report for the latest scan of ${scan.domain}, so it is not known which checkpoints apply. Run the command again later.`
      : `A new scan of ${scan.domain} completed during this command. Run the command again.`
  );
};

interface FetchedScan {
  ok: true;
  scan: ScanResult;
  report: ScanReport | null;
  domain: string;
}

const fetchScan = async (
  domain: string,
  failing: boolean
): Promise<FetchedScan | { ok: false; error: CommandError }> => {
  try {
    const cleanDomain = validateDomain(domain);
    const scan = await getScanResults(cleanDomain, { failing, contract: true });
    const unfinished = notCompleted(scan, cleanDomain);
    if (unfinished) return unfinished;
    const report = await fetchReport(scan);
    return { ok: true, scan: withReport(scan, report), report, domain: cleanDomain };
  } catch (err) {
    return toFailure(err);
  }
};

/** Gets the latest result with the contract fields, with only the fail and partial checkpoints. */
export const runResultsFailing = async (domain: string): Promise<CommandResult<ScanResult>> => {
  const fetched = await fetchScan(domain, true);
  if (!fetched.ok) return fetched;
  return { ok: true, data: filterFailing(fetched.scan) };
};

export interface CheckpointInScan {
  domain: string;
  completed_at: string | null;
  methodology_version: string | null;
  checkpoint: Checkpoint;
}

const scanContext = (scan: ScanResult, domain: string): Omit<CheckpointInScan, "checkpoint"> => ({
  domain,
  completed_at: scan.completed_at ?? null,
  methodology_version: scan.methodology_version ?? null,
});

const definitionOf = async (id: string): Promise<CheckpointDefinition | null> => {
  try {
    return await getCheckpoint(id);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
};

/** Why the scan has no result for a checkpoint of the catalog. */
const absenceReason = (definition: CheckpointDefinition, scan: ScanResult): string => {
  const retired = definition.lifecycle?.retired;
  if (retired) return ` Methodology ${retired} retired this checkpoint.`;
  return scan.methodology_version
    ? ` The scan uses methodology ${scan.methodology_version}, and this checkpoint started in ${definition.lifecycle?.introduced ?? "another version"}.`
    : "";
};

type Located = { ok: true; checkpoint: Checkpoint } | { ok: false; error: CommandError };

/** Finds the first of the ids. Report 4.0 lists all ids of a checkpoint, also the retired ones. */
const findAny = (
  { scan, report }: FetchedScan,
  ids: ReadonlyArray<string | null | undefined>
): Checkpoint | null => {
  for (const id of ids) {
    if (!id) continue;
    const listed = reportCheckpoints(report).find((cp) => cp.checkpoint_id === id || cp.legacy_ids.includes(id));
    for (const known of [id, ...(listed ? [listed.checkpoint_id, ...listed.legacy_ids] : [])]) {
      const checkpoint = findCheckpoint(scan, known);
      if (checkpoint) return checkpoint;
    }
  }
  return null;
};

/**
 * Finds a checkpoint in a scan. For an id that is not in the scan or its report, the catalog
 * gives the other id of the checkpoint, or the checkpoint that replaced it.
 */
const locateCheckpoint = async (fetched: FetchedScan, id: string): Promise<Located> => {
  const { scan, domain } = fetched;
  const direct = findAny(fetched, [id]);
  if (direct) return { ok: true, checkpoint: direct };
  const missing = `No checkpoint ${id} in the scan result for ${domain}.`;
  let definition: CheckpointDefinition | null;
  try {
    definition = await definitionOf(id);
  } catch (err) {
    return toFailure(err);
  }
  if (!definition) return fail(missing, EXIT.NOT_FOUND);
  const checkpoint = findAny(fetched, [definition.id, definition.legacy_id, definition.lifecycle?.replaced_by]);
  if (checkpoint) return { ok: true, checkpoint };
  return fail(`${missing}${absenceReason(definition, scan)}`, EXIT.NOT_FOUND);
};

/** Report 4.0 for the text output of a scan. Null when the server has none, or when the request fails. */
export const headlineReport = async (scan: ScanResult): Promise<ScanReport | null> => {
  try {
    return await fetchReport(scan);
  } catch {
    return null;
  }
};

/** Gets one checkpoint from the latest result, with the contract fields. */
export const runResultsCheckpoint = async (domain: string, id: string): Promise<CommandResult<CheckpointInScan>> => {
  let cleanId: string;
  try {
    cleanId = validateCheckpointId(id);
  } catch (err) {
    return toFailure(err);
  }

  const fetched = await fetchScan(domain, false);
  if (!fetched.ok) return fetched;

  const located = await locateCheckpoint(fetched, cleanId);
  if (!located.ok) return located;
  return { ok: true, data: { ...scanContext(fetched.scan, fetched.domain), checkpoint: located.checkpoint } };
};

/**
 * What the status means for a fix loop. Only `fail` gives exit code 5.
 * - pass: the checkpoint passes.
 * - fail: the status is fail or partial and the checkpoint applies to the site.
 * - not_applicable: the checkpoint does not apply to the site. Nothing to fix.
 * - skipped: the scan did not run the checkpoint. Nothing to fix now.
 * - informational: a training exposure check. It has no score. Nothing to fix.
 */
export type VerifyOutcome = "pass" | "fail" | "not_applicable" | "skipped" | "informational";

const outcomeOf = (cp: Checkpoint): VerifyOutcome => {
  if (cp.exposure_status !== undefined) return "informational";
  if (cp.applicable === false) return "not_applicable";
  if (cp.status === "pass") return "pass";
  if (cp.status === "skip") return "skipped";
  return "fail";
};

export interface VerifyReport {
  domain: string;
  checkpoint_id: string;
  legacy_id: string | null;
  name: string;
  status: CheckpointStatus;
  /** The server status of a training exposure check. Null for a category checkpoint. */
  exposure_status: string | null;
  passed: boolean;
  outcome: VerifyOutcome;
  failure: Failure | null;
  /** The scan details text. The current server sends it in place of `failure`. */
  details: string;
  /** Where the verify data comes from. Null when the server sends none. */
  verify_source: "scan" | "catalog" | null;
  /** Read-only check for the user. The CLI prints it and never runs it. */
  verify: Verify;
  command_executed: false;
  completed_at: string | null;
  methodology_version: string | null;
}

export interface VerifyOptions {
  /** Start a new scan before the check. */
  rescan?: boolean;
  onProgress?: (status: string) => void;
}

/** The scan result has no verify data on the current server. The catalog has it. */
const lookupVerify = async (
  cp: Checkpoint
): Promise<{ verify: Verify; stableId: string | null; source: "scan" | "catalog" } | null> => {
  if (cp.verify) return { verify: cp.verify, stableId: stableIdOf(cp), source: "scan" };
  try {
    const definition = await getCheckpoint(stableIdOf(cp) ?? cp.id);
    return definition.verify
      ? { verify: definition.verify, stableId: stableIdOf(definition), source: "catalog" }
      : null;
  } catch {
    return null;
  }
};

const fillVerify = (verify: Verify, domain: string): Verify => ({
  command: verify.command === null ? null : fillPlaceholders(verify.command, domain),
  expect: verify.expect ?? null,
  rescan: fillPlaceholders(verify.rescan, domain),
});

const rescan = async (domain: string, options: VerifyOptions): Promise<void> => {
  const initial = await startScan(`https://${domain}`);
  if (initial.status === "completed") return;
  await pollUntilComplete(domain, options.onProgress, { firstWaitSeconds: initial.retry_after });
};

/**
 * Gets the status of one checkpoint and the read-only verify command for it.
 * The command is data for the user. This function never runs it.
 */
export const runVerify = async (
  id: string,
  domain: string,
  options: VerifyOptions = {}
): Promise<CommandResult<VerifyReport>> => {
  let cleanId: string;
  let cleanDomain: string;
  try {
    cleanId = validateCheckpointId(id);
    cleanDomain = validateDomain(domain);
    if (options.rescan) await rescan(cleanDomain, options);
  } catch (err) {
    return toFailure(err);
  }

  const fetched = await fetchScan(cleanDomain, false);
  if (!fetched.ok) return fetched;

  const located = await locateCheckpoint(fetched, cleanId);
  if (!located.ok) return located;
  const cp = located.checkpoint;

  const found = await lookupVerify(cp);
  const checkpointId = stableIdOf(cp) ?? found?.stableId ?? cp.id;
  const verify = found
    ? fillVerify(found.verify, cleanDomain)
    : { command: null, expect: null, rescan: `isagentready verify ${checkpointId} ${cleanDomain} --rescan` };
  const passed = cp.status === "pass";
  const outcome = outcomeOf(cp);

  return {
    ok: true,
    data: {
      ...scanContext(fetched.scan, cleanDomain),
      checkpoint_id: checkpointId,
      legacy_id: legacyIdOf(cp),
      name: cp.name,
      status: cp.status,
      exposure_status: cp.exposure_status ?? null,
      passed,
      outcome,
      failure: cp.failure ?? null,
      details: cp.details ?? "",
      verify_source: found?.source ?? null,
      verify,
      command_executed: false,
    },
    exitCode: outcome === "fail" ? EXIT.CHECK_FAILED : EXIT.SUCCESS,
  };
};
