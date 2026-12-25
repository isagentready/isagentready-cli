// Model of the text output of `results <domain>`, `checkpoints` and `explain <id>`.
// The code under test is src/format.ts, with the client calls of src/api.ts and src/checkpoints.ts.
// The model supplies the answers of the server. The client accepts each of them: src/api.ts checks only
// the envelope of a scan result (isScanResult), and it does not check a catalog answer.
import { respond } from "./host.js";
import type { ResponseLike } from "./host.js";
import { getScanResults } from "../src/api.js";
import { headlineReport, runCheckpoints, runExplain } from "../src/checkpoints.js";
import { formatCheckpointDefinition, formatCheckpointList, formatScanResult } from "../src/format.js";
import { printableData } from "../src/output.js";

/** The score of the one category of a scan under a methodology before 2027-01. */
type CategoryScore = "half" | "full" | "noScore" | "aboveMax" | "percentAbove100";
/** The `stage` of a catalog entry. Scan results of methodology 2027-01 have `stage: null` for `ia.semantic-structure`. */
type CatalogStage = "read" | "noStage";

const CATEGORY_SCORES: Record<CategoryScore, { score: number | null; max_score: number; percentage?: number }> = {
  half: { score: 10, max_score: 20 },
  full: { score: 20, max_score: 20, percentage: 100 },
  noScore: { score: null, max_score: 20 },
  aboveMax: { score: 25, max_score: 20 },
  percentAbove100: { score: 20, max_score: 20, percentage: 120 },
};

let command: "none" | "results" | "checkpoints" | "explain" = "none";
let categoryScore: CategoryScore | null = null;
let catalogStage: CatalogStage | null = null;
/** If the client accepted the answer of the server. */
let accepted: boolean | null = null;
/** The error that stops the text output. Null when the command prints its text. */
let crash: string | null = null;

const scanBody = (kind: CategoryScore): object => ({
  id: "scan-1",
  domain: "example.com",
  status: "completed",
  overall_score: 50,
  letter_grade: "D",
  categories: [{ category: "discovery", label: "Discovery", weight: 30, checkpoints: [], ...CATEGORY_SCORES[kind] }],
});

const definitionBody = (stage: CatalogStage): object => ({
  id: "ia.semantic-structure",
  legacy_id: null,
  ar_practice_ids: [],
  ar_mapping: "none",
  name: "Semantic structure",
  category: "content",
  stage: stage === "noStage" ? null : stage,
  strength: "SHOULD",
  evidence_type: "recommendation",
  methodology_version: "2027-01",
  detail_url: "https://isagentready.com/checkpoints/ia.semantic-structure",
});

(globalThis as Record<string, unknown>).fetch = async (url: string): Promise<ResponseLike> => {
  if (url.includes("/api/v2/checkpoints/")) return respond(200, definitionBody(catalogStage ?? "read"));
  if (url.includes("/api/v2/checkpoints")) return respond(200, { checkpoints: [definitionBody(catalogStage ?? "read")] });
  return respond(200, scanBody(categoryScore ?? "half"));
};

/** Starts the one command of a behavior. The commands do not depend on each other. */
const begin = (name: "results" | "checkpoints" | "explain"): boolean => {
  if (command !== "none") return false;
  command = name;
  return true;
};

const crashOf = (print: () => string): string | null => {
  try {
    print();
    return null;
  } catch (err) {
    return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }
};

/** A user runs `isagentready results example.com --output text`. The steps are those of `outputResult` in src/index.ts. */
export const showResults = async (score: CategoryScore, verbose: boolean): Promise<void> => {
  if (!begin("results")) return;
  categoryScore = score;
  const result = await getScanResults("example.com");
  accepted = true;
  const report = printableData(await headlineReport(result));
  crash = crashOf(() => formatScanResult(printableData(result), verbose, report));
};

/** A user runs `isagentready checkpoints --output text`. */
export const showCheckpoints = async (stage: CatalogStage): Promise<void> => {
  if (!begin("checkpoints")) return;
  catalogStage = stage;
  const result = await runCheckpoints({});
  accepted = result.ok;
  if (result.ok) crash = crashOf(() => formatCheckpointList(printableData(result.data)));
};

/** A user runs `isagentready explain ia.semantic-structure --output text`. */
export const showExplain = async (stage: CatalogStage): Promise<void> => {
  if (!begin("explain")) return;
  catalogStage = stage;
  const result = await runExplain("ia.semantic-structure");
  accepted = result.ok;
  if (result.ok) crash = crashOf(() => formatCheckpointDefinition(printableData(result.data)));
};

/** If the answer has a value that the public API does not send: a score above its maximum, or a catalog entry without a stage. */
const isOutsideTheContract = (): boolean => categoryScore === "aboveMax" || categoryScore === "percentAbove100" || catalogStage === "noStage";

/** The text output of an answer that the client accepted does not stop with an engine error. */
export const textOutputDoesNotCrash = (): boolean => accepted !== true || crash === null || isOutsideTheContract();

/** The client accepts these answers, but the text output stops with an engine error. */
export const knownCrashOutsideTheContract = (): boolean => accepted !== true || crash === null || !isOutsideTheContract();

export const reachesTextOfResults = (): boolean => !(command === "results" && accepted === true && crash === null);
export const reachesTextOfCheckpoints = (): boolean => !(command === "checkpoints" && accepted === true && crash === null);
export const reachesTextOfExplain = (): boolean => !(command === "explain" && accepted === true && crash === null);
