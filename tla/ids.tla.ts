// Model of the checkpoint ids in `verify`, `results --checkpoint`, `results --failing` and `explain`.
// The code under test is src/checkpoints.ts with src/api.ts, not a copy.
// The model supplies the server: a scan in each form that src/api.ts describes, and the catalog of 2027-01.
import { respond } from "./host.js";
import type { ResponseLike } from "./host.js";
import { EXIT, legacyIdOf, runExplain, runResultsCheckpoint, runResultsFailing, runVerify } from "../src/checkpoints.js";

/** How the server gives the ids of a scan checkpoint. */
type Server =
  | "latest" // methodology 2027-01, with report 4.0
  | "current" // an earlier methodology, with the contract fields
  | "earlierName" // an earlier methodology, with `stable_id` in place of `checkpoint_id`
  | "older"; // an earlier methodology, with only the legacy id in `id`

type Id = "ia.openapi" | "4.5" | "ia.semantic-structure" | "ia.landmarks-aria" | "3.4" | "ia.unknown";

let server!: Server;
/** The id that the user gave. Null before the first command. */
let given: Id | null = null;
let command: "none" | "verify" | "checkpoint" | "failing" | "explain" = "none";
let exitCode: number | null = null;
/** The name of the checkpoint in the answer. */
let name: string | null = null;
/** The `checkpoint_id` of each checkpoint in the answer. */
let checkpointIds: (string | null)[] = [];
/** The legacy id that the answer shows. */
let legacyId: string | null = null;

const FAILED = { status: "fail", score: 0, max_score: 20, details: "None." };

const idsOf = (stable: string, legacy: string): object => {
  if (server === "older") return { id: legacy };
  if (server === "earlierName") return { id: legacy, stable_id: stable };
  return { id: legacy, checkpoint_id: stable, legacy_id: legacy };
};

const scanBody = (): object => ({
  id: "scan-1",
  domain: "example.com",
  status: "completed",
  methodology_version: server === "latest" ? "2027-01" : "2026-09-02",
  categories: [
    {
      category: "all",
      label: "All",
      score: 0,
      max_score: 40,
      weight: server === "latest" ? 0 : 30,
      checkpoints: [
        { ...idsOf("ia.openapi", "4.5"), name: "OpenAPI", ...FAILED },
        server === "latest"
          ? { id: "ia.semantic-structure", checkpoint_id: null, legacy_id: null, name: "Semantic structure", ...FAILED }
          : { ...idsOf("ia.landmarks-aria", "3.4"), name: "Landmarks", ...FAILED },
      ],
    },
  ],
});

const entry = (id: string, legacyIds: string[], label: string): object => ({
  checkpoint_id: id,
  legacy_ids: legacyIds,
  name: label,
  role: "headline",
  status: "fail",
  score: 0,
  max_score: 20,
  applicable: true,
  details: null,
  recommendation: null,
  stage: "read",
  strength: "SHOULD",
});

const REPORT = {
  id: "scan-1",
  domain: "example.com",
  outcome: { status: "scored", reason: null },
  access_gate: { passed: true, checkpoint: null, blocker: null, remedy: null },
  categories: [
    {
      id: "all",
      label: "All",
      weight: 100,
      state: "scored",
      percentage: 0,
      unavailable_reason: null,
      checkpoints: [entry("ia.openapi", ["4.5"], "OpenAPI"), entry("ia.semantic-structure", [], "Semantic structure")],
    },
  ],
  panels: [],
  issues: [],
};

const definition = (id: string, legacy: string, label: string, retired: string | null, replacedBy: string | null): object => ({
  id,
  legacy_id: legacy,
  name: label,
  stage: "read",
  strength: "SHOULD",
  verify: { command: null, expect: null, rescan: `isagentready verify ${id} {domain} --rescan` },
  lifecycle: { introduced: "2026-08-24", revised: [], retired, replaced_by: replacedBy },
});

/** The catalog. As on the public API, `legacy_id` of a checkpoint that started in 2027-01 holds the stable id. */
const CATALOG: Record<string, object> = {
  "ia.openapi": definition("ia.openapi", "4.5", "OpenAPI", null, null),
  "4.5": definition("ia.openapi", "4.5", "OpenAPI", null, null),
  "ia.semantic-structure": definition("ia.semantic-structure", "ia.semantic-structure", "Semantic structure", null, null),
  "ia.landmarks-aria": definition("ia.landmarks-aria", "3.4", "Landmarks", "2027-01", "ia.semantic-structure"),
  "3.4": definition("ia.landmarks-aria", "3.4", "Landmarks", "2027-01", "ia.semantic-structure"),
};

