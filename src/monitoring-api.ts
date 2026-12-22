import {
  ApiResponseError,
  ApiTransportError,
  BASE_URL,
  ClientConfigError,
  apiErrorOf,
  createTransport,
  isRecord,
} from "./api.js";
import type { ApiClientOptions } from "./api.js";
import { redactTokens, validateManagementToken, validateUuid } from "./validate.js";

export type PolicyProfile =
  | "stable_core"
  | "ai_search_visibility"
  | "browser_agent_usability"
  | "api_tool_readiness"
  | "agentic_commerce";
export type MinimumStatus = "fail" | "partial" | "pass";
export type Schedule = "daily" | "weekly";
export type MonitoringLocale = "en" | "nl";
export type ChannelKind = "email" | "webhook";
export type Conclusion = "success" | "failure" | "neutral" | "error";
export type Severity = "none" | "info" | "warning" | "critical";
type MeasuredStatus = "missing" | "skip" | "fail" | "partial" | "pass";

export interface MonitoringChannel {
  id: string;
  kind: ChannelKind;
  status: "pending" | "verified" | "disabled";
  /** The masked address, or the host of the webhook. */
  target: string;
  verified_at: string | null;
}

export interface MonitoringSite {
  id: string;
  domain: string;
  status: "pending" | "verified" | "paused" | "ownership_lost";
  schedule: Schedule | null;
  next_run_at: string | null;
  /** 0 before the first policy. */
  current_policy_version: number;
  locale: MonitoringLocale;
  ownership_expires_at: string | null;
  channels: MonitoringChannel[];
}

export interface RequiredCheck {
  id: string;
  minimum_status: MinimumStatus;
}

export interface PolicyException {
  checkpoint_id: string;
  reason: string;
  expires_at: string;
}

export interface MonitoringPolicy {
  id: string;
  version: number;
  schema_version: string;
  methodology_version: string;
  profile: string;
  baseline_scan_id: string;
  required_checks: RequiredCheck[];
  exceptions: PolicyException[];
  created_at: string;
}

export interface ScanProjection {
  scan_id: string;
  methodology_version: string;
  /** Null when the scan has no score. This is not a score of 0. */
  profile_score: number | null;
}

export interface MonitoringChange {
  checkpoint_id: string;
  from: MeasuredStatus;
  to: MeasuredStatus;
}

export interface MonitoringViolation {
  checkpoint_id: string;
  minimum_status: MinimumStatus;
  current_status: MeasuredStatus;
  /** True when an exception of the policy accepts this violation. */
  excepted: boolean;
  exception_expires_at?: string | null;
}

/** The comparison of a run with the baseline. An older run can hold fewer fields. */
export interface MonitoringEvaluation {
  schema_version?: string;
  run_id?: string;
  site_id?: string;
  policy?: { id: string; version: number; profile: string };
  baseline?: ScanProjection;
  current?: ScanProjection;
  evaluated_at?: string;
  comparison?: "comparable" | "methodology_changed" | "scan_failed";
  reason?: string;
  conclusion?: Conclusion;
  severity?: Severity;
  methodology_changed?: boolean;
  profile_delta?: number | null;
  standards_update?: {
    action_required: boolean;
    from_version: string | null;
    to_version: string;
    practices: Array<{
      checkpoint_id: string;
      change: "introduced" | "revised";
      name: string;
      status: "pass" | "partial" | "fail";
      why: string | null;
      recommendation: string | null;
    }>;
    retired_checkpoint_ids: string[];
  };
  changes?: MonitoringChange[];
  violations?: MonitoringViolation[];
}

export interface MonitoringRun {
  id: string;
  scan_id: string;
  policy_id: string;
  baseline_scan_id: string;
  scheduled_for: string;
  status: "awaiting_scan" | "evaluated" | "scan_failed";
  conclusion: Conclusion | null;
  severity: Severity | null;
  methodology_changed: boolean;
  result: MonitoringEvaluation | null;
  evaluated_at: string | null;
}

export interface MonitoringHistory {
  runs: MonitoringRun[];
}

/** The result of the latest run. The server gives it only as an HTTP status. */
export type MonitoringState = "passed" | "pending" | "failed" | "scan_failed";

export interface MonitoringStatus extends MonitoringEvaluation {
  state: MonitoringState;
  run_id: string;
  generated_at: string;
  latest_run_at: string;
  next_run_at: string | null;
}

export interface MonitoringClaim {
  site: MonitoringSite;
  /** The server sends the token one time only. */
  management_token: string;
  proof_url: string;
  challenge: string;
}

export interface MonitoringChannelResult {
  channel: MonitoringChannel;
  /** Only for a webhook. The server sends the secret one time only. */
  webhook_secret?: string;
}

export interface NewMonitoringSite {
  url: string;
  locale?: MonitoringLocale;
}

export interface MonitoringSiteUpdate {
  status?: "verified" | "paused";
  schedule?: Schedule;
  locale?: MonitoringLocale;
}

