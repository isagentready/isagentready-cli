export const BASE_URL = "https://isagentready.com";

/** Agent readiness stage from the agentready.org spec. */
export type Stage = "find" | "read" | "act";

/** Spec strength. `null` marks an informational checkpoint. */
export type Strength = "MUST" | "SHOULD" | "MAY" | null;

export type EvidenceType = "measured_study" | "scanner_data" | "recommendation";

export type ArMapping = "full" | "partial" | "none";

export type CheckpointStatus = "pass" | "partial" | "fail" | "skip";

export interface Reference {
  title: string;
  url: string;
  kind?: "spec" | "study" | "guide";
}

export interface FixStep {
  order: number;
  action: string;
  code_example: string | null;
  language: string | null;
}

export interface Fix {
  summary: string;
  steps: FixStep[];
  skill?: { name: string; anchor: string } | null;
}

/**
 * A read-only check that the user can run. The CLI prints the command and
 * never runs it. `command` is null when no shell check is possible.
 */
export interface Verify {
  command: string | null;
  expect: string | null;
  rescan: string;
}

export interface Lifecycle {
  introduced: string;
  revised: string[];
  retired: string | null;
  replaced_by: string | null;
}

/** Aggregate result rates from the latest published benchmark snapshot. */
export interface Aggregate {
  benchmark_version: string;
  denominator: number;
  rates: { pass: number; partial: number; fail: number; skip: number };
  source_url: string;
}

export interface Failure {
  reason_code: string;
  message: string | null;
  observed: Record<string, unknown>;
  expected: string | null;
}

export interface ScoreImpact {
  score_before: number;
  score_after: number;
  score_delta: number;
  exact_score_delta: number;
}

/** Checkpoint definition from the shared contract. `id` is the stable id. */
export interface CheckpointDefinition {
  id: string;
  legacy_id: string;
  ar_practice_ids: string[];
  ar_mapping: ArMapping;
  name: string;
  category: string;
  stage: Stage;
  strength: Strength;
  /** Whether the legacy strength follows AgentReady or an independent scoring policy. */
  strength_source?: "agentready" | "isagentready_policy" | "information" | null;
  /** Normative strengths per mapped AgentReady practice, separate from scoring policy. */
  ar_strengths?: Record<string, Strength>;
  evidence_type: EvidenceType;
  evidence_source?: { title: string; url: string } | null;
  evidence_tier?: string;
  score_role?: string;
  maturity?: string;
  profiles?: string[];
  applicability?: { mode: string; surfaces: string[]; condition: string | null };
  why?: string;
  references?: Reference[];
  fix?: Fix;
  verify?: Verify;
  lifecycle?: Lifecycle;
  methodology_version: string;
  detail_url: string;
  aggregate?: Aggregate | null;
}

/**
 * Checkpoint in a scan result. The v1 payload keeps the legacy id in `id`.
 * The contract fields are present only when the server sends them.
 */
export interface Checkpoint
  extends Partial<Omit<CheckpointDefinition, "id" | "name" | "why" | "references">> {
  id: string;
  /** Stable id (`ia.<slug>`) when `id` holds the legacy id. */
  checkpoint_id?: string | null;
  /** Earlier name of `checkpoint_id`. The current server does not send it. */
  stable_id?: string;
  name: string;
  status: CheckpointStatus;
  score: number;
  max_score: number;
  details: string | null;
  recommendation?: string | null;
  why?: string;
  code_example?: string;
  references?: Reference[];
  applicable?: boolean;
  failure?: Failure | null;
  score_impact?: ScoreImpact | null;
  priority?: string | null;
  /** The purpose profiles that use this checkpoint, for example `api_tool_readiness`. */
  profile_applicability?: string[];
  /**
   * Set by the CLI for a training exposure check. These checks have no score,
   * so `status` is "skip" and this field holds the server status (for example not_found).
   */
  exposure_status?: string;
}

/** Checkpoint result with the full contract fields. */
export type CheckpointResult = Checkpoint & Partial<CheckpointDefinition>;