(globalThis as Record<string, unknown>).fetch = async (url: string): Promise<ResponseLike> => {
  if (url.includes("/api/v1/scan/")) return respond(200, scanBody());
  if (url.endsWith("/report")) return server === "latest" ? respond(200, REPORT) : respond(409, { detail: "No report" });
  const found = CATALOG[url.slice(url.lastIndexOf("/") + 1)];
  return found ? respond(200, found) : respond(404, { detail: "Unknown checkpoint" });
};

/** Starts the one command of a behavior. The commands do not depend on each other. */
const begin = (kind: "verify" | "checkpoint" | "failing" | "explain", id: Id | null): boolean => {
  if (command !== "none") return false;
  command = kind;
  given = id;
  return true;
};

/** A user runs `isagentready verify <id> example.com`. */
export const verify = async (id: Id): Promise<void> => {
  if (!begin("verify", id)) return;
  const result = await runVerify(id, "example.com");
  exitCode = result.ok ? (result.exitCode ?? EXIT.SUCCESS) : result.error.exitCode;
  if (!result.ok) return;
  name = result.data.name;
  checkpointIds = [result.data.checkpoint_id];
  legacyId = result.data.legacy_id;
};

/** A user runs `isagentready results example.com --checkpoint <id>`. */
export const showCheckpoint = async (id: Id): Promise<void> => {
  if (!begin("checkpoint", id)) return;
  const result = await runResultsCheckpoint("example.com", id);
  exitCode = result.ok ? EXIT.SUCCESS : result.error.exitCode;
  if (!result.ok) return;
  name = result.data.checkpoint.name;
  checkpointIds = [result.data.checkpoint.checkpoint_id ?? null];
};

/** A user runs `isagentready results example.com --failing`. */
export const listFailing = async (): Promise<void> => {
  if (!begin("failing", null)) return;
  const result = await runResultsFailing("example.com");
  exitCode = result.ok ? EXIT.SUCCESS : result.error.exitCode;
  if (result.ok) checkpointIds = (result.data.categories ?? []).flatMap((category) => category.checkpoints).map((cp) => cp.checkpoint_id ?? null);
};

/** A user runs `isagentready explain <id>`. The text output shows `legacyIdOf` after the id. */
export const explain = async (id: Id): Promise<void> => {
  if (!begin("explain", id)) return;
  const result = await runExplain(id);
  exitCode = result.ok ? EXIT.SUCCESS : result.error.exitCode;
  if (!result.ok) return;
  name = result.data.name;
  legacyId = legacyIdOf(result.data);
};

/** The checkpoint that each id must give in a scan. */
const EXPECTED: Record<Id, { latest: string | null; earlier: string | null }> = {
  "ia.openapi": { latest: "OpenAPI", earlier: "OpenAPI" },
  "4.5": { latest: "OpenAPI", earlier: "OpenAPI" },
  "ia.semantic-structure": { latest: "Semantic structure", earlier: null },
  "ia.landmarks-aria": { latest: "Semantic structure", earlier: "Landmarks" },
  "3.4": { latest: "Semantic structure", earlier: "Landmarks" },
  "ia.unknown": { latest: null, earlier: null },
};

/**
 * CONTEXT.md: "All commands accept both" ids, and "When a methodology replaced a checkpoint, `verify` and
 * `results --checkpoint` return the checkpoint that replaced it."
 */
export const findsTheCheckpointOfTheId = (): boolean =>
  given === null || exitCode === null || (command !== "verify" && command !== "checkpoint") ||
  name === EXPECTED[given][server === "latest" ? "latest" : "earlier"];

/** README and CONTEXT.md, exit codes: "4 | Not found". */
export const exitsFourWhenNothingIsFound = (): boolean => exitCode === null || command === "failing" || (name === null) === (exitCode === EXIT.NOT_FOUND);

/** If the server gives a scan in a format from before `checkpoint_id`. */
const isOldFormat = (): boolean => server === "older" || server === "earlierName";
const hasStableIds = (): boolean => checkpointIds.every((id) => id !== null && id.startsWith("ia."));

/** CONTEXT.md: "`--failing` and `--checkpoint` always give the stable id in `checkpoint_id`". */
export const givesTheStableId = (): boolean => isOldFormat() || hasStableIds();

/** CONTEXT.md: "A checkpoint that started in methodology `2027-01` has no legacy id". A stable id is not a legacy id. */
export const legacyIdIsNotAStableId = (): boolean => legacyId === null || !legacyId.startsWith("ia.");

/** A scan without `checkpoint_id` gives `checkpoint_id: null`, also when `stable_id` has the id. No live scan of this kind was tested. */
export const knownOldFormatHasNoStableId = (): boolean => !isOldFormat() || hasStableIds();

export const reachesAReplacedCheckpoint = (): boolean => !(given === "3.4" && server === "latest" && name === "Semantic structure");
