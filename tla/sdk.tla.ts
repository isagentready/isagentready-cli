// Model of the errors of the SDK. The code under test is src/sdk.ts with src/api.ts, not a copy.
// The model supplies the transport: each way in which the requests of one call can end.
import { respond } from "./host.js";
import type { ResponseLike } from "./host.js";
import { createClient } from "../src/sdk.js";
import type { Client, Result } from "../src/sdk.js";

type Transport =
  | "ok"
  | "refused" // fetch rejects: no connection
  | "dropped" // status 200, but the connection breaks before the end of the body
  | "notJson" // status 200 with a body that is not JSON
  | "wrongShape" // status 200 with JSON of another shape
  | "http401"
  | "http429" // with Retry-After: 1800
  | "http502"; // with a body that is not JSON

type Method = keyof Client;

let method: Method | null = null;
let transport: Transport | null = null;
/** How the promise of the call ended. */
let settled: "ok" | "error" | "rejected" | null = null;
let kind: string | null = null;
let status: number | null = null;
let retryAfter: number | null = null;

const host = globalThis as Record<string, unknown>;
// Each call ends at the first answer, so the clock stands still and no timer runs.
Date.now = (): number => 0;
host.setTimeout = (): number => 1;
host.clearTimeout = (): void => undefined;

const REPORT = {
  id: "scan-1",
  domain: "example.com",
  outcome: { status: "scored", reason: null },
  access_gate: { checkpoint: null, blocker: null, remedy: null },
  categories: [],
  panels: [],
  issues: [],
};
const SCAN = { id: "scan-1", domain: "example.com", status: "completed" };
const DEFINITION = { id: "ia.openapi", legacy_id: "4.5", name: "OpenAPI" };

const BODIES: Record<Method, object> = {
  getMethodology: { version: "2027-01", checkpoints: [] },
  getCheckpoint: DEFINITION,
  listCheckpoints: { checkpoints: [DEFINITION] },
  getMethodologyChangelog: { changelog: [{ version: "2027-01" }] },
  getMethodologyScoring: { version: "2027-01" },
  getRankings: { entries: [SCAN], total: 1 },
  getScanResults: SCAN,
  getScanReport: REPORT,
  startScan: SCAN,
  pollUntilComplete: SCAN,
};

/** A response whose body cannot be read. */
const broken = (code: number, error: Error): ResponseLike => ({ ...respond(code, null), json: () => Promise.reject(error) });

const ANSWERS: Record<Transport, (body: object) => Promise<ResponseLike>> = {
  ok: async (body) => respond(200, body),
  refused: () => Promise.reject(new TypeError("fetch failed")),
  dropped: async () => broken(200, new TypeError("terminated")),
  notJson: async () => broken(200, new SyntaxError("Unexpected token")),
  wrongShape: async () => respond(200, { hello: "world" }),
  http401: async () => respond(401, { detail: "Not authorized" }),
  http429: async () => respond(429, { error: "limited" }, "1800"),
  http502: async () => broken(502, new SyntaxError("Unexpected token")),
};

const CALLS: Record<Method, (client: Client) => Promise<Result<unknown>>> = {
  getMethodology: (client) => client.getMethodology(),
  getCheckpoint: (client) => client.getCheckpoint("ia.openapi"),
  listCheckpoints: (client) => client.listCheckpoints(),
  getMethodologyChangelog: (client) => client.getMethodologyChangelog(),
  getMethodologyScoring: (client) => client.getMethodologyScoring("2027-01"),
  getRankings: (client) => client.getRankings(),
  getScanResults: (client) => client.getScanResults("example.com"),
  getScanReport: (client) => client.getScanReport("example.com"),
  startScan: (client) => client.startScan("https://example.com"),
  pollUntilComplete: (client) => client.pollUntilComplete("example.com"),
};

/** A program calls one method of the SDK. A behavior has one call. The calls do not depend on each other. */
export const call = async (name: Method, end: Transport): Promise<void> => {
  if (method !== null) return;
  method = name;
  transport = end;
  const client = createClient({ fetch: (() => ANSWERS[end](BODIES[name])) as unknown as typeof fetch });
  try {
    const result = await CALLS[name](client);
    settled = result.ok ? "ok" : "error";
    if (result.ok) return;
    kind = result.error.kind;
    status = result.error.status;
    retryAfter = result.error.retryAfter;
  } catch {
    settled = "rejected";
  }
};

/** README: "Each method returns `{ ok: true, data }` or `{ ok: false, error }`." */
export const neverRejects = (): boolean => settled !== "rejected";

/** A call is ok only when the transport gives a full body of the correct shape. */
export const okOnlyWithData = (): boolean => settled === null || (settled === "ok") === (transport === "ok");

/** README: "Errors include `kind`, `message`, HTTP `status` when available, and a `retryAfter` wait". */
export const httpErrorHasItsStatus = (): boolean => {
  if (transport === "http401") return kind === "http" && status === 401 && retryAfter === null;
  if (transport === "http429") return kind === "http" && status === 429 && retryAfter === 1800;
  if (transport === "http502") return kind === "http" && status === 502 && retryAfter === null;
  return status === null && retryAfter === null;
};

/** A body that is not JSON, or JSON of another shape, is an invalid response. */
export const badBodyIsInvalidResponse = (): boolean => (transport !== "notJson" && transport !== "wrongShape") || kind === "invalid_response";

/**
 * SdkError: "HTTP, transport, configuration or response decoding failure". A connection that breaks is one of these.
 * The kind "operation" is for a scan that failed, was canceled or timed out.
 */
export const brokenConnectionIsNoOperationError = (): boolean => (transport !== "refused" && transport !== "dropped") || kind !== "operation";

export const reachesData = (): boolean => settled !== "ok";