export interface Category {
  category: string;
  label: string;
  score: number | null;
  max_score: number;
  /**
   * The weight in percent. It is 0 in a scan under methodology 2027-01: its score
   * comes from the headline categories of `ScanReport`.
   */
  weight: number;
  /** The share of the applicable points that the site has, or null when the server gives none. */
  percentage?: number | null;
  checkpoints: Checkpoint[];
}

export interface Issue {
  id: string;
  checkpoint_id?: string | null;
  stable_id?: string;
  name: string;
  priority?: string;
  status: CheckpointStatus;
  category?: string;
  stage?: Stage;
  strength?: Strength;
  evidence?: string;
  recommendation?: string | null;
  references?: Reference[];
  score_role?: string;
  maturity?: string;
  potential_gain?: number;
  score_impact?: ScoreImpact | null;
}

export interface ProfileResult {
  applicable: boolean;
  completeness?: string;
  grade: string | null;
  score: number | null;
}

export interface ScoreContext {
  scope?: string;
  methodology_version?: string;
  completeness?: string;
  detected_surfaces?: string[];
  measured_coverage?: { applicable_points: number; earned_points: number };
  outcome_validation?: string;
}

/** The number of checkpoints with each status, for each stage. */
export type StageSummary = Record<Stage, Record<CheckpointStatus, number>>;

export interface SpecAlignment {
  agentready_spec: string;
  url: string;
  license?: string;
}

/** One training exposure check (`te.1` to `te.5`). The server does not score these checks. */
export interface TrainingExposureCheck {
  id: string;
  checkpoint_id?: string | null;
  stable_id?: string;
  legacy_id?: string;
  name: string;
  /** For example found, not_found, partial, fail or unknown. */
  status: string;
  details?: string;
  extra?: unknown;
}

export interface TrainingExposure {
  summary?: string;
  checks?: TrainingExposureCheck[];
}

/** Bounded technical evidence, not a conformance certificate or task execution result. */
export interface ArAssessment {
  conformance: "not_verified";
  methodology_version: string | null;
  evidence_scope: "bounded_scan" | "historical_scan";
  stage_order: Stage[];
  act_applicability: "unknown";
  interpretation: string;
  practices: Array<{
    id: string;
    stage: Stage;
    strength: Strength;
    verification_status: "not_verified";
    prerequisite_status: "not_applicable" | "not_verified";
    coverage: "partial";
    scope: string;
    limitations: string;
    checks: Array<{
      checkpoint_id: string;
      status: CheckpointStatus | "unverified";
      evidence_basis?: "checkpoint_outcome" | "discovery_links";
      observed?: Record<string, unknown>;
    }>;
    failed_checkpoint_ids: string[];
    partial_checkpoint_ids: string[];
    unverified_checkpoint_ids: string[];
  }>;
}

export interface ScanResult {
  id: string;
  domain: string;
  status: "pending" | "running" | "completed" | "failed" | "canceled";
  schema_version?: string;
  contract_version?: string;
  ar_assessment?: ArAssessment;
  overall_score?: number | null;
  letter_grade?: string | null;
  scan_duration_ms?: number;
  completed_at?: string;
  categories?: Category[];
  message?: string;
  poll_url?: string;
  /** Seconds the server asks a client to wait before the next poll. */
  retry_after?: number;
  issues?: Issue[];
  training_exposure?: TrainingExposure;
  profiles?: Record<string, ProfileResult>;
  methodology_version?: string;
  score_context?: ScoreContext;
  stage_summary?: StageSummary;
  spec_alignment?: SpecAlignment;
}

/** The part of a checkpoint in the score of report contract 4.0. */
export type ReportRole = "gate" | "headline" | "bonus" | "informational" | "hygiene" | "usage_preference";

/** A checkpoint of report contract 4.0. */
export interface ReportCheckpoint {
  checkpoint_id: string;
  legacy_ids: string[];
  name: string;
  role: ReportRole;
  status: CheckpointStatus | "not_measured";
  score: number | null;
  max_score: number | null;
  /** False for a checkpoint that does not apply to the site, and for each `role` without points. */
  applicable: boolean;
  details: string | null;
  recommendation: string | null;
  stage: Stage | null;
  strength: Strength;
  fix?: Fix | null;
  verify?: Verify | null;
  failure?: Failure | null;
}

