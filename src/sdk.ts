import {
  ValidationError,
  validateDomain,
  validateUrl,
  validateCheckpointId,
  validateMethodologyVersion,
  validateStage,
  validateStrength,
  validateCategory,
  validateArPractice,
  validateManagementToken,
  validateUuid,
} from "./validate.js";
import {
  ApiError,
  ApiResponseError,
  ApiTransportError,
  ClientConfigError,
  createApiClient,
  isScanReport,
  isScanResult,
} from "./api.js";
import type {
  ApiClient,
  ApiClientOptions,
  MethodologyDocument,
  CheckpointDefinition,
  CheckpointList,
  ChangelogDocument,
  ScoringDocument,
  RankingsResponse,
  RankingsOptions,
  ScanReport,
  ScanResult,
  ScanResultOptions,
  CheckpointFilters,
  PollOptions,
} from "./api.js";

import { createMonitoringApi } from "./monitoring-api.js";
import type {
  HistoryOptions,
  MonitoringAccess,
  MonitoringApi,
  MonitoringChannelResult,
  MonitoringClaim,
  MonitoringEvaluation,
  MonitoringHistory,
  MonitoringPolicy,
  MonitoringSite,
  MonitoringSiteUpdate,
  MonitoringStatus,
  NewMonitoringChannel,
  NewMonitoringPolicy,
  NewMonitoringSite,
} from "./monitoring-api.js";

export type {
  HistoryOptions,
  MonitoringChange,
  MonitoringChannel,
  MonitoringChannelResult,
  MonitoringClaim,
  MonitoringEvaluation,
  MonitoringHistory,
  MonitoringPolicy,
  MonitoringRun,
  MonitoringSite,
  MonitoringSiteUpdate,
  MonitoringState,
  MonitoringStatus,
  MonitoringViolation,
  NewMonitoringChannel,
  NewMonitoringPolicy,
  NewMonitoringSite,
  PolicyException,
  RequiredCheck,
} from "./monitoring-api.js";

export type {
  ArAssessment,
  Category,
  Checkpoint,
  CheckpointDefinition,
  CheckpointFilters,
  CheckpointList,
  ChangelogDocument,
  MethodologyDocument,
  PollOptions,
  RankingsOptions,
  RankingsResponse,
  ScanReport,
  ScanResult,
  ScanResultOptions,
  ScoringDocument,
} from "./api.js";

/** A successful response or a handled SDK error. */
export type Result<T> = { ok: true; data: T } | { ok: false; error: SdkError };

/** HTTP, transport, configuration or response decoding failure. */
export interface SdkError {
  kind: "http" | "network" | "invalid_input" | "invalid_response" | "operation";
  message: string;
  status: number | null;
  retryAfter: number | null;
  /** The error code of the server, for example `claim_pending`. Only from the monitoring functions. */
  code?: string;
  /** What the server refused in the request. Only from the monitoring functions. */
  details?: string;
}

/** Per-client origin and native-fetch-compatible transport. Defaults to the public API. */
export type ClientOptions = Omit<ApiClientOptions, "userAgent">;

