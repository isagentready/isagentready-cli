import type {
  Aggregate,
  ChangelogDocument,
  ChangelogEntry,
  Checkpoint,
  CheckpointDefinition,
  CheckpointList,
  Fix,
  MethodologyDocument,
  GradeBand,
  HeadlineCategory,
  RankingsResponse,
  ReportCheckpoint,
  ReportIssue,
  ScanReport,
  ScanResult,
  ScoringDocument,
  Verify,
} from "./api.js";
import { doesNotApply, fillPlaceholders, isFailing, legacyIdOf, stableIdOf } from "./checkpoints.js";
import type { VerifyReport } from "./checkpoints.js";

export const bold = (s: string): string => `\x1b[1m${s}\x1b[0m`;
export const dim = (s: string): string => `\x1b[2m${s}\x1b[0m`;
export const red = (s: string): string => `\x1b[31m${s}\x1b[0m`;
export const green = (s: string): string => `\x1b[32m${s}\x1b[0m`;
export const yellow = (s: string): string => `\x1b[33m${s}\x1b[0m`;
export const cyan = (s: string): string => `\x1b[36m${s}\x1b[0m`;
const white = (s: string): string => `\x1b[37m${s}\x1b[0m`;
const bgGreen = (s: string): string => `\x1b[42m\x1b[30m${s}\x1b[0m`;
const bgYellow = (s: string): string => `\x1b[43m\x1b[30m${s}\x1b[0m`;
const bgRed = (s: string): string => `\x1b[41m\x1b[37m${s}\x1b[0m`;

export const scoreColor = (score: number): ((s: string) => string) => {
  if (score >= 70) return green;
  if (score >= 40) return yellow;
  return red;
};

export const gradeBg = (grade: string): ((s: string) => string) => {
  if (grade === "A+" || grade === "A" || grade === "B") return bgGreen;
  if (grade === "C") return bgYellow;
  return bgRed;
};

export const statusIcon = (status: string): string => {
  switch (status) {
    case "pass":
      return green("✓");
    case "partial":
      return yellow("◐");
    case "fail":
      return red("✗");
    case "skip":
      return dim("○");
    default:
      return " ";
  }
};

const scoreBar = (score: number, max: number, width = 20): string => {
  const filled = max > 0 ? Math.round((score / max) * width) : 0;
  const empty = width - filled;
  const color = scoreColor(max > 0 ? Math.round((score / max) * 100) : 0);
  return color("█".repeat(filled)) + dim("░".repeat(empty));
};