/** A headline category. `score` and `percentage` are null unless `state` is `scored`. */
export interface HeadlineCategory {
  id: string;
  label: string;
  /** The weight in percent. */
  weight: number;
  state: "scored" | "not_applicable" | "unavailable";
  score: number | null;
  max_score: number | null;
  percentage: number | null;
  grade: string | null;
  unavailable_reason: string | null;
  checkpoints: ReportCheckpoint[];
}

/** Checkpoints that do not change the score. */
export interface ReportPanel {
  id: string;
  label: string;
  note?: string | null;
  adoption_percentage: number | null;
  checkpoints: ReportCheckpoint[];
}

/** A finding that lowers the score. `score_impact.exact_score_delta` holds its gain. */
export interface ReportIssue {
  checkpoint_id: string;
  legacy_ids: string[];
  category: string;
  name: string;
  status: CheckpointStatus;
  priority: string;
  potential_gain: number;
  score_impact: ScoreImpact | null;
  recommendation: string | null;
  evidence: string | null;
  stage: Stage | null;
  strength: Strength;
}

/** Why the scanner could not read a site, or the one action that solves it. */
export interface GateMessage {
  message: { text: string };
}

/** Report contract 4.0 of a scan under methodology 2027-01. */
export interface ScanReport {
  schema_version: string;
  contract_version: string;
  id: string;
  domain: string;
  status: ScanResult["status"];
  methodology_version: string;
  outcome: { status: "scored" | "not_measurable" | "incomplete"; reason: string | null };
  overall_score: number | null;
  letter_grade: string | null;
  grade_bands: GradeBand[];
  access_gate: {
    passed: boolean | null;
    checkpoint: ReportCheckpoint | null;
    blocker: GateMessage | null;
    remedy: GateMessage | null;
  };
  categories: HeadlineCategory[];
  panels: ReportPanel[];
  issues: ReportIssue[];
  stage_summary?: StageSummary;
  spec_alignment?: SpecAlignment;
}

export interface ArPractice {
  id: string;
  name: string;
  stage: Stage;
  strength: Strength;
  evidence: string;
  checkpoint_ids: string[];
}

export interface ChangelogEntry {
  version: string;
  date: string;
  summary: string;
  introduced: string[];
  revised: string[];
  retired: string[];
}

export interface MethodologyDocument {
  version: string;
  supported_versions: string[];
  spec_alignment: SpecAlignment;
  stages: Array<{ id: Stage; name: string; summary: string }>;
  strength_rule: string;
  evidence_types: EvidenceType[];
  ar_practices: ArPractice[];
  changelog: ChangelogEntry[];
  scoring?: { href: string };
  checkpoints: CheckpointDefinition[];
}

/** A grade starts at `min_score` and ends below the next band. */
export interface GradeBand {
  grade: string;
  min_score: number;
}

/** Scoring weights. The methodology spec document holds none of these values. */
export interface ScoringDocument {
  version: string;
  spec?: { href: string };
  /** The weight of each category as a fraction of 1. */
  category_weights?: Record<string, number>;
  /** The bands, highest first. */
  grade_bands?: GradeBand[];
  /** What each `score_role` means. */
  score_roles?: Record<string, string>;
  checkpoints?: Array<{
    id: string;
    legacy_id?: string | null;
    category?: string;
    max_score: number | null;
    score_role?: string;
  }>;
}

export interface CheckpointList {
  checkpoints: CheckpointDefinition[];
  count?: number;
  methodology_version?: string;
}

export interface ChangelogDocument {
  changelog: ChangelogEntry[];
}

export interface CheckpointFilters {
  stage?: string;
  strength?: string;
  category?: string;
  ar?: string;
  /** Methodology version (for example 2027-01). Default: current. */
  version?: string;
}

export interface ScanResultOptions {
  /** Ask the server for the failing checkpoints only. */
  failing?: boolean;
  /** Ask the server for the full checkpoint contract fields. */
  contract?: boolean;
}

export interface RankingsResponse {
  entries: ScanResult[];
  total: number;
  page: number;
  per_page: number;
  total_pages: number;
}