export interface NewMonitoringPolicy {
  /** A UUID. The same UUID again gives the same policy version, so a retry is safe. */
  request_id: string;
  schema_version: "1";
  profile: PolicyProfile;
  baseline_scan_id: string;
  required_checks: RequiredCheck[];
  exceptions?: PolicyException[];
}

export interface NewMonitoringChannel {
  /** A UUID. The same UUID again gives the same channel, without its secret. */
  request_id: string;
  kind: ChannelKind;
  target: string;
}

export interface HistoryOptions {
  /** 1 to 100. The server uses 25 without it. */
  limit?: number;
  /** The ID of a run. The answer starts with the run before it. */
  before?: string;
}

/** The site and its management token. */
export interface MonitoringAccess {
  siteId: string;
  token: string;
}

export interface MonitoringApi {
  createSite: (input: NewMonitoringSite) => Promise<MonitoringClaim>;
  recoverSite: (siteId: string) => Promise<{ status: string }>;
  verifyOwnership: (access: MonitoringAccess) => Promise<{ status: string }>;
  getSite: (access: MonitoringAccess) => Promise<MonitoringSite>;
  updateSite: (access: MonitoringAccess, update: MonitoringSiteUpdate) => Promise<MonitoringSite>;
  deleteSite: (access: MonitoringAccess) => Promise<void>;
  getPolicy: (access: MonitoringAccess) => Promise<MonitoringPolicy>;
  createPolicy: (access: MonitoringAccess, input: NewMonitoringPolicy) => Promise<MonitoringPolicy>;
  getStatus: (access: MonitoringAccess) => Promise<MonitoringStatus>;
  listRuns: (access: MonitoringAccess, options?: HistoryOptions) => Promise<MonitoringHistory>;
  getRunDiff: (access: MonitoringAccess, runId: string) => Promise<MonitoringEvaluation>;
  createChannel: (access: MonitoringAccess, input: NewMonitoringChannel) => Promise<MonitoringChannelResult>;
  rotateChannelSecret: (access: MonitoringAccess, channelId: string) => Promise<MonitoringChannelResult>;
  deleteChannel: (access: MonitoringAccess, channelId: string) => Promise<void>;
}

const SITES = "/api/v1/monitoring/sites";
const HTTP_NO_CONTENT = 204;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

const STATE_OF_HTTP_STATUS = new Map<number, MonitoringState>([
  [200, "passed"],
  [202, "pending"],
  [412, "failed"],
  [503, "scan_failed"],
]);

type Guard<T> = (value: unknown) => value is T;

const hasTexts = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  isRecord(value) && keys.every((key) => typeof value[key] === "string");
const listOf = (value: unknown, keys: string[]): boolean =>
  Array.isArray(value) && value.every((item) => hasTexts(item, keys));
const optionalOf = (value: unknown, check: (present: unknown) => boolean): boolean => value == null || check(value);

const isChannel: Guard<MonitoringChannel> = (value): value is MonitoringChannel =>
  hasTexts(value, ["id", "kind", "status", "target"]);
const isSite: Guard<MonitoringSite> = (value): value is MonitoringSite =>
  hasTexts(value, ["id", "domain", "status"]) && Array.isArray(value.channels) && value.channels.every(isChannel);
const isPolicy: Guard<MonitoringPolicy> = (value): value is MonitoringPolicy =>
  hasTexts(value, ["id", "profile", "methodology_version", "baseline_scan_id"]) &&
  typeof value.version === "number" &&
  listOf(value.required_checks, ["id", "minimum_status"]) &&
  listOf(value.exceptions, ["checkpoint_id"]);
const isProjection = (value: unknown): boolean => hasTexts(value, ["scan_id"]);
const isEvaluation: Guard<MonitoringEvaluation> = (value): value is MonitoringEvaluation =>
  isRecord(value) &&
  optionalOf(value.baseline, isProjection) &&
  optionalOf(value.current, isProjection) &&
  optionalOf(value.changes, (changes) => listOf(changes, ["checkpoint_id", "from", "to"])) &&
  optionalOf(value.violations, (items) => listOf(items, ["checkpoint_id", "minimum_status", "current_status"])) &&
  optionalOf(
    value.standards_update,
    (update) => hasTexts(update, ["to_version"]) && listOf(update.practices, ["checkpoint_id", "status"])
  );
const isStatusBody = (value: unknown): value is Omit<MonitoringStatus, "state"> =>
  hasTexts(value, ["run_id", "latest_run_at"]) && isEvaluation(value);
const isHistory: Guard<MonitoringHistory> = (value): value is MonitoringHistory =>
  isRecord(value) &&
  Array.isArray(value.runs) &&
  value.runs.every((run) => hasTexts(run, ["id", "status", "scheduled_for"]) && optionalOf(run.result, isEvaluation));
const isClaim: Guard<MonitoringClaim> = (value): value is MonitoringClaim =>
  hasTexts(value, ["management_token", "proof_url", "challenge"]) && isSite(value.site);
const isChannelResult: Guard<MonitoringChannelResult> = (value): value is MonitoringChannelResult =>
  isRecord(value) &&
  isChannel(value.channel) &&
  (value.webhook_secret === undefined || typeof value.webhook_secret === "string");
