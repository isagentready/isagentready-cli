// Model of `verify <id> <domain>` and `results <domain> --failing` for a scan under methodology 2027-01.
// The code under test is src/checkpoints.ts with src/api.ts, not a copy.
// The model supplies the server: two scans of one site, and one checkpoint (OpenAPI) whose status and
// applicability can differ between the scans. Scan 2 can complete at any moment, also between two
// requests of a command. The server handles a request when `serve` runs.
import { respond } from "./host.js";
import type { ResponseLike } from "./host.js";
import { EXIT, runResultsFailing, runVerify } from "../src/checkpoints.js";

type Status = "pass" | "partial" | "fail" | "skip";
type Scan = 1 | 2;

/** If the checkpoint has points in the score. A checkpoint without points has `applicable: false` in each report. */
let hasPoints!: boolean;
let status1!: Status;
let status2!: Status;
/** If the report says that the checkpoint applies to the site. Only a checkpoint with points has this fact. */
let applies1!: boolean;
let applies2!: boolean;

/** The latest completed scan on the server. */
let latest: Scan = 1;
/** The path of the request that waits for the server. */
let request: string | null = null;
let answerRequest: ((response: ResponseLike) => void) | null = null;
/** The scan that the server gave for the scan request and for the report request of the command. */
let servedScan: Scan | null = null;
let servedReport: Scan | null = null;

let command: "none" | "verify" | "failing" = "none";
let done = false;
/** The answer of the command. `error` is null for an answer with data. */
let error: string | null = null;
let exitCode: number | null = null;
let shownStatus: string | null = null;
let shownId: string | null = null;
/** For `--failing`: if the answer lists the checkpoint. */
let listed: boolean | null = null;

const statusOf = (scan: Scan): Status => (scan === 1 ? status1 : status2);
const isFailStatus = (scan: Scan): boolean => statusOf(scan) === "fail" || statusOf(scan) === "partial";
/** src/api.ts, ReportCheckpoint.applicable: "False for a checkpoint that does not apply to the site, and for each `role` without points." */
const appliesToSite = (scan: Scan): boolean => !hasPoints || (scan === 1 ? applies1 : applies2);
/** README: "The exit code is 5 when the checkpoint applies to the site and its status is fail or partial." */
const mustFail = (scan: Scan): boolean => appliesToSite(scan) && isFailStatus(scan);

const scanBody = (scan: Scan, onlyFailing: boolean): object => ({
  id: `scan-${scan}`,
  domain: "example.com",
  status: "completed",
  methodology_version: "2027-01",
  completed_at: `day-${scan}`,
  overall_score: 50,
  letter_grade: "D",
  categories: [
    {
      category: "agent_protocols",
      label: "Agent Protocols",
      score: 0,
      max_score: 20,
      weight: 0,
      checkpoints:
        onlyFailing && !isFailStatus(scan)
          ? []
          : [{ id: "4.5", checkpoint_id: "ia.openapi", name: "OpenAPI", status: statusOf(scan), score: 0, max_score: 20, details: null, applicable: true }],
    },
  ],
  issues: isFailStatus(scan) ? [{ id: "4.5", name: "OpenAPI", status: statusOf(scan) }] : [],
});

const reportBody = (scan: Scan): object => {
  const entry = {
    checkpoint_id: "ia.openapi",
    legacy_ids: ["4.5"],
    name: "OpenAPI",
    role: hasPoints ? "headline" : "hygiene",
    status: statusOf(scan),
    score: null,
    max_score: null,
    applicable: hasPoints && appliesToSite(scan),
    details: null,
    recommendation: null,
    stage: "act",
    strength: "MAY",
  };
  return {
    schema_version: "4",
    contract_version: "4.0",
    id: `scan-${scan}`,
    domain: "example.com",
    status: "completed",
    methodology_version: "2027-01",
    outcome: { status: "scored", reason: null },
    overall_score: 50,
    letter_grade: "D",
    grade_bands: [],
    access_gate: { passed: true, checkpoint: null, blocker: null, remedy: null },
    categories: [
      {
        id: "agent_interfaces",
        label: "Agent interfaces",
        weight: 15,
        state: "scored",
        score: 0,
        max_score: 20,
        percentage: 0,
        grade: "F",
        unavailable_reason: null,
        checkpoints: hasPoints ? [entry] : [],
      },
    ],
    panels: [{ id: "hygiene", label: "Web security hygiene", adoption_percentage: null, checkpoints: hasPoints ? [] : [entry] }],
    issues: [],
  };
};

