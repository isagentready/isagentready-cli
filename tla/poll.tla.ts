// Model of one `pollUntilComplete` call. The code under test is src/api.ts, not a copy.
// The model supplies the environment: a virtual clock, the timers, and a server that
// gives any answer to each poll. A request takes no virtual time unless it stalls.
import { respond } from "./host.js";
import type { ResponseLike, SignalLike } from "./host.js";
import { createApiClient } from "../src/api.js";

/** What the server answers to one poll. */
type Reply =
  | "pending" // 200, no wait hint
  | "running60" // 200 with retry_after 60
  | "completed"
  | "failed"
  | "canceled"
  | "malformed" // 200 with a body that is not a scan
  | "limited0" // 429 with Retry-After: 0
  | "limited30" // 429 with Retry-After: 30
  | "limitedLong" // 429 with Retry-After: 1800
  | "limitedNoHint" // 429 without a wait hint
  | "error500";

interface Timer {
  id: number;
  at: number;
  run: () => void;
}

/** POLL_DEADLINE_MS in src/api.ts. */
const DEADLINE_MS = 300_000;
/** The shortest wait of `pollWaitMs` in src/api.ts. */
const SHORTEST_WAIT_MS = 1000;

/** The answers of the server in one poll. A mix of both sets makes the search too large. */
let answers!: "zeroWait" | "otherWaits";
const ZERO_WAIT_REPLIES: readonly Reply[] = ["limited0", "pending", "completed"];

/** If the transport rejects a request when its signal aborts. The native fetch does. */
let honorsAbort!: boolean;
/** The virtual clock in milliseconds. */
let now = 0;
let timers: Timer[] = [];
/** Gives the answer to the request in flight. Null when no request is in flight. */
let answerRequest: ((reply: Reply) => void) | null = null;
let lastRequestAt: number | null = null;
/** The virtual time between the two latest requests. */
let gap: number | null = null;
let lastReply: Reply | null = null;
/** True when the latest answer came after the end of the operation. */
let answeredAfterEnd = false;
/** "idle", "polling", "completed", or the message of the error that ended the operation. */
let outcome = "idle";
/** True when the client sent a request or reported progress after the end of the operation. */
let activeAfterEnd = false;

const host = globalThis as Record<string, unknown>;
Date.now = (): number => now;
host.setTimeout = (run: () => void, ms: number): number => {
  const used = timers.map((timer) => timer.id);
  const id = [1, 2, 3, 4].find((candidate) => !used.includes(candidate)) ?? 0;
  timers = [...timers, { id, at: now + ms, run }];
  return id;
};
host.clearTimeout = (id: number): void => {
  timers = timers.filter((timer) => timer.id !== id);
};

const scan = (status: string, retryAfter?: number): object => ({
  id: "scan-1",
  domain: "example.com",
  status,
  ...(retryAfter === undefined ? {} : { retry_after: retryAfter }),
});

const ANSWERS: Record<Reply, () => ResponseLike> = {
  pending: () => respond(200, scan("pending")),
  running60: () => respond(200, scan("running", 60)),
  completed: () => respond(200, scan("completed")),
  failed: () => respond(200, scan("failed")),
  canceled: () => respond(200, scan("canceled")),
  malformed: () => respond(200, { status: "pending" }),
  limited0: () => respond(429, {}, "0"),
  limited30: () => respond(429, {}, "30"),
  limitedLong: () => respond(429, {}, "1800"),
  limitedNoHint: () => respond(429, {}),
  error500: () => respond(500, { message: "Server error" }),
};

/** The error that must end the operation after an answer. Null when the poll can go on. */
const ENDS_WITH: Partial<Record<Reply, string>> = {
  failed: "Scan failed for example.com",
  canceled: "Scan canceled for example.com",
  malformed: "Unexpected scan response",
  limitedLong: "Rate limit exceeded. Retry after 1800 seconds.",
  limitedNoHint: "Rate limit exceeded.",
  error500: "Server error",
};

const isOver = (): boolean => outcome !== "idle" && outcome !== "polling";