const isAccepted: Guard<{ status: string }> = (value): value is { status: string } => hasTexts(value, ["status"]);

const unexpected = (): ApiResponseError => new ApiResponseError("Unexpected monitoring response");

/** A token must not cross a network as plain text. */
const requireSafeOrigin = (baseUrl: string): void => {
  const { protocol, hostname } = new URL(baseUrl);
  if (protocol === "https:" || LOOPBACK_HOSTS.includes(hostname)) return;
  throw new ClientConfigError("Monitoring needs an HTTPS origin, because each request can hold a token");
};

/** The operations of the public monitoring API. They fail with the errors of the other API operations. */
export const createMonitoringApi = (configuration: ApiClientOptions = {}): MonitoringApi => {
  const transport = createTransport(configuration);
  requireSafeOrigin(configuration.baseUrl ?? BASE_URL);

  /** A redirect fails: a redirected POST can become a GET, and the token belongs to one origin. */
  const send = async (path: string, init: RequestInit = {}, token?: string): Promise<Response> => {
    try {
      return await transport.send(`${SITES}${path}`, {
        ...init,
        redirect: "error",
        headers: token === undefined ? {} : { Authorization: `Bearer ${validateManagementToken(token)}` },
      });
    } catch (error) {
      if (error instanceof ApiTransportError) throw new ApiTransportError(redactTokens(error.message));
      throw error;
    }
  };

  const read = async <T>(response: Response, isValid: Guard<T>): Promise<T> => {
    if (!response.ok) throw await apiErrorOf(response);
    const body: unknown = await response.json().catch(() => null);
    if (!isValid(body)) throw unexpected();
    return body;
  };

  const sitePath = (siteId: string): string => `/${validateUuid(siteId, "site ID")}`;
  const channelPath = (access: MonitoringAccess, channelId: string): string =>
    `${sitePath(access.siteId)}/channels/${validateUuid(channelId, "channel ID")}`;
  const post = (body?: unknown): RequestInit =>
    body === undefined ? { method: "POST" } : { method: "POST", body: JSON.stringify(body) };

  const remove = async (path: string, token: string): Promise<void> => {
    const response = await send(path, { method: "DELETE" }, token);
    if (!response.ok) throw await apiErrorOf(response);
    if (response.status !== HTTP_NO_CONTENT) throw unexpected();
  };

  const getStatus = async (access: MonitoringAccess): Promise<MonitoringStatus> => {
    const response = await send(`${sitePath(access.siteId)}/status`, {}, access.token);
    const state = STATE_OF_HTTP_STATUS.get(response.status);
    if (state === undefined) throw response.ok ? unexpected() : await apiErrorOf(response);
    // A 503 is also the answer of a server that cannot do the request. Only a body with a run is a result.
    const body: unknown = await response.clone().json().catch(() => null);
    if (isStatusBody(body)) return { state, ...body };
    throw response.ok ? unexpected() : await apiErrorOf(response);
  };

  return {
    getStatus,
    createSite: async (input) => read(await send("", post(input)), isClaim),
    recoverSite: async (siteId) => read(await send(`${sitePath(siteId)}/recovery`, post()), isAccepted),
    verifyOwnership: async ({ siteId, token }) =>
      read(await send(`${sitePath(siteId)}/verify`, post(), token), isAccepted),
    getSite: async ({ siteId, token }) => read(await send(sitePath(siteId), {}, token), isSite),
    updateSite: async ({ siteId, token }, update) =>
      read(await send(sitePath(siteId), { method: "PATCH", body: JSON.stringify(update) }, token), isSite),
    deleteSite: async ({ siteId, token }) => remove(sitePath(siteId), token),
    getPolicy: async ({ siteId, token }) => read(await send(`${sitePath(siteId)}/policy`, {}, token), isPolicy),
    createPolicy: async ({ siteId, token }, input) =>
      read(await send(`${sitePath(siteId)}/policies`, post(input), token), isPolicy),
    listRuns: async ({ siteId, token }, { limit, before } = {}) => {
      const query = new URLSearchParams({
        ...(limit === undefined ? {} : { limit: String(limit) }),
        ...(before === undefined ? {} : { before: validateUuid(before, "run ID") }),
      }).toString();
      return read(await send(`${sitePath(siteId)}/history${query && `?${query}`}`, {}, token), isHistory);
    },
    getRunDiff: async ({ siteId, token }, runId) =>
      read(await send(`${sitePath(siteId)}/runs/${validateUuid(runId, "run ID")}/diff`, {}, token), isEvaluation),
    createChannel: async (access, input) =>
      read(await send(`${sitePath(access.siteId)}/channels`, post(input), access.token), isChannelResult),
    rotateChannelSecret: async (access, channelId) =>
      read(await send(`${channelPath(access, channelId)}/rotate-secret`, post(), access.token), isChannelResult),
    deleteChannel: async (access, channelId) => remove(channelPath(access, channelId), access.token),
  };
};