/** Typed SDK operations. Importing this module never starts the CLI. */
export interface Client {
  getMethodology: (version?: string) => Promise<Result<MethodologyDocument>>;
  getCheckpoint: (id: string) => Promise<Result<CheckpointDefinition>>;
  listCheckpoints: (filters?: CheckpointFilters) => Promise<Result<CheckpointList>>;
  getMethodologyChangelog: () => Promise<Result<ChangelogDocument>>;
  getMethodologyScoring: (version: string) => Promise<Result<ScoringDocument>>;
  getRankings: (options?: RankingsOptions) => Promise<Result<RankingsResponse>>;
  getScanResults: (domain: string, options?: ScanResultOptions) => Promise<Result<ScanResult>>;
  /** The headline categories and weights of a scan under methodology 2027-01. HTTP 409 for an older scan. */
  getScanReport: (domain: string) => Promise<Result<ScanReport>>;
  startScan: (url: string) => Promise<Result<ScanResult>>;
  pollUntilComplete: (
    domain: string,
    onProgress?: (status: string) => void,
    options?: PollOptions,
  ) => Promise<Result<ScanResult>>;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const methodology = (value: unknown): value is MethodologyDocument =>
  record(value) && typeof value.version === "string" && Array.isArray(value.checkpoints);

const checkpoint = (value: unknown): value is CheckpointDefinition =>
  record(value) &&
  typeof value.id === "string" &&
  typeof value.name === "string" &&
  typeof value.legacy_id === "string";
const catalog = (value: unknown): value is CheckpointList =>
  record(value) && Array.isArray(value.checkpoints) && value.checkpoints.every(checkpoint);
const changelog = (value: unknown): value is ChangelogDocument =>
  record(value) &&
  Array.isArray(value.changelog) &&
  value.changelog.every((entry: unknown) => record(entry) && typeof entry.version === "string");
const scoring = (value: unknown): value is ScoringDocument =>
  record(value) && typeof value.version === "string";
const rankings = (value: unknown): value is RankingsResponse =>
  record(value) &&
  Array.isArray(value.entries) &&
  value.entries.every(isScanResult) &&
  typeof value.total === "number";

const checked = (value: unknown, validator: (input: string) => string, label: string): string => {
  if (typeof value !== "string") throw new ValidationError(`${label} must be a string`);
  return validator(value);
};

const filters = (input: CheckpointFilters = {}): CheckpointFilters => {
  if (!record(input)) throw new ValidationError("Checkpoint filters must be an object");
  return {
    ...(input.stage !== undefined ? { stage: checked(input.stage, validateStage, "stage") } : {}),
    ...(input.strength !== undefined
      ? { strength: checked(input.strength, validateStrength, "strength") }
      : {}),
    ...(input.category !== undefined
      ? { category: checked(input.category, validateCategory, "category") }
      : {}),
    ...(input.ar !== undefined ? { ar: checked(input.ar, validateArPractice, "ar") } : {}),
    ...(input.version !== undefined
      ? { version: checked(input.version, validateMethodologyVersion, "version") }
      : {}),
  };
};

const sdkError = (error: unknown): SdkError => ({
  kind:
    error instanceof ClientConfigError || error instanceof ValidationError
      ? "invalid_input"
      : error instanceof ApiError
        ? "http"
        : error instanceof SyntaxError || error instanceof ApiResponseError
          ? "invalid_response"
          : error instanceof ApiTransportError
            ? "network"
            : "operation",
  message: error instanceof Error ? error.message : "Request failed",
  status: error instanceof ApiError ? error.status : null,
  retryAfter: error instanceof ApiError ? error.retryAfter : null,
});

const settledMonitoring = async <T>(run: () => Promise<T>): Promise<Result<T>> => {
  try {
    return { ok: true, data: await run() };
  } catch (error) {
    const { code = null, details = null } = error instanceof ApiError ? error : {};
    return {
      ok: false,
      error: { ...sdkError(error), ...(code === null ? {} : { code }), ...(details === null ? {} : { details }) },
    };
  }
};

/** Creates an isolated SDK client. Public methods return Result and never run verification commands. */
export const createClient = (options: ClientOptions = {}): Client => {
  const configuration = { ...options, userAgent: "isagentready-sdk" };
  const execute = async <T>(
    action: (api: ApiClient) => Promise<T>,
    valid: (value: unknown) => value is T,
  ): Promise<Result<T>> => {
    try {
      const data = await action(createApiClient(configuration));
      if (!valid(data)) {
        return {
          ok: false,
          error: {
            kind: "invalid_response",
            message: "Unexpected API response",
            status: null,
            retryAfter: null,
          },
        };
      }
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: sdkError(error) };
    }
  };
  return {
    getMethodology: (version): Promise<Result<MethodologyDocument>> =>
      execute(
        (api) =>
          api.getMethodology(
            version === undefined
              ? undefined
              : checked(version, validateMethodologyVersion, "version"),
          ),
        methodology,
      ),
    getCheckpoint: (id): Promise<Result<CheckpointDefinition>> =>
      execute((api) => api.getCheckpoint(checked(id, validateCheckpointId, "id")), checkpoint),
    listCheckpoints: (input): Promise<Result<CheckpointList>> =>
      execute((api) => api.listCheckpoints(filters(input)), catalog),
    getMethodologyChangelog: (): Promise<Result<ChangelogDocument>> =>
      execute((api) => api.getMethodologyChangelog(), changelog),
    getMethodologyScoring: (version): Promise<Result<ScoringDocument>> =>
      execute(
        (api) => api.getMethodologyScoring(checked(version, validateMethodologyVersion, "version")),
        scoring,
      ),
    getRankings: (options): Promise<Result<RankingsResponse>> =>
      execute((api) => api.getRankings(options), rankings),
    getScanResults: (domain, options): Promise<Result<ScanResult>> =>
      execute(
        (api) => api.getScanResults(checked(domain, validateDomain, "domain"), options),
        isScanResult,
      ),
    getScanReport: (domain): Promise<Result<ScanReport>> =>
      execute((api) => api.getScanReport(checked(domain, validateDomain, "domain")), isScanReport),
    startScan: (url): Promise<Result<ScanResult>> =>
      execute((api) => api.startScan(checked(url, validateUrl, "url")), isScanResult),
    pollUntilComplete: (domain, onProgress, options): Promise<Result<ScanResult>> =>
      execute(
        (api) =>
          api.pollUntilComplete(checked(domain, validateDomain, "domain"), onProgress, options),
        isScanResult,
      ),
  };
};

