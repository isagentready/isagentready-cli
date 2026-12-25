// Model of the wait time that a 429 gives. The code under test is src/api.ts, not a copy:
// parseRetryAfter (through getScanResults) and the wait of pollUntilComplete.
// The model supplies the clock and the `Retry-After` header and the `retry_after` body field of the server.
import { respond } from "./host.js";
import type { ResponseLike } from "./host.js";
import { ApiError, createApiClient } from "../src/api.js";

const NOW = "Fri, 30 Oct 2026 13:30:00 GMT";
const IN_12_SECONDS = "Fri, 30 Oct 2026 13:30:12 GMT";
/** Also the current time of a server when the clock of the client is 5 seconds ahead. */
const SECONDS_AGO = "Fri, 30 Oct 2026 13:29:55 GMT";

/** TLA-ts reads only the standard date texts, so a header such as "soon" or "-5" is not in this list. */
type Header =
  | "none"
  | "0"
  | "30"
  | " 30 "
  | "Fri, 30 Oct 2026 13:30:12 GMT"
  | "Fri, 30 Oct 2026 13:29:55 GMT"
  | "2026-10-30";
type Hint = "none" | "zero" | "seconds" | "negative" | "fraction" | "text";

const HINT_VALUES: Record<Hint, unknown> = { none: undefined, zero: 0, seconds: 45, negative: -1, fraction: 1.5, text: "45" };
/** The wait in seconds that each body field gives. Null for a field without a valid wait. */
const HINT_SECONDS: Record<Hint, number | null> = { none: null, zero: 0, seconds: 45, negative: null, fraction: null, text: null };

/** The wait in seconds that each header gives. Null for a header without a valid wait. */
const HEADER_SECONDS: Record<Header, number | null> = {
  none: null,
  "0": 0,
  "30": 30,
  " 30 ": 30,
  [IN_12_SECONDS]: 12,
  [SECONDS_AGO]: 0,
  "2026-10-30": null,
};

let header: Header | null = null;
let hint: Hint | null = null;
/** `retryAfter` of the ApiError. */
let retryAfter: number | null = null;
let message: string | null = null;
/** The first wait in milliseconds that `pollUntilComplete` asks for after the 429. Null when it stops. */
let pollWait: number | null = null;

const host = globalThis as Record<string, unknown>;
Date.now = (): number => new Date(NOW).getTime();
// The poll ends at its first wait, so the deadline timer does not run.
host.setTimeout = (): number => 1;
host.clearTimeout = (): void => undefined;

const limited = (): ResponseLike =>
  respond(429, hint === null || hint === "none" ? {} : { retry_after: HINT_VALUES[hint] }, header === "none" ? null : header);

const client = createApiClient({ fetch: (async (): Promise<ResponseLike> => limited()) as unknown as typeof fetch });

/** The server answers one request, and one poll, with a 429. */
export const limit = async (withHeader: Header, withHint: Hint): Promise<void> => {
  if (header !== null) return;
  header = withHeader;
  hint = withHint;
  const err = await client.getScanResults("example.com").then(
    () => null,
    (reason: unknown) => reason
  );
  if (err instanceof ApiError) {
    retryAfter = err.retryAfter;
    message = err.message;
  }
  // The first wait ends the poll: the rule is about its length.
  const sleep = (ms: number): Promise<void> => {
    pollWait ??= ms;
    return Promise.reject(new Error("stop"));
  };
  await client.pollUntilComplete("example.com", undefined, { sleep }).catch(() => null);
};

/** ApiError.retryAfter: "Seconds to wait before a retry". A wait is a whole number that is not negative. */
export const waitIsUsable = (): boolean => retryAfter === null || (Number.isSafeInteger(retryAfter) && retryAfter >= 0);

/** A valid header decides the wait. Without one, a valid body field decides it. */
export const headerComesFirst = (): boolean => {
  if (header === null || hint === null || message === null) return true;
  return retryAfter === (HEADER_SECONDS[header] ?? HINT_SECONDS[hint]);
};

/** The error text names the wait that the error has. */
export const messageNamesTheWait = (): boolean =>
  message === null || message === (retryAfter === null ? "Rate limit exceeded." : `Rate limit exceeded. Retry after ${retryAfter} seconds.`);

/** `pollWaitMs` keeps at least 1 second between two polls: "Each poll uses API quota". */
export const pollWaitsAtLeastOneSecond = (): boolean => pollWait === null || pollWait >= 1000;

export const reachesAHeaderDate = (): boolean => retryAfter !== 12;
export const reachesABodyHint = (): boolean => retryAfter !== 45;
export const reachesAPollWait = (): boolean => pollWait !== 30_000;