const transport = (_url: string, init: { signal?: SignalLike }): Promise<ResponseLike> =>
  new Promise((resolve, reject) => {
    if (isOver()) activeAfterEnd = true;
    gap = lastRequestAt === null ? null : now - lastRequestAt;
    lastRequestAt = now;
    const onAbort = (): void => {
      answerRequest = null;
      reject(new Error("This operation was aborted"));
    };
    answerRequest = (reply): void => {
      init.signal?.removeEventListener("abort", onAbort);
      resolve(ANSWERS[reply]());
    };
    if (honorsAbort) init.signal?.addEventListener("abort", onAbort);
  });

const client = createApiClient({ fetch: transport as unknown as typeof fetch });

/** The CLI or an SDK user starts the poll, with or without the wait hint of the scan start. */
export const start = (hint: "none" | "five"): void => {
  if (outcome !== "idle") return;
  outcome = "polling";
  const onProgress = (): void => {
    if (isOver()) activeAfterEnd = true;
  };
  client.pollUntilComplete("example.com", onProgress, hint === "five" ? { firstWaitSeconds: 5 } : {}).then(
    () => {
      outcome = "completed";
    },
    (error: Error) => {
      outcome = error.message;
    }
  );
};

/** The server answers the request in flight. */
export const reply = (kind: Reply): void => {
  if (answerRequest === null) return;
  if (answers === "zeroWait" ? !ZERO_WAIT_REPLIES.includes(kind) : kind === "limited0") return;
  const answer = answerRequest;
  answerRequest = null;
  lastReply = kind;
  answeredAfterEnd = isOver();
  answer(kind);
};

/** Time passes until the next timer. With a request in flight, the request stalls for that time. */
export const tick = (): void => {
  const next = timers.reduce<Timer | null>((first, timer) => (first === null || timer.at < first.at ? timer : first), null);
  if (next === null) return;
  timers = timers.filter((timer) => timer.id !== next.id);
  now = Math.max(now, next.at);
  next.run();
};

/** "Each poll uses API quota": the client waits at least one second between two requests. */
export const waitsBetweenRequests = (): boolean => gap === null || gap >= SHORTEST_WAIT_MS;

/** The operation stops at the deadline of five minutes. */
export const sendsNoRequestAtTheDeadline = (): boolean => lastRequestAt === null || lastRequestAt < DEADLINE_MS;

/** The operation gives a result only for a completed scan. */
export const completesOnlyOnCompleted = (): boolean => outcome !== "completed" || lastReply === "completed";

/** An answer that cannot be polled past ends the operation with the matching error. */
export const reportsTheServerAnswer = (): boolean => {
  const expected = lastReply === null ? undefined : ENDS_WITH[lastReply];
  return expected === undefined || answeredAfterEnd || outcome === expected;
};

/** After the end of the operation the client sends no request and reports no progress. */
export const isQuietAfterTheEnd = (): boolean => !activeAfterEnd;

/** After the end of the operation no timer stays behind, apart from a request that the transport cannot abort. */
export const leavesNoTimerBehind = (): boolean => !isOver() || answerRequest !== null || timers.length === 0;

export const reachesACompletedScan = (): boolean => !(outcome === "completed" && now === 0);
export const reachesAFailedScan = (): boolean => !(outcome === "Scan failed for example.com" && now === 0);
export const reachesALongLimit = (): boolean => !(outcome === "Rate limit exceeded. Retry after 1800 seconds." && now === 0);
export const reachesTheShortestWait = (): boolean => !(lastReply === "limited0" && gap === SHORTEST_WAIT_MS && now === SHORTEST_WAIT_MS);
export const reachesTheWaitOfALimit = (): boolean => !(lastReply === "limited30" && gap === 30_000 && now === 30_000);
export const reachesALimitNearTheDeadline = (): boolean => !(outcome === "Rate limit exceeded. Retry after 30 seconds." && now === 270_000);
export const reachesTheTimeout = (): boolean => !(outcome === "Scan timed out after 300s" && lastReply === null);
export const reachesAnAnswerAfterTheEnd = (): boolean => !(answeredAfterEnd && gap === null);
