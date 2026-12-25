// Model of the exit code of the two commands that wait for a scan:
// `isagentready scan <url>` and `isagentready verify <id> <domain> --rescan`.
// For `verify --rescan` the code under test runs from end to end: runVerify in src/checkpoints.ts.
// `scanCommand` below is a transcription of the `scan` action in src/index.ts,
// because that file starts the CLI when it loads. The transcription leaves out the spinner and
// the output. All functions that it calls are the code under test: validateUrl, startScan,
// pollUntilComplete, printable and the EXIT table.
import { respond } from "./host.js";
import type { ResponseLike } from "./host.js";
import { pollUntilComplete, ScanFailedError, startScan } from "../src/api.js";
import { EXIT, runVerify } from "../src/checkpoints.js";
import { printable } from "../src/output.js";
import { validateUrl, ValidationError } from "../src/validate.js";

/** What the server answers to the scan start. */
type StartReply = "queued" | "cached" | "rejected";
/** What the server answers to one poll. */
type PollReply = "running" | "completed" | "failed";
type Target = "example.com" | "not a url";

interface Timer {
  id: number;
  at: number;
  run: () => void;
}

/** The virtual clock in milliseconds. */
let now = 0;
let timers: Timer[] = [];
/** "start" or "poll" when a request of that kind is in flight. */
let waitsFor: "start" | "poll" | null = null;
let answerRequest: ((response: ResponseLike) => void) | null = null;
/** The scan status in the latest answer of the server. */
let scanStatus: string | null = null;
/** The command that runs. */
let command: "scan" | "verify" | null = null;
let target: Target | null = null;
/** The exit code of the process. Null while the command runs. */
let exitCode: number | null = null;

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
/** The catalog entry of the checkpoint. The server gives it at once: it does not depend on the scan. */
const DEFINITION = {
  id: "ia.openapi",
  legacy_id: "4.5",
  name: "OpenAPI",
  verify: { command: null, expect: null, rescan: "isagentready verify ia.openapi {domain} --rescan" },
};

host.fetch = (url: string, init: { method?: string }): Promise<ResponseLike> =>
  url.includes("/api/v2/checkpoints/")
    ? Promise.resolve(respond(200, DEFINITION))
    : new Promise((resolve) => {
        waitsFor = init.method === "POST" ? "start" : "poll";
        answerRequest = resolve;
      });

/** `process.exit`: the first exit code ends the process. */
const exit = (code: number): void => {
  exitCode ??= code;
};

/** After the exit, the process gets no answer and no timer runs. */
const hasEnded = (): boolean => exitCode !== null;

/** `ownExitCode`, `handleError` and `printError` of src/index.ts, without the output. */
const ownExitCode = (err: unknown): number | null => {
  if (err instanceof ValidationError) return EXIT.VALIDATION;
  return err instanceof ScanFailedError ? EXIT.SCAN_FAILED : null;
};
const handleError = (err: unknown, code: number = EXIT.ERROR): void => {
  exit(ownExitCode(err) ?? code);
};

const scanCommand = async (url: string, options: { poll?: boolean; dryRun?: boolean }): Promise<void> => {
  try {
    const normalizedUrl = validateUrl(url);

    if (options.dryRun) return exit(EXIT.SUCCESS);

    const initial = await startScan(normalizedUrl);

    if (initial.status === "completed") return;

    if (options.poll === false) return;

    const domain = initial.domain ? printable(initial.domain) : url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

    await pollUntilComplete(domain, () => undefined, { firstWaitSeconds: initial.retry_after });
  } catch (err) {
    handleError(err);
  }
};

/** A completed scan under a methodology before 2027-01: its category has a weight, so no report request follows. */
const CATEGORIES = [
  {
    category: "agent_protocols",
    label: "Agent Protocols",
    score: 20,
    max_score: 20,
    weight: 30,
    checkpoints: [{ id: "4.5", checkpoint_id: "ia.openapi", name: "OpenAPI", status: "pass", score: 20, max_score: 20, details: null }],
  },
];