export interface RankingsOptions {
  page?: number;
  per_page?: number;
  grade_range?: "high" | "mid" | "low";
  search?: string;
  sort?: "score_desc" | "score_asc" | "domain" | "newest";
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    /** Seconds to wait before a retry, from Retry-After on a 429. */
    public readonly retryAfter: number | null = null,
    /** The error code of the server, for example `claim_pending`. */
    public readonly code: string | null = null,
    /** What the server refused in the request, from `details` of a 422. */
    public readonly details: string | null = null
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const HTTP_TOO_MANY_REQUESTS = 429;
const MILLISECONDS_PER_SECOND = 1000;

const parseRetryAfter = (response: Response, body: { retry_after?: unknown } | null): number | null => {
  const value = response.headers.get("retry-after");
  if (value !== null && /^\d+$/.test(value.trim())) {
    const seconds = Number(value);
    if (Number.isSafeInteger(seconds)) return seconds;
  }
  if (value !== null) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime()) && date.toUTCString().toLowerCase() === value.trim().toLowerCase()) {
      return Math.max(0, Math.ceil((date.getTime() - Date.now()) / MILLISECONDS_PER_SECOND));
    }
  }
  return typeof body?.retry_after === "number" && Number.isSafeInteger(body.retry_after) && body.retry_after >= 0
    ? body.retry_after : null;
};

export interface PollOptions {
  /** Replaces the real wait, for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Seconds to wait before the first poll, from the scan start response. */
  firstWaitSeconds?: number;
}

/** Instance options shared by the CLI transport and SDK. */
export interface ApiClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  userAgent?: string;
}

/** Public API operations without process-global configuration. */
export interface ApiClient {
  getScanResults: (domain: string, options?: ScanResultOptions) => Promise<ScanResult>;
  getScanReport: (domain: string) => Promise<ScanReport>;
  listCheckpoints: (filters?: CheckpointFilters) => Promise<CheckpointList>;
  getCheckpoint: (id: string) => Promise<CheckpointDefinition>;
  getMethodology: (version?: string) => Promise<MethodologyDocument>;
  getMethodologyChangelog: () => Promise<ChangelogDocument>;
  getMethodologyScoring: (version: string) => Promise<ScoringDocument>;
  startScan: (url: string) => Promise<ScanResult>;
  getRankings: (options?: RankingsOptions) => Promise<RankingsResponse>;
  pollUntilComplete: (domain: string, onProgress?: (status: string) => void, options?: PollOptions) => Promise<ScanResult>;
}

/** Invalid client configuration, before any request is sent. */
export class ClientConfigError extends Error {}

/** A successful HTTP response with an unexpected body shape. */
export class ApiResponseError extends Error {}

/** Fetch could not reach the configured API. */
export class ApiTransportError extends Error {}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks a scan envelope before its status or polling hint can control a client. */
export const isScanResult = (value: unknown): value is ScanResult =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.domain === "string" &&
  typeof value.status === "string" &&
  ["pending", "running", "completed", "failed", "canceled"].includes(value.status) &&
  (value.retry_after === undefined ||
    (typeof value.retry_after === "number" &&
      Number.isFinite(value.retry_after) && value.retry_after >= 0));

type Check = (value: unknown) => boolean;

const isText: Check = (value) => typeof value === "string";
const optional = (check: Check): Check => (value) => value === undefined || value === null || check(value);
const listOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);
const shape = (fields: Record<string, Check>): Check => (value) =>
  isRecord(value) && Object.entries(fields).every(([key, check]) => check(value[key]));

const isAmount: Check = (value) => typeof value === "number" && Number.isFinite(value);
const isPercentage: Check = (value) => typeof value === "number" && value >= 0 && value <= 100;
const CATEGORY_STATES: readonly unknown[] = ["scored", "not_applicable", "unavailable"];
/** A scored category always has a percentage. */
const hasPercentageOfState: Check = (value) =>
  isRecord(value) && CATEGORY_STATES.includes(value.state) && (value.state !== "scored" || isPercentage(value.percentage));