const DEFINITION = {
  id: "ia.openapi",
  legacy_id: "4.5",
  name: "OpenAPI",
  verify: {
    command: "curl -sf https://{domain}/openapi.json",
    expect: "exit code 0",
    rescan: "isagentready results {domain} --checkpoint ia.openapi",
  },
};

(globalThis as Record<string, unknown>).fetch = (url: string): Promise<ResponseLike> =>
  new Promise((resolve) => {
    request = url.replace("https://isagentready.com", "");
    answerRequest = resolve;
  });

const begin = (kind: "verify" | "failing"): boolean => {
  if (command !== "none") return false;
  command = kind;
  return true;
};

/** A user runs `isagentready verify <id> example.com`. */
export const verify = (id: "ia.openapi" | "4.5"): void => {
  if (!begin("verify")) return;
  runVerify(id, "example.com").then((result) => {
    done = true;
    error = result.ok ? null : result.error.message;
    exitCode = result.ok ? (result.exitCode ?? EXIT.SUCCESS) : result.error.exitCode;
    shownStatus = result.ok ? result.data.status : null;
    shownId = result.ok ? result.data.checkpoint_id : null;
  });
};

/** A user runs `isagentready results example.com --failing`. */
export const listFailing = (): void => {
  if (!begin("failing")) return;
  runResultsFailing("example.com").then((result) => {
    done = true;
    error = result.ok ? null : result.error.message;
    const checkpoints = result.ok ? (result.data.categories ?? []).flatMap((category) => category.checkpoints) : [];
    listed = result.ok ? checkpoints.length > 0 : null;
    shownId = checkpoints[0]?.checkpoint_id ?? null;
  });
};

/** The server handles the request that waits, with the scan that is the latest at this moment. */
export const serve = (): void => {
  if (request === null || answerRequest === null) return;
  const path = request;
  const answer = answerRequest;
  request = null;
  answerRequest = null;
  if (path.startsWith("/api/v1/scan/")) {
    servedScan = latest;
    answer(respond(200, scanBody(latest, path.includes("checkpoints=failing"))));
  } else if (path.endsWith("/report")) {
    servedReport = latest;
    answer(respond(200, reportBody(latest)));
  } else {
    answer(respond(200, DEFINITION));
  }
};

/** A new scan of the site completes. */
export const completeNewScan = (): void => {
  if (latest === 2) return;
  latest = 2;
};

/** A command gives data only when its scan and its report are of one scan. */
export const answersFromOneScan = (): boolean => !done || error !== null || servedScan === servedReport;

/** A command fails only when a new scan completed between its two requests. */
export const failsOnlyAfterNewScan = (): boolean => error === null || servedScan !== servedReport;

/** `verify` shows the status of the scan that the server gave. */
export const verifyShowsTheServedStatus = (): boolean =>
  command !== "verify" || !done || error !== null || servedScan === null || shownStatus === statusOf(servedScan);

/** README: exit code 5 when the checkpoint applies to the site and its status is fail or partial, else 0. */
export const verifyExitCodeFollowsTheReadme = (): boolean =>
  command !== "verify" || !done || error !== null || servedScan === null ||
  exitCode === (mustFail(servedScan) ? EXIT.CHECK_FAILED : EXIT.SUCCESS);

/** README: `--failing` gives "only fail and partial checkpoints that apply". */
export const failingListsWhatApplies = (): boolean =>
  command !== "failing" || !done || error !== null || servedScan === null || listed === mustFail(servedScan);

/** CONTEXT.md: "`--failing` and `--checkpoint` always give the stable id in `checkpoint_id`". */
export const showsTheStableId = (): boolean => shownId === null || shownId === "ia.openapi";

/** One choice of the initial values, so that each reach rule stops in few states. */
const failsAndThenPasses = (): boolean => hasPoints && status1 === "fail" && status2 === "pass" && applies1 && applies2;

export const reachesExitFive = (): boolean => !(failsAndThenPasses() && command === "verify" && latest === 1 && exitCode === EXIT.CHECK_FAILED);
export const reachesTwoScansInOneCommand = (): boolean => !(failsAndThenPasses() && command === "verify" && error !== null);
export const reachesAListedCheckpoint = (): boolean => !(failsAndThenPasses() && command === "failing" && latest === 1 && listed === true);
export const reachesAnEmptyList = (): boolean => !(failsAndThenPasses() && command === "failing" && listed === false);