/** The site ID, its management token and the options of the transport. */
export type MonitoringClientOptions = ClientOptions & MonitoringAccess;

/** The monitoring operations of one site. The token goes only to the monitoring routes. */
export interface MonitoringClient {
  getSite: () => Promise<Result<MonitoringSite>>;
  getPolicy: () => Promise<Result<MonitoringPolicy>>;
  /** The latest run. `state` is `failed` when a required check is below its minimum. That is not an SDK error. */
  getStatus: () => Promise<Result<MonitoringStatus>>;
  listRuns: (options?: HistoryOptions) => Promise<Result<MonitoringHistory>>;
  getRunDiff: (runId: string) => Promise<Result<MonitoringEvaluation>>;
  /** Asks for the check of the proof file. The server does the check later. */
  verifyOwnership: () => Promise<Result<{ status: string }>>;
  updateSite: (update: MonitoringSiteUpdate) => Promise<Result<MonitoringSite>>;
  /** Replaces the active policy and all of its exceptions. */
  createPolicy: (input: NewMonitoringPolicy) => Promise<Result<MonitoringPolicy>>;
  createChannel: (input: NewMonitoringChannel) => Promise<Result<MonitoringChannelResult>>;
  /** The old secret stops immediately. */
  rotateChannelSecret: (channelId: string) => Promise<Result<MonitoringChannelResult>>;
  deleteChannel: (channelId: string) => Promise<Result<void>>;
  /** Permanently deletes the monitor with its runs, policies, channels and imports. */
  deleteSite: () => Promise<Result<void>>;
}

/**
 * Creates a client for the monitor of one site. Read the token from a secret store or the
 * environment. A bad site ID or token gives an `invalid_input` error before a request.
 */
export const createMonitoringClient = ({ siteId, token, ...options }: MonitoringClientOptions): MonitoringClient => {
  const call = <T>(action: (api: MonitoringApi, access: MonitoringAccess) => Promise<T>): Promise<Result<T>> =>
    settledMonitoring(() =>
      action(createMonitoringApi({ ...options, userAgent: "isagentready-sdk" }), {
        siteId: checked(siteId, (value) => validateUuid(value, "site ID"), "siteId"),
        token: checked(token, validateManagementToken, "token"),
      }),
    );
  return {
    getSite: () => call((api, access) => api.getSite(access)),
    getPolicy: () => call((api, access) => api.getPolicy(access)),
    getStatus: () => call((api, access) => api.getStatus(access)),
    listRuns: (query) => call((api, access) => api.listRuns(access, query)),
    getRunDiff: (runId) => call((api, access) => api.getRunDiff(access, runId)),
    verifyOwnership: () => call((api, access) => api.verifyOwnership(access)),
    updateSite: (update) => call((api, access) => api.updateSite(access, update)),
    createPolicy: (input) => call((api, access) => api.createPolicy(access, input)),
    createChannel: (input) => call((api, access) => api.createChannel(access, input)),
    rotateChannelSecret: (channelId) => call((api, access) => api.rotateChannelSecret(access, channelId)),
    deleteChannel: (channelId) => call((api, access) => api.deleteChannel(access, channelId)),
    deleteSite: () => call((api, access) => api.deleteSite(access)),
  };
};

/**
 * Creates a monitor. The result holds `management_token`, which the server sends one time only.
 * Store it before you do anything else, and do not write it to a log.
 */
export const createMonitoringSite = (
  input: NewMonitoringSite,
  options: ClientOptions = {},
): Promise<Result<MonitoringClaim>> =>
  settledMonitoring(() => createMonitoringApi({ ...options, userAgent: "isagentready-sdk" }).createSite(input));

/** Asks for an e-mail with a link for a new management token. The answer does not tell if the site exists. */
export const recoverMonitoringSite = (
  siteId: string,
  options: ClientOptions = {},
): Promise<Result<{ status: string }>> =>
  settledMonitoring(() => createMonitoringApi({ ...options, userAgent: "isagentready-sdk" }).recoverSite(siteId));