const allOf = (...checks: Check[]): Check => (value) => checks.every((check) => check(value));
const isReportCheckpoint = shape({
  checkpoint_id: isText,
  legacy_ids: listOf(isText),
  name: isText,
  role: isText,
  status: isText,
  score: optional(isAmount),
  max_score: optional(isAmount),
  applicable: (value) => typeof value === "boolean",
  details: optional(isText),
  stage: optional(isText),
  strength: optional(isText),
  fix: optional(shape({ summary: isText, steps: listOf(shape({ order: isAmount, action: isText })) })),
  verify: optional(shape({ command: optional(isText) })),
});
const isGateMessage = shape({ message: shape({ text: isText }) });
const isReportShape = shape({
  id: isText,
  domain: isText,
  outcome: shape({ status: isText, reason: optional(isText) }),
  access_gate: shape({
    checkpoint: optional(isReportCheckpoint),
    blocker: optional(isGateMessage),
    remedy: optional(isGateMessage),
  }),
  categories: listOf(
    allOf(
      shape({
        label: isText,
        weight: isPercentage,
        unavailable_reason: optional(isText),
        checkpoints: listOf(isReportCheckpoint),
      }),
      hasPercentageOfState
    )
  ),
  panels: listOf(shape({ label: isText, checkpoints: listOf(isReportCheckpoint) })),
  issues: listOf(
    shape({
      checkpoint_id: isText,
      name: isText,
      status: isText,
      stage: optional(isText),
      strength: optional(isText),
      recommendation: optional(isText),
      score_impact: optional(shape({ score_delta: isAmount, exact_score_delta: isAmount })),
    })
  ),
});

/** Checks the parts of a report that a client reads without a further check. */
export const isScanReport = (value: unknown): value is ScanReport => isReportShape(value);

/** The request functions of one origin and one fetch. */
export interface Transport {
  /** Sends a request and gives the response for each HTTP status. */
  send: (path: string, options?: RequestInit) => Promise<Response>;
  /** Sends a request and gives the JSON body. An error status gives an ApiError. */
  request: <T>(path: string, options?: RequestInit) => Promise<T>;
}

/** The `details` of a problem as text: a text, or the messages of each field. */
const detailsText = (details: unknown): string | null => {
  if (typeof details === "string") return details;
  if (!isRecord(details)) return null;
  const fields = Object.entries(details).map(([field, messages]) => `${field} ${[messages].flat().join(", ")}`);
  return fields.length > 0 ? fields.join("; ") : null;
};

/** The error of a response with an error status. `clean` can change the body before the error reads it. */
export const apiErrorOf = async (
  response: Response,
  clean: (body: unknown) => unknown = (body) => body
): Promise<ApiError> => {
  const body = clean(await response.json().catch(() => null)) as {
    error?: string;
    message?: string;
    detail?: string;
    title?: string;
    retry_after?: unknown;
    details?: unknown;
  } | null;
  const code = typeof body?.error === "string" ? body.error : null;
  const message = body?.message ?? body?.detail ?? body?.error ?? body?.title ?? `HTTP ${response.status}`;

  if (response.status === HTTP_TOO_MANY_REQUESTS) {
    const retryAfter = parseRetryAfter(response, body);
    const wait = retryAfter === null ? "" : ` Retry after ${retryAfter} seconds.`;
    return new ApiError(`Rate limit exceeded.${wait}`, response.status, retryAfter, code);
  }

  return new ApiError(message, response.status, null, code, detailsText(body?.details));
};

/** Checks the configuration and builds the request functions. */
export const createTransport = (configuration: ApiClientOptions = {}): Transport => {
  let origin: URL;
  try {
    origin = new URL(configuration.baseUrl ?? BASE_URL);
  } catch {
    throw new ClientConfigError("baseUrl must be an HTTP or HTTPS origin");
  }
  if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password ||
      origin.search || origin.hash || origin.pathname !== "/") {
    throw new ClientConfigError("baseUrl must be an HTTP or HTTPS origin without credentials, path, query or fragment");
  }
  const baseUrl = origin.origin;

  const send = async (path: string, options?: RequestInit): Promise<Response> => {
    try {
      return await (configuration.fetch ?? globalThis.fetch)(`${baseUrl}${path}`, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": configuration.userAgent ?? "isagentready-cli",
          ...options?.headers,
        },
      });
    } catch (error) {
      throw new ApiTransportError(error instanceof Error ? error.message : "Request failed");
    }
  };

  const request = async <T>(path: string, options?: RequestInit): Promise<T> => {
    const response = await send(path, options);
    if (!response.ok) throw await apiErrorOf(response);
    return response.json() as Promise<T>;
  };

  return { send, request };
};