const scan = (status: string, retryAfter?: number): object => ({
  id: "scan-1",
  domain: "example.com",
  status,
  ...(retryAfter === undefined ? {} : { retry_after: retryAfter }),
  ...(status === "completed" ? { categories: CATEGORIES } : {}),
});

const answer = (response: ResponseLike): void => {
  const send = answerRequest;
  answerRequest = null;
  waitsFor = null;
  send?.(response);
};

/** A user runs `isagentready scan <url>`. The process exits with 0 when the action returns. */
export const runScan = (url: Target): void => {
  if (command !== null) return;
  command = "scan";
  target = url;
  scanCommand(url, {}).then(() => exit(EXIT.SUCCESS));
};

/** A user runs `isagentready verify ia.openapi example.com --rescan`. `printResult` in src/index.ts sets the exit code. */
export const runVerifyRescan = (): void => {
  if (command !== null) return;
  command = "verify";
  runVerify("ia.openapi", "example.com", { rescan: true }).then((result) =>
    exit(result.ok ? (result.exitCode ?? EXIT.SUCCESS) : result.error.exitCode)
  );
};

/** The server answers the scan start. */
export const answerStart = (kind: StartReply): void => {
  if (hasEnded() || waitsFor !== "start") return;
  if (kind === "rejected") return answer(respond(422, { message: "Invalid URL" }));
  scanStatus = kind === "cached" ? "completed" : "pending";
  answer(kind === "cached" ? respond(200, scan("completed")) : respond(202, scan("pending", 5)));
};

/** The server answers one request for the scan result. */
export const answerPoll = (kind: PollReply): void => {
  if (hasEnded() || waitsFor !== "poll") return;
  scanStatus = kind;
  answer(respond(200, scan(kind)));
};

/** Time passes until the next timer. With a request in flight, the request stalls for that time. */
export const tick = (): void => {
  if (hasEnded()) return;
  const next = timers.reduce<Timer | null>((first, timer) => (first === null || timer.at < first.at ? timer : first), null);
  if (next === null) return;
  timers = timers.filter((timer) => timer.id !== next.id);
  now = Math.max(now, next.at);
  next.run();
};

const endsWith = (name: "scan" | "verify", status: string): boolean => command === name && exitCode !== null && scanStatus === status;

/** README and CONTEXT.md, exit codes: "3 | Scan failed". */
export const failedScanExitsThree = (): boolean => !endsWith("scan", "failed") || exitCode === EXIT.SCAN_FAILED;

/** The same rule for `verify --rescan`. Without `--rescan`, `verify` gives exit code 3 for a failed scan. */
export const failedRescanExitsThree = (): boolean => !endsWith("verify", "failed") || exitCode === EXIT.SCAN_FAILED;

/** README and CONTEXT.md, exit codes: "0 | Success". */
export const completedScanExitsZero = (): boolean => exitCode === null || scanStatus !== "completed" || exitCode === EXIT.SUCCESS;

/** README and CONTEXT.md, exit codes: "2 | Validation error (invalid input)". */
export const invalidTargetExitsTwo = (): boolean => exitCode === null || target !== "not a url" || exitCode === EXIT.VALIDATION;

/** Exit code 0 means that the scan completed. */
export const successMeansCompleted = (): boolean => exitCode !== EXIT.SUCCESS || scanStatus === "completed";

/** @view */
export const view = (): object => ({
  now,
  timers: timers.map((timer) => ({ id: timer.id, at: timer.at })),
  waitsFor,
  scanStatus,
  command,
  target,
  exitCode,
});

export const reachesACachedScan = (): boolean => !(command === "scan" && exitCode === EXIT.SUCCESS && now === 0);
export const reachesAnInvalidTarget = (): boolean => !(command === "scan" && exitCode === EXIT.VALIDATION);
export const reachesAFailedScan = (): boolean => !(endsWith("scan", "failed") && now === 5000);
export const reachesACompletedRescan = (): boolean => !(endsWith("verify", "completed") && now === 5000);
export const reachesTheTimeout = (): boolean => !(endsWith("scan", "running") && exitCode === EXIT.ERROR);