const pad = (s: string, width: number): string => {
  const visible = s.replace(/\x1b\[[0-9;]*m/g, "");
  return s + " ".repeat(Math.max(0, width - visible.length));
};

export const truncate = (s: string, max: number): string =>
  s.length > max ? s.slice(0, max - 1) + "…" : s;

const TAG_SEPARATOR = " · ";
const MESSAGE_WIDTH = 100;

type TagSource = Pick<Checkpoint, "id" | "checkpoint_id" | "stable_id" | "legacy_id" | "stage" | "strength">;

/** Stable id, stage and strength, when the server sends them. */
const specTags = (cp: TagSource): string[] =>
  [stableIdOf(cp), cp.stage?.toUpperCase(), cp.strength].filter((tag): tag is string => Boolean(tag));

/** Like specTags, with the legacy id when there is no stable id. */
const idTags = (cp: TagSource): string =>
  (stableIdOf(cp) ? specTags(cp) : [cp.id, ...specTags(cp)]).join(TAG_SEPARATOR);

/** "94% of 4210 scanned sites fail this (benchmark 2026-q3)" */
export const failRate = (aggregate: Aggregate): string =>
  `${Math.round(aggregate.rates.fail * 100)}% of ${aggregate.denominator} scanned sites fail this (benchmark ${aggregate.benchmark_version})`;

const fixLines = (fix: Fix | undefined, verify: Verify | undefined, domain: string | null, indent: string): string[] => {
  const lines: string[] = [];
  if (fix) {
    lines.push(`${indent}${bold("Fix")} ${fix.summary}`);
    for (const step of [...fix.steps].sort((a, b) => a.order - b.order)) {
      lines.push(`${indent}  ${step.order}. ${step.action}`);
    }
  }
  if (verify?.command) {
    const command = domain ? fillPlaceholders(verify.command, domain) : verify.command;
    lines.push(`${indent}${bold("Verify")} ${cyan(command)}`);
  }
  return lines;
};

const headerLines = (scan: ScanResult): string[] => {
  const score = scan.overall_score;
  const grade = scan.letter_grade ?? "?";
  const display = typeof score === "number" ? `${scoreColor(score)(String(score))}/100` : dim("Score unavailable");
  const lines = ["", `  ${gradeBg(grade)(` ${grade} `)}  ${bold(scan.domain)}  ${display}`];
  if (scan.scan_duration_ms) {
    lines.push(dim(`  Scanned in ${(scan.scan_duration_ms / 1000).toFixed(1)}s`));
  }
  return lines;
};

const allCheckpoints = (scan: ScanResult): Checkpoint[] =>
  (scan.categories ?? []).flatMap((c) => c.checkpoints ?? []);

const verboseCheckpointLines = (cp: Checkpoint, domain: string): string[] => {
  const tags = specTags(cp).join(TAG_SEPARATOR);
  const lines = [
    `    ${statusIcon(cp.status)} ${dim(cp.id)} ${cp.name} ${dim(`${cp.score}/${cp.max_score}`)}${tags ? `  ${dim(tags)}` : ""}`,
  ];
  if (cp.details) {
    lines.push(`      ${dim(truncate(cp.details, 80))}`);
  }
  if (isFailing(cp)) lines.push(...fixLines(cp.fix, cp.verify, domain, "      "));
  return lines;
};

const percentLine = (percentage: number, label: string, weight: number): string =>
  `  ${scoreBar(percentage, 100, 15)} ${pad(scoreColor(percentage)(`${percentage}%`), 12)} ${white(label)} ${dim(`(${weight}% weight)`)}`;

/** Why a scan or a category has no score. The access reasons have their own text in the report. */
const UNAVAILABLE_REASONS: Record<string, string> = {
  checker_failed: "a check could not finish",
  contract_violation: "the scanner gave a result that is not valid",
  not_measured: "too few checks gave a result",
  no_applicable_evidence: "no check applies to this site",
};

const reasonText = (reason: string | null): string => {
  const text = reason === null ? undefined : UNAVAILABLE_REASONS[reason];
  return text === undefined ? "" : `: ${text}`;
};

const headlineLine = (category: HeadlineCategory): string => {
  if (category.state === "scored" && category.percentage !== null) {
    return percentLine(category.percentage, category.label, category.weight);
  }
  const state = category.state === "not_applicable" ? "not applicable" : `score unavailable${reasonText(category.unavailable_reason)}`;
  return `  ${white(category.label)} ${dim(state)}`;
};

const reportCheckpointLines = (cp: ReportCheckpoint, domain: string): string[] => {
  const measured = !doesNotApply(cp) && cp.status !== "not_measured";
  const points = cp.score === null || cp.max_score === null ? "" : ` ${dim(`${cp.score}/${cp.max_score}`)}`;
  const tags = [cp.checkpoint_id, cp.stage?.toUpperCase(), cp.strength].filter(Boolean).join(TAG_SEPARATOR);
  const lines = [`    ${statusIcon(measured ? cp.status : "skip")} ${cp.name}${points}  ${dim(tags)}`];
  if (cp.details) lines.push(`      ${dim(truncate(cp.details, 80))}`);
  if (measured && (cp.status === "fail" || cp.status === "partial")) {
    lines.push(...fixLines(cp.fix ?? undefined, cp.verify ?? undefined, domain, "      "));
  }
  return lines;
};

const MAX_RECOMMENDATIONS = 5;

const gainOf = (issue: ReportIssue): number => issue.score_impact?.exact_score_delta ?? 0;

const issueLines = (issue: ReportIssue): string[] => {
  const tags = [issue.checkpoint_id, issue.stage?.toUpperCase(), issue.strength].filter(Boolean).join(TAG_SEPARATOR);
  const delta = issue.score_impact?.score_delta ?? 0;
  const gain = delta > 0 ? `  ${green(`+${delta}`)}` : "";
  const lines = [`  ${statusIcon(issue.status)} ${issue.name}${gain}  ${dim(tags)}`];
  if (issue.recommendation) lines.push(`    ${dim(truncate(issue.recommendation, 80))}`);
  return lines;
};

const reportLines = (report: ScanReport, verbose: boolean): string[] => {
  const lines: string[] = [];
  const { blocker, remedy } = report.access_gate;
  if (blocker) {
    lines.push(`  ${red("✗")} ${blocker.message.text}`);
    if (remedy) lines.push(`    ${remedy.message.text}`);
    lines.push("");
  }
  // The blocker explains a site that is not measurable. A scan can also be incomplete behind a blocker.
  if (report.outcome.status === "incomplete" || (report.outcome.status !== "scored" && !blocker)) {
    lines.push(`  ${yellow("!")} This scan has no score${reasonText(report.outcome.reason)}.`);
    lines.push(`    ${dim(`Start a new scan: isagentready scan ${report.domain}`)}`);
    lines.push(`    ${dim("The server gives this result again until 1 hour after the scan.")}`, "");
  }
  const checkpointLines = (checkpoints: ReportCheckpoint[]): string[] =>
    verbose && checkpoints.length > 0
      ? [...checkpoints.flatMap((cp) => reportCheckpointLines(cp, report.domain)), ""]
      : [];
  if (verbose && report.access_gate.checkpoint) {
    lines.push(bold("  Access gate"), "", ...checkpointLines([report.access_gate.checkpoint]));
  }
  lines.push(bold("  Categories"), "");
  for (const category of report.categories) {
    lines.push(headlineLine(category), ...checkpointLines(category.checkpoints));
  }
  if (!verbose) {
    lines.push("");
    if (report.issues.length > 0) {
      const ranked = [...report.issues].sort((a, b) => gainOf(b) - gainOf(a));
      lines.push(bold(ranked.some((issue) => gainOf(issue) > 0) ? "  Top recommendations" : "  Findings"), "");
      lines.push(...ranked.slice(0, MAX_RECOMMENDATIONS).flatMap(issueLines), "");
    }
    return lines;
  }
  const panels = report.panels.filter((panel) => panel.checkpoints.length > 0);
  if (panels.length > 0) lines.push(bold("  Not in the score"), "");
  for (const panel of panels) lines.push(`  ${white(panel.label)}`, ...checkpointLines(panel.checkpoints));
  return lines;
};

const footerLines = (scan: ScanResult): string[] => [
  dim(`  Full report: https://isagentready.com/scan/${scan.domain}`),
  "",
];

/**
 * Text for `scan` and `results`. `report` holds the headline categories of a scan under
 * methodology 2027-01. The categories of the scan itself have no weight there.
 */
export const formatScanResult = (
  scan: ScanResult,
  verbose = false,
  report: ScanReport | null = null
): string => {
  const lines: string[] = headerLines(scan);

  lines.push("");

  if (report) return [...lines, ...reportLines(report, verbose), ...footerLines(scan)].join("\n");

  const weighted = (scan.categories ?? []).some((cat) => cat.weight > 0);
  if (scan.categories?.length && !weighted) {
    lines.push(dim("  The scored categories are not available now. Run the command again, or open the full report."), "");
  }

  if (scan.categories?.length && (weighted || verbose)) {
    lines.push(bold(weighted ? "  Categories" : "  Evidence"), "");

    for (const cat of scan.categories) {
      if (!weighted) {
        lines.push(`  ${white(cat.label)}`);
      } else if (typeof cat.score === "number") {
        const pct = cat.percentage ?? (cat.max_score > 0 ? Math.round((cat.score / cat.max_score) * 100) : 0);
        lines.push(percentLine(pct, cat.label, cat.weight));
      } else {
        lines.push(`  ${white(cat.label)} ${dim("score unavailable")}`);
      }

      if (verbose && cat.checkpoints?.length) {
        for (const cp of cat.checkpoints) {
          lines.push(...verboseCheckpointLines(cp, scan.domain));
        }
        lines.push("");
      }
    }

    if (!verbose) {
      lines.push("");
    }
  }

  if (!verbose && weighted) {
    const fails = allCheckpoints(scan)
      .map((cp) => ({ cp, advice: cp.recommendation ?? cp.fix?.summary ?? null }))
      .filter((item): item is { cp: Checkpoint; advice: string } => item.cp.status === "fail" && item.advice != null)
      .slice(0, 5);

    if (fails.length > 0) {
      lines.push(bold("  Top recommendations"));
      lines.push("");
      for (const { cp, advice } of fails) {
        lines.push(`  ${red("✗")} ${cp.name}  ${dim(idTags(cp))}`);
        lines.push(`    ${dim(truncate(advice, 80))}`);
      }
      lines.push("");
    }
  }

  lines.push(...footerLines(scan));

  return lines.join("\n");
};

const explainHint = (cp: TagSource): string => dim(`  Details: isagentready explain ${stableIdOf(cp) ?? cp.id}`);

/** The checkpoints that count in the score come first, then the bonus, then the information. */
const UNSCORED_ROLES = ["bonus", "informational"];

const roleRank = (cp: Checkpoint): number => UNSCORED_ROLES.indexOf(cp.score_role ?? "") + 1;

/** Text for `results <domain> --failing`. */
export const formatFailingResult = (scan: ScanResult, verbose = false): string => {
  const failing = [...allCheckpoints(scan).filter(isFailing)].sort((a, b) => roleRank(a) - roleRank(b));
  const lines = headerLines(scan);
  lines.push("");

  if (failing.length === 0) {
    lines.push(`  ${green("✓")} No failing checkpoints.`, "");
    return lines.join("\n");
  }

  lines.push(bold(`  ${failing.length} failing checkpoints`), "");
  for (const cp of failing) {
    const unscored = roleRank(cp) > 0 ? `${TAG_SEPARATOR}not in the score` : "";
    lines.push(`  ${statusIcon(cp.status)} ${cp.name}  ${dim(`${idTags(cp)}${unscored}`)}`);
    const message = cp.failure?.message ?? cp.details;
    if (message) lines.push(`    ${dim(truncate(message, MESSAGE_WIDTH))}`);
    if (verbose) lines.push(...fixLines(cp.fix, cp.verify, scan.domain, "    "));
  }
  lines.push("", dim("  Details: isagentready explain <id>"), "");
  return lines.join("\n");
};

/** Text for `results <domain> --checkpoint <id>`. */
export const formatCheckpointResult = (domain: string, cp: Checkpoint, verbose = false): string => {
  const icon = statusIcon(cp.applicable === false ? "skip" : cp.status);
  const lines = ["", `  ${icon} ${bold(cp.name)}`, `    ${dim(idTags(cp))}`];
  lines.push(
    cp.exposure_status === undefined
      ? `    ${cp.status}  ${cp.score}/${cp.max_score}${cp.applicable === false ? `  ${dim("not applicable")}` : ""}`
      : `    ${cp.exposure_status}  ${dim("training exposure, not scored")}`
  );

  const message = cp.failure?.message ?? cp.details;
  if (message) lines.push(`    ${truncate(message, MESSAGE_WIDTH)}`);
  if (cp.failure?.expected) lines.push(`    ${dim(`Expected: ${cp.failure.expected}`)}`);
  if (cp.profile_applicability?.length) lines.push(`    ${dim(`Profiles: ${cp.profile_applicability.join(", ")}`)}`);
  if (cp.aggregate) lines.push(`    ${dim(failRate(cp.aggregate))}`);
  if (verbose) lines.push(...fixLines(cp.fix, cp.verify, domain, "    "));

  lines.push("", explainHint(cp), "");
  return lines.join("\n");
};

/** A short note for each outcome that is not a plain pass or fail. Exit code 0 means nothing to fix. */
const OUTCOME_NOTES: Record<VerifyReport["outcome"], string | null> = {
  pass: null,
  fail: null,
  not_applicable: "This checkpoint does not apply to this site. Nothing to fix.",
  skipped: "The scan did not run this checkpoint. Nothing to fix now.",
  informational: "Training exposure check. It has no score. Nothing to fix.",
};

/** Text for `verify <id> <domain>`. The command is printed, never run. */
export const formatVerifyReport = (report: VerifyReport): string => {
  const lines = [
    "",
    `  ${statusIcon(report.outcome === "not_applicable" ? "skip" : report.status)} ${bold(report.name)}  ${dim(report.checkpoint_id)}`,
    `    ${report.exposure_status ?? report.status} on ${report.domain}`,
  ];
  const note = OUTCOME_NOTES[report.outcome];
  if (note) lines.push(`    ${dim(note)}`);
  const message = report.failure?.message ?? report.details;
  if (message) lines.push(`    ${truncate(message, MESSAGE_WIDTH)}`);
  lines.push("");

  if (report.verify.command) {
    lines.push("  Run this read-only check yourself. isagentready does not run it.");
    lines.push(`    ${cyan(report.verify.command)}`);
    if (report.verify.expect) lines.push(`    ${dim(`Expect: ${report.verify.expect}`)}`);
  } else if (report.verify_source === null) {
    lines.push("  The server sends no verify command for this checkpoint yet.");
  } else {
    lines.push("  No shell check exists for this checkpoint.");
  }
  lines.push(`  ${dim(`Rescan: ${report.verify.rescan}`)}`);

  const context = [
    report.completed_at ? `Scan from ${report.completed_at}` : null,
    report.methodology_version ? `methodology ${report.methodology_version}` : null,
  ].filter((part): part is string => part !== null);
  if (context.length > 0) lines.push(`  ${dim(context.join(TAG_SEPARATOR))}`);
  lines.push("");
  return lines.join("\n");
};

const ID_COLUMN = 34;
const LEGACY_COLUMN = 7;
const STAGE_COLUMN = 5;
const STRENGTH_COLUMN = 8;

/** Text for `checkpoints`. */
export const formatCheckpointList = (list: CheckpointList): string => {
  if (list.checkpoints.length === 0) return "\n  No checkpoints match the filters.\n";

  const lines = [
    "",
    `  ${dim(pad("ID", ID_COLUMN))} ${dim(pad("Legacy", LEGACY_COLUMN))} ${dim(pad("Stage", STAGE_COLUMN))} ${dim(pad("Strength", STRENGTH_COLUMN))} ${dim("Name")}`,
  ];
  for (const cp of list.checkpoints) {
    lines.push(
      `  ${pad(cp.id, ID_COLUMN)} ${dim(pad(legacyIdOf(cp) ?? "", LEGACY_COLUMN))} ${pad(cp.stage.toUpperCase(), STAGE_COLUMN)} ${pad(cp.strength ?? "-", STRENGTH_COLUMN)} ${cp.name}`
    );
  }

  const version = list.methodology_version ? `${TAG_SEPARATOR}methodology ${list.methodology_version}` : "";
  lines.push("", dim(`  ${list.checkpoints.length} checkpoints${version}`));
  lines.push(dim("  Details: isagentready explain <id>"), "");
  return lines.join("\n");
};

const section = (title: string, body: string[]): string[] => (body.length > 0 ? ["", bold(`  ${title}`), ...body] : []);

/** Text for `explain <id>`: the full detail of one checkpoint definition. */
export const formatCheckpointDefinition = (def: CheckpointDefinition): string => {
  const legacy = legacyIdOf(def);
  const lines = ["", `  ${bold(def.name)}`, `  ${dim(`${def.id}${legacy ? ` (legacy ${legacy})` : ""}`)}`];
  lines.push(
    `  ${[def.stage.toUpperCase(), def.strength ?? "informational", def.evidence_type, def.category].filter(Boolean).join(TAG_SEPARATOR)}`
  );

  const practices = def.ar_practice_ids?.length ? `${def.ar_practice_ids.join(", ")} (${def.ar_mapping})` : "none";
  lines.push(`  AR practices: ${practices}`);
  if (def.aggregate) lines.push(`  ${failRate(def.aggregate)}`);
  if (def.lifecycle?.retired) {
    const replaced = def.lifecycle.replaced_by ? ` Replaced by ${def.lifecycle.replaced_by}.` : "";
    lines.push(`  ${yellow(`Retired ${def.lifecycle.retired}.${replaced}`)}`);
  }

  lines.push(...section("Why", def.why ? [`    ${def.why}`] : []));

  const fix: string[] = [];
  if (def.fix) {
    fix.push(`    ${def.fix.summary}`);
    for (const step of [...def.fix.steps].sort((a, b) => a.order - b.order)) {
      fix.push(`    ${step.order}. ${step.action}`);
      if (step.code_example) fix.push(...step.code_example.split("\n").map((line) => `       ${dim(line)}`));
    }
    if (def.fix.skill) fix.push(dim(`    Skill: ${def.fix.skill.name}#${def.fix.skill.anchor}`));
  }
  lines.push(...section("Fix", fix));

  const verify: string[] = [];
  if (def.verify) {
    verify.push(def.verify.command ? `    ${cyan(def.verify.command)}` : "    No shell check exists for this checkpoint.");
    if (def.verify.expect) verify.push(dim(`    Expect: ${def.verify.expect}`));
    verify.push(dim(`    Rescan: ${def.verify.rescan}`));
  }
  lines.push(...section("Verify (read-only, replace {domain})", verify));

  lines.push(...section("References", (def.references ?? []).map((ref) => `    ${ref.title}  ${dim(ref.url)}`)));
  lines.push("", dim(`  Details: ${def.detail_url}`), "");
  return lines.join("\n");
};

const changelogLines = (entry: ChangelogEntry): string[] => {
  const lines = [`  ${bold(entry.version)}  ${entry.summary}`];
  const groups: Array<[string, string[]]> = [
    ["Introduced", entry.introduced],
    ["Revised", entry.revised],
    ["Retired", entry.retired],
  ];
  for (const [label, ids] of groups) {
    if (ids?.length) lines.push(dim(`    ${label}: ${ids.join(", ")}`));
  }
  return lines;
};

/** Text for `methodology`: the short view, with hints to the deeper commands. */
export const formatMethodology = (doc: MethodologyDocument): string => {
  const lines = ["", bold(`  Methodology ${doc.version}`)];
  if (doc.spec_alignment) {
    lines.push(dim(`  Aligned with agentready.org spec ${doc.spec_alignment.agentready_spec}`));
  }
  lines.push(...section("Stages", (doc.stages ?? []).map((stage) => `    ${pad(stage.name, 6)} ${dim(stage.summary)}`)));

  const latest = doc.changelog?.[0];
  if (latest) lines.push("", bold("  Latest change"), `    ${latest.version}  ${latest.summary}`);

  lines.push(
    "",
    dim("  Changelog:   isagentready methodology --changelog"),
    dim("  Scoring:     isagentready methodology --scoring"),
    dim("  Checkpoints: isagentready checkpoints"),
    ""
  );
  return lines.join("\n");
};

/** Text for `methodology --changelog`. */
export const formatChangelog = (doc: ChangelogDocument): string =>
  ["", bold("  Methodology changelog"), "", ...doc.changelog.flatMap(changelogLines), ""].join("\n");

const CATEGORY_LABELS: Record<string, string> = {
  access_discovery: "Access and discovery",
  readable_content: "Readable content",
  interaction: "Interaction",
  agent_interfaces: "Agent interfaces",
  discovery: "AI Content Discovery",
  structured_data: "AI Search Signals",
  semantics: "Content & Semantics",
  agent_protocols: "Agent Protocols",
  security: "Security & Trust",
};

const MAX_SCORE = 100;

/** "B   75-89": a band ends one point below the next higher band. */
const bandLines = (bands: GradeBand[]): string[] => {
  const sorted = [...bands].sort((a, b) => b.min_score - a.min_score);
  return sorted.map((band, index) => {
    const above = sorted[index - 1];
    return `    ${pad(band.grade, 3)} ${band.min_score}-${above ? above.min_score - 1 : MAX_SCORE}`;
  });
};

/** Text for `methodology --scoring`. */
export const formatScoring = (doc: ScoringDocument): string => {
  const lines = ["", bold(`  Scoring ${doc.version}`)];
  lines.push(
    ...section(
      "Category weights",
      Object.entries(doc.category_weights ?? {}).map(
        ([category, weight]) => `    ${pad(CATEGORY_LABELS[category] ?? category, 24)} ${Math.round(weight * 100)}%`
      )
    )
  );
  lines.push(...section("Grades", bandLines(doc.grade_bands ?? [])));
  lines.push("");
  return lines.join("\n");
};

export const formatRankings = (data: RankingsResponse): string => {
  const lines: string[] = [];

  lines.push("");
  lines.push(bold(`  AI Agent Readiness Rankings`));
  lines.push(dim(`  ${data.total} websites ranked  |  Page ${data.page}/${data.total_pages}`));
  lines.push("");

  lines.push(
    `  ${dim(pad("#", 5))} ${pad(dim("Grade"), 12)} ${pad(dim("Score"), 10)} ${dim("Domain")}`
  );
  lines.push(dim("  " + "─".repeat(60)));

  const startRank = (data.page - 1) * data.per_page;

  for (let i = 0; i < data.entries.length; i++) {
    const scan = data.entries[i]!;
    const rank = startRank + i + 1;
    const grade = scan.letter_grade ?? "?";
    const score = scan.overall_score;
    const display = typeof score === "number" ? scoreColor(score)(String(score) + "/100") : dim("unavailable");

    lines.push(
      `  ${pad(dim(String(rank)), 5)} ${pad(gradeBg(grade)(` ${grade} `), 12)} ${pad(display, 10)} ${white(scan.domain)}`
    );
  }

  lines.push("");

  if (data.page < data.total_pages) {
    lines.push(dim(`  Next page: isagentready rankings --page ${data.page + 1}`));
    lines.push("");
  }

  return lines.join("\n");
};

export const spinner = (): { update: (msg: string) => void; stop: (msg?: string) => void } => {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  let interval: ReturnType<typeof setInterval>;

  const update = (msg: string): void => {
    clearInterval(interval);
    interval = setInterval(() => {
      process.stderr.write(`\r  ${cyan(frames[i++ % frames.length]!)} ${msg}`);
    }, 80);
  };

  const stop = (msg?: string): void => {
    clearInterval(interval);
    process.stderr.write("\r" + " ".repeat(60) + "\r");
    if (msg) process.stderr.write(`  ${green("✓")} ${msg}\n`);
  };

  return { update, stop };
};