/** Builds an isolated transport while retaining the CLI's existing API. */
export const createApiClient = (configuration: ApiClientOptions = {}): ApiClient => {
  const { request } = createTransport(configuration);

  const queryString = (params: URLSearchParams): string => {
    const query = params.toString();
    return query ? `?${query}` : "";
  };

  const getScanResults = (domain: string, options: ScanResultOptions = {}, signal?: AbortSignal): Promise<ScanResult> => {
    const params = new URLSearchParams();
    if (options.failing) params.set("checkpoints", "failing");
    if (options.contract) params.set("include", "contract");
    return request<ScanResult>(`/api/v1/scan/${encodeURIComponent(domain)}${queryString(params)}`, { signal });
  };

  /**
   * Gets report contract 4.0 of the latest scan: the headline categories with their
   * weights. The server answers 409 for a scan under a methodology before 2027-01.
   */
  const getScanReport = async (domain: string): Promise<ScanReport> => {
    const report = await request<unknown>(`/api/v2/scans/${encodeURIComponent(domain)}/report`);
    if (!isScanReport(report)) throw new ApiResponseError("Unexpected report response");
    return report;
  };

  /** Accepts a bare array or an object that holds the array under `key`. */
  const unwrapList = (body: unknown, key: string): Record<string, unknown> => {
    if (Array.isArray(body)) return { [key]: body };
    if (isRecord(body) && Array.isArray(body[key])) return body;
    throw new ApiResponseError(`Expected an array or a ${key} array in the API response`);
  };

  /** Accepts a bare object or an object that holds it under `key`. */
  const unwrapItem = <T>(body: unknown, key: string): T =>
    (isRecord(body) && isRecord(body[key]) ? body[key] : body) as T;

  const CHECKPOINT_FILTER_KEYS = ["stage", "strength", "category", "ar", "version"] as const;

  /** Lists checkpoint definitions. The server filters on stage, strength, category, AR practice and methodology version. */
  const listCheckpoints = async (filters: CheckpointFilters = {}): Promise<CheckpointList> => {
    const params = new URLSearchParams();
    for (const key of CHECKPOINT_FILTER_KEYS) {
      const value = filters[key];
      if (value) params.set(key, value);
    }
    const body = await request<unknown>(`/api/v2/checkpoints${queryString(params)}`);
    return unwrapList(body, "checkpoints") as unknown as CheckpointList;
  };

  /** Gets one checkpoint definition. The server accepts the stable id and the legacy id. */
  const getCheckpoint = async (id: string): Promise<CheckpointDefinition> =>
    unwrapItem<CheckpointDefinition>(
      await request<unknown>(`/api/v2/checkpoints/${encodeURIComponent(id)}`),
      "checkpoint"
    );

  /** Gets the current methodology, or one version of it. */
  const getMethodology = (version?: string): Promise<MethodologyDocument> =>
    request<MethodologyDocument>(
      version ? `/api/v2/methodology/${encodeURIComponent(version)}` : "/api/v2/methodology"
    );

  const getMethodologyChangelog = async (): Promise<ChangelogDocument> =>
    unwrapList(await request<unknown>("/api/v2/methodology/changelog"), "changelog") as unknown as ChangelogDocument;

  /** Gets the scoring weights of one methodology version. */
  const getMethodologyScoring = (version: string): Promise<ScoringDocument> =>
    request<ScoringDocument>(`/api/v2/methodology/${encodeURIComponent(version)}/scoring`);

  const startScan = (url: string): Promise<ScanResult> =>
    request<ScanResult>("/api/v1/scan", {
      method: "POST",
      body: JSON.stringify({ url }),
    });

  const getRankings = (options: RankingsOptions = {}): Promise<RankingsResponse> => {
    const params = new URLSearchParams();
    if (options.page) params.set("page", String(options.page));
    if (options.per_page) params.set("per_page", String(options.per_page));
    if (options.grade_range) params.set("grade_range", options.grade_range);
    if (options.search) params.set("search", options.search);
    if (options.sort) params.set("sort", options.sort);

    const query = params.toString();
    return request<RankingsResponse>(`/api/v1/rankings${query ? `?${query}` : ""}`);
  };

  /** Poll wait when the server sends no hint. Each poll uses API quota. */
  const DEFAULT_POLL_SECONDS = 5;
  const MAX_POLL_SECONDS = 60;
  const POLL_DEADLINE_MS = 5 * 60 * 1000;


  const realSleep = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    });

  const pollWaitMs = (seconds: number | undefined): number =>
    Math.min(Math.max(seconds ?? DEFAULT_POLL_SECONDS, 1), MAX_POLL_SECONDS) * 1000;

  /**
   * Polls the scan result until it completes. Waits the Retry-After seconds that
   * the server sends between polls and after a 429, so one scan does not use up
   * the hourly API quota.
   */
  const pollUntilComplete = async (
    domain: string,
    onProgress?: (status: string) => void,
    options: PollOptions = {}
  ): Promise<ScanResult> => {
    const deadline = Date.now() + POLL_DEADLINE_MS;
    const controller = new AbortController();
    const sleep = options.sleep ?? ((ms: number): Promise<void> => realSleep(ms, controller.signal));
    const timeoutMessage = `Scan timed out after ${POLL_DEADLINE_MS / 1000}s`;

    const poll = async (): Promise<ScanResult> => {
      if (options.firstWaitSeconds !== undefined) await sleep(pollWaitMs(options.firstWaitSeconds));

      while (Date.now() < deadline) {
        let waitMs: number;

        try {
          const result = await getScanResults(domain, {}, controller.signal);

          if (controller.signal.aborted) throw new Error(timeoutMessage);
          if (!isScanResult(result)) throw new ApiResponseError("Unexpected scan response");
          if (result.status === "completed") return result;
          if (result.status === "failed") throw new Error(`Scan failed for ${domain}`);
          if (result.status === "canceled") throw new Error(`Scan canceled for ${domain}`);

          onProgress?.(result.status);
          waitMs = pollWaitMs(result.retry_after);
        } catch (err) {
          const limited = err instanceof ApiError && err.status === HTTP_TOO_MANY_REQUESTS;
          const retryMs = limited && err.retryAfter !== null ? err.retryAfter * 1000 : null;
          if (retryMs === null || Date.now() + retryMs >= deadline) throw err;
          waitMs = retryMs;
        }

        await sleep(waitMs);
      }

      throw new Error(timeoutMessage);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        // Keep abort errors from replacing the operation's timeout result.
        reject(new Error(timeoutMessage));
        controller.abort();
      }, Math.max(0, deadline - Date.now()));
    });

    try {
      return await Promise.race([poll(), expired]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  return { getScanResults, getScanReport, listCheckpoints, getCheckpoint, getMethodology, getMethodologyChangelog, getMethodologyScoring, startScan, getRankings, pollUntilComplete };
};

const defaultClient = createApiClient();
export const getScanResults: ApiClient["getScanResults"] = defaultClient.getScanResults;
export const getScanReport: ApiClient["getScanReport"] = defaultClient.getScanReport;
export const listCheckpoints: ApiClient["listCheckpoints"] = defaultClient.listCheckpoints;
export const getCheckpoint: ApiClient["getCheckpoint"] = defaultClient.getCheckpoint;
export const getMethodology: ApiClient["getMethodology"] = defaultClient.getMethodology;
export const getMethodologyChangelog: ApiClient["getMethodologyChangelog"] = defaultClient.getMethodologyChangelog;
export const getMethodologyScoring: ApiClient["getMethodologyScoring"] = defaultClient.getMethodologyScoring;
export const startScan: ApiClient["startScan"] = defaultClient.startScan;
export const getRankings: ApiClient["getRankings"] = defaultClient.getRankings;
export const pollUntilComplete: ApiClient["pollUntilComplete"] = defaultClient.pollUntilComplete;
