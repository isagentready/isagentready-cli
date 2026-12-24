import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { ScanResult } from "./api.js";
import {
  EXIT,
  stableIdOf,
  legacyIdOf,
  filterFailing,
  findCheckpoint,
  fillPlaceholders,
  headlineReport,
  runCheckpoints,
  runExplain,
  runMethodology,
  runResultsCheckpoint,
  runResultsFailing,
  runVerify,
} from "./checkpoints.js";
import definition from "./fixtures/checkpoint-definition.json" with { type: "json" };
import checkpointList from "./fixtures/checkpoints-list.json" with { type: "json" };
import methodology from "./fixtures/methodology.json" with { type: "json" };
import changelog from "./fixtures/changelog.json" with { type: "json" };
import scoring from "./fixtures/scoring.json" with { type: "json" };
import scanContract from "./fixtures/scan-contract.json" with { type: "json" };
import report2027 from "./fixtures/report-2027-01.json" with { type: "json" };
import retired from "./fixtures/checkpoint-retired.json" with { type: "json" };
import scan2026 from "./fixtures/scan-2026-08-24.json" with { type: "json" };
import scan2027 from "./fixtures/scan-2027-01.json" with { type: "json" };
import scanLegacy from "./fixtures/scan-legacy.json" with { type: "json" };

const childProcess = vi.hoisted(() => ({
  spawn: vi.fn(),
  spawnSync: vi.fn(),
  exec: vi.fn(),
  execSync: vi.fn(),
  execFile: vi.fn(),
  execFileSync: vi.fn(),
  fork: vi.fn(),
}));
vi.mock("node:child_process", () => childProcess);
vi.mock("child_process", () => childProcess);

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const jsonResponse = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const contractScan = scanContract as unknown as ScanResult;
const legacyScan = scanLegacy as unknown as ScanResult;
const requestedUrls = (): string[] => mockFetch.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  mockFetch.mockReset();
  for (const fn of Object.values(childProcess)) fn.mockReset();
});

describe("checkpoint ids", () => {
  it("reads the stable id and the legacy id from a contract result", () => {
    const cp = findCheckpoint(contractScan, "4.3")!;
    expect(stableIdOf(cp)).toBe("ia.a2a-agent-card");
    expect(legacyIdOf(cp)).toBe("4.3");
  });

  it("reads the ids from a definition", () => {
    expect(stableIdOf(definition as never)).toBe("ia.a2a-agent-card");
    expect(legacyIdOf(definition as never)).toBe("4.3");
  });

  it("has no legacy id when the catalog repeats the stable id in legacy_id", () => {
    const started2027 = { ...definition, id: "ia.semantic-structure", legacy_id: "ia.semantic-structure" };
    expect(stableIdOf(started2027)).toBe("ia.semantic-structure");
    expect(legacyIdOf(started2027)).toBeNull();
  });

  it("has no stable id in a legacy result", () => {
    const cp = findCheckpoint(legacyScan, "4.3")!;
    expect(stableIdOf(cp)).toBeNull();
    expect(legacyIdOf(cp)).toBe("4.3");
  });
});

describe("findCheckpoint", () => {
  it("finds a checkpoint by stable id", () => {
    expect(findCheckpoint(contractScan, "ia.a2a-agent-card")?.name).toBe("A2A Agent Card");
  });

  it("finds a checkpoint by legacy id in a legacy payload", () => {
    expect(findCheckpoint(legacyScan, "1.3")?.name).toBe("llms.txt");
  });

  it("returns null for an unknown id", () => {
    expect(findCheckpoint(contractScan, "ia.nope")).toBeNull();
  });

  it("finds a training exposure check and keeps its server status", () => {
    expect(findCheckpoint(legacyScan, "te.3")).toEqual({
      id: "te.3",
      name: "TDMRep declaration",
      status: "skip",
      score: 0,
      max_score: 0,
      details: "No TDMRep file found at /.well-known/tdmrep.json.",
      exposure_status: "not_found",
    });
  });

  it("finds a training exposure check by the stable id that the server sends", () => {
    const scan: ScanResult = {
      ...legacyScan,
      training_exposure: { checks: [{ id: "te.4", stable_id: "ia.ai-txt", name: "ai.txt policy", status: "found" }] },
    };
    expect(findCheckpoint(scan, "ia.ai-txt")).toMatchObject({ stable_id: "ia.ai-txt", exposure_status: "found" });
  });
});

describe("filterFailing", () => {
  it("keeps only fail and partial checkpoints and drops empty categories", () => {
    const filtered = filterFailing(legacyScan);
    const ids = filtered.categories!.flatMap((c) => c.checkpoints.map((cp) => cp.id));
    expect(ids).toEqual(["1.3", "4.3"]);
    expect(filtered.domain).toBe("example.com");
  });

  it("leaves out a fail checkpoint that does not apply to the site", () => {
    const ids = filterFailing(legacyScan).categories!.flatMap((c) => c.checkpoints.map((cp) => cp.id));
    expect(ids).not.toContain("5.12");
  });

  it("does not change the input", () => {
    filterFailing(contractScan);
    expect(contractScan.categories![1]!.checkpoints).toHaveLength(2);
  });
});

describe("fillPlaceholders", () => {
  it("fills the domain and origin placeholders", () => {
    expect(fillPlaceholders("curl {origin}/x && echo {domain}", "example.com")).toBe(
      "curl https://example.com/x && echo example.com"
    );
  });

  it("accepts a host with a port", () => {
    expect(fillPlaceholders("curl {origin}/x {domain}", "localhost:4000")).toBe(
      "curl https://localhost:4000/x localhost:4000"
    );
  });

  it.each([
    ["https://example.com", "curl https://example.com/x example.com"],
    ["http://localhost:4000", "curl http://localhost:4000/x localhost:4000"],
  ])("accepts the origin %j", (value, expected) => {
    expect(fillPlaceholders("curl {origin}/x {domain}", value)).toBe(expected);
  });

  it.each([
    "example.com; rm -rf ~",
    "example.com && curl evil.test",
    "$(id).example.com",
    "`id`.example.com",
    "example.com|sh",
    "example.com x",
    "'example.com'",
    "example.com\nid",
    "-oProxyCommand=id",
    "https://example.com/path",
    "https://example.com;id",
    "ftp://example.com",
    "example.com:80a",
    "",
  ])("keeps the placeholders for the unsafe value %j", (value) => {
    const template = "curl -sf {origin}/x | grep {domain}";
    expect(fillPlaceholders(template, value)).toBe(template);
  });
});

describe("runCheckpoints", () => {
  it("returns the server list", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(checkpointList));

    const result = await runCheckpoints({ stage: "Act" });

    expect(result).toEqual({ ok: true, data: checkpointList });
    expect(requestedUrls()[0]).toContain("/api/v2/checkpoints?stage=act");
  });

  it("sends the methodology version filter", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(checkpointList));

    await runCheckpoints({ version: "2026-09-02" });

    expect(requestedUrls()[0]).toContain("/api/v2/checkpoints?version=2026-09-02");
  });

  it("rejects an invalid version filter without a request", async () => {
    const result = await runCheckpoints({ version: "latest" });

    expect(result).toMatchObject({ ok: false, error: { exitCode: EXIT.VALIDATION } });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("rejects an invalid filter without a request", async () => {
    const result = await runCheckpoints({ strength: "COULD" });

    expect(result).toMatchObject({ ok: false, error: { exitCode: EXIT.VALIDATION } });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("reports a clear error when the catalog endpoint is missing", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404));

    const result = await runCheckpoints({});

    expect(result).toEqual({
      ok: false,
      error: { exitCode: EXIT.NOT_FOUND, message: "The checkpoint catalog is not available on this server yet." },
    });
  });
});

describe("runExplain", () => {
  it("returns the definition", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(definition));

    const result = await runExplain("4.3");

    expect(result).toEqual({ ok: true, data: definition });
  });

  it("exits with not found for an unknown id", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ detail: "Unknown checkpoint" }, 404))
      .mockResolvedValueOnce(jsonResponse(checkpointList));

    const result = await runExplain("ia.nope");

    expect(result).toEqual({
      ok: false,
      error: {
        exitCode: EXIT.NOT_FOUND,
        message: "Unknown checkpoint id: ia.nope. Run isagentready checkpoints for the list.",
      },
    });
  });

  it("says when the server has no checkpoint catalog", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ error: "not_found" }, 404));

    const result = await runExplain("ia.robots-txt");

    expect(result).toEqual({
      ok: false,
      error: { exitCode: EXIT.NOT_FOUND, message: "The checkpoint catalog is not available on this server yet." },
    });
  });

  it("exits with a validation error for a malformed id", async () => {
    const result = await runExplain("../etc");

    expect(result).toMatchObject({ ok: false, error: { exitCode: EXIT.VALIDATION } });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("runMethodology", () => {
  it("returns the current methodology", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(methodology));

    const result = await runMethodology({});

    expect(result).toEqual({ ok: true, data: { kind: "methodology", document: methodology } });
  });

  it("returns the changelog", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(changelog));

    const result = await runMethodology({ changelog: true });

    expect(result).toEqual({ ok: true, data: { kind: "changelog", document: changelog } });
  });

  it.each([
    [{ changelog: true, version: "2026-09-02" }, "Use --changelog without --version. The changelog covers all versions."],
    [{ changelog: true, scoring: true }, "Use --changelog or --scoring, not both."],
  ])("rejects the option mix %j without a request", async (options, message) => {
    const result = await runMethodology(options);

    expect(result).toEqual({ ok: false, error: { exitCode: EXIT.VALIDATION, message } });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("returns the scoring document of a version", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scoring));

    const result = await runMethodology({ version: "2026-11-02", scoring: true });

    expect(result).toEqual({ ok: true, data: { kind: "scoring", document: scoring } });
    expect(requestedUrls()[0]).toContain("/api/v2/methodology/2026-11-02/scoring");
  });

  it("asks the server for the current version before it gets the scoring document", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(methodology)).mockResolvedValueOnce(jsonResponse(scoring));

    await runMethodology({ scoring: true });

    expect(requestedUrls()[1]).toContain("/api/v2/methodology/2026-11-02/scoring");
  });

  it("exits with not found for an unknown version", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404));

    const result = await runMethodology({ version: "2020-01-01" });

    expect(result).toMatchObject({ ok: false, error: { exitCode: EXIT.NOT_FOUND } });
  });
});

describe("runResultsFailing", () => {
  it("asks for failing checkpoints with the contract and filters the result", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanContract));

    const result = await runResultsFailing("example.com");

    expect(requestedUrls()[0]).toContain("/api/v1/scan/example.com?checkpoints=failing&include=contract");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const statuses = result.data.categories!.flatMap((c) => c.checkpoints.map((cp) => cp.status));
    expect(statuses).toEqual(["partial", "fail"]);
  });

  it("filters a current server payload that ignores the query", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanLegacy));

    const result = await runResultsFailing("example.com");

    expect(result.ok && result.data.categories!.length).toBe(2);
  });
});

describe("runResultsCheckpoint", () => {
  it("returns one checkpoint with the scan context", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanContract));

    const result = await runResultsCheckpoint("example.com", "ia.a2a-agent-card");

    expect(result).toMatchObject({
      ok: true,
      data: {
        domain: "example.com",
        completed_at: "2026-10-20T10:30:00Z",
        methodology_version: "2026-09-02",
        checkpoint: { stable_id: "ia.a2a-agent-card", status: "fail" },
      },
    });
  });

  it("exits with not found when the scan has no such checkpoint", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanContract)).mockResolvedValueOnce(jsonResponse({ detail: "not found" }, 404));

    const result = await runResultsCheckpoint("example.com", "ia.nope");

    expect(result).toEqual({
      ok: false,
      error: { exitCode: EXIT.NOT_FOUND, message: "No checkpoint ia.nope in the scan result for example.com." },
    });
  });
});

/** Answers each request by its path, so a test does not depend on the request order. */
const serve = (routes: Record<string, () => Response>): void => {
  mockFetch.mockImplementation((url: string) => {
    const route = Object.keys(routes).find((path) => String(url).includes(path));
    return Promise.resolve(route ? routes[route]!() : jsonResponse({ detail: "not found" }, 404));
  });
};
const SCAN = "/api/v1/scan/";
const REPORT = "/report";
const CATALOG = "/checkpoints/";

describe("a scan under methodology 2027-01", () => {
  const withCheckpoints = (...checkpoints: object[]): object => ({
    ...scan2027,
    categories: [{ ...scan2027.categories[0], checkpoints }],
  });
  const openapi = {
    id: "4.5",
    checkpoint_id: "ia.openapi",
    name: "OpenAPI",
    status: "fail",
    score: 0,
    max_score: 20,
    details: null,
    applicable: true,
  };

  it.each(["ia.robots-txt", "1.1", "ia.semantic-structure", "ia.trust-pages"])(
    "finds %s without a catalog request",
    async (id) => {
      serve({ [SCAN]: () => jsonResponse(scan2027), [REPORT]: () => jsonResponse(report2027) });

      const result = await runResultsCheckpoint("example.com", id);

      expect(result.ok && [stableIdOf(result.data.checkpoint), legacyIdOf(result.data.checkpoint)]).toContain(id);
      expect(requestedUrls().some((url) => url.includes(CATALOG))).toBe(false);
    }
  );

  it("reads from the report that a failing checkpoint does not apply to the site", async () => {
    serve({ [SCAN]: () => jsonResponse(withCheckpoints(openapi)), [REPORT]: () => jsonResponse(report2027) });

    expect(await runVerify("ia.openapi", "example.com")).toMatchObject({
      ok: true,
      data: { status: "fail", outcome: "not_applicable" },
      exitCode: EXIT.SUCCESS,
    });
    expect(await runResultsFailing("example.com")).toMatchObject({ ok: true, data: { categories: [] } });
  });

  it("keeps the measured fail of a checkpoint without points", async () => {
    const hsts = { ...openapi, id: "5.3", checkpoint_id: "ia.hsts", name: "HSTS" };
    serve({ [SCAN]: () => jsonResponse(withCheckpoints(hsts)), [REPORT]: () => jsonResponse(report2027) });

    expect(await runVerify("ia.hsts", "example.com")).toMatchObject({ ok: true, exitCode: EXIT.CHECK_FAILED });
  });

  it.each([
    ["the report request fails", (): Response => jsonResponse({ detail: "busy" }, 503)],
    ["the server has no report", (): Response => jsonResponse({ detail: "not found" }, 404)],
    ["the server has only an older report", (): Response => jsonResponse({ detail: "report_contract_v3" }, 409)],
    ["the report is of a newer scan", (): Response => jsonResponse({ ...report2027, id: "another-scan" })],
  ])("gives an error and not a guess when %s", async (_name, report) => {
    serve({ [SCAN]: () => jsonResponse(withCheckpoints(openapi)), [REPORT]: report });

    const failed = { ok: false, error: { exitCode: EXIT.ERROR } };
    expect(await runVerify("ia.openapi", "example.com")).toMatchObject(failed);
    expect(await runResultsFailing("example.com")).toMatchObject(failed);
    expect(await runResultsCheckpoint("example.com", "ia.openapi")).toMatchObject(failed);
  });

  it("removes the findings that do not apply from the issues of --failing", async () => {
    const hsts = { ...openapi, id: "5.3", checkpoint_id: "ia.hsts", name: "HSTS" };
    const issues = [openapi, hsts].map(({ id, name, status }) => ({ id, name, status }));
    serve({
      [SCAN]: () => jsonResponse({ ...withCheckpoints(openapi, hsts), issues }),
      [REPORT]: () => jsonResponse(report2027),
    });

    const result = await runResultsFailing("example.com");

    expect(result.ok && result.data.issues?.map((issue) => issue.id)).toEqual(["5.3"]);
  });

  it("keeps the measured fail of a checkpoint without points that the scan marks as not applicable", async () => {
    const webmcp = { ...openapi, id: "4.1", checkpoint_id: "ia.webmcp-declarative", applicable: false };
    serve({ [SCAN]: () => jsonResponse(withCheckpoints(webmcp)), [REPORT]: () => jsonResponse(report2027) });

    expect(await runVerify("4.1", "example.com")).toMatchObject({
      ok: true,
      data: { status: "fail", outcome: "fail" },
      exitCode: EXIT.CHECK_FAILED,
    });
  });

  it("reports a checkpoint that the scan could not measure as skipped", async () => {
    const [access, ...others] = report2027.categories;
    const checkpoints = access!.checkpoints.map((cp) => ({ ...cp, status: "not_measured", applicable: false }));
    const directives = { ...openapi, id: "1.2", checkpoint_id: "ia.ai-crawler-directives", status: "skip", applicable: false };
    serve({
      [SCAN]: () => jsonResponse(withCheckpoints(directives)),
      [REPORT]: () => jsonResponse({ ...report2027, categories: [{ ...access, checkpoints }, ...others] }),
    });

    expect(await runVerify("1.2", "example.com")).toMatchObject({
      ok: true,
      data: { outcome: "skipped" },
      exitCode: EXIT.SUCCESS,
    });
  });

  it.each(["1.10", "te.6", "ia.content-usage"])("finds %s under its other id with the report", async (id) => {
    const exposure = { id: "te.6", name: "Content-Usage preferences", status: "not_found", details: "None." };
    serve({
      [SCAN]: () => jsonResponse({ ...scan2027, training_exposure: { checks: [exposure] } }),
      [REPORT]: () => jsonResponse(report2027),
    });

    expect(await runResultsCheckpoint("example.com", id)).toMatchObject({
      ok: true,
      data: { checkpoint: { id: "te.6", checkpoint_id: "ia.content-usage", exposure_status: "not_found" } },
    });
  });

  it("reports a failed catalog request as an error, not as an unknown checkpoint", async () => {
    serve({
      [SCAN]: () => jsonResponse(scan2027),
      [REPORT]: () => jsonResponse(report2027),
      [CATALOG]: () => jsonResponse({ detail: "busy" }, 503),
    });

    expect(await runVerify("3.4", "example.com")).toEqual({
      ok: false,
      error: { message: "busy", exitCode: EXIT.ERROR },
    });
  });

  it("gives each failing checkpoint its stable id in checkpoint_id", async () => {
    serve({ [SCAN]: () => jsonResponse(scan2027), [REPORT]: () => jsonResponse(report2027) });

    const result = await runResultsFailing("example.com");

    const ids = result.ok && result.data.categories?.flatMap((c) => c.checkpoints.map((cp) => cp.checkpoint_id));
    expect(ids).toEqual(["ia.webmcp-declarative", "ia.semantic-structure", "ia.trust-pages"]);
  });

  it.each(["3.4", "ia.landmarks-aria"])("follows %s to the checkpoint that replaced it", async (id) => {
    serve({
      [SCAN]: () => jsonResponse(scan2027),
      [REPORT]: () => jsonResponse(report2027),
      [CATALOG]: () => jsonResponse(retired),
    });

    const result = await runVerify(id, "example.com");

    expect(result).toMatchObject({
      ok: true,
      data: { checkpoint_id: "ia.semantic-structure", status: "fail", methodology_version: "2027-01" },
      exitCode: EXIT.CHECK_FAILED,
    });
  });

  it("says that a methodology retired a checkpoint without a replacement in the scan", async () => {
    const lifecycle = { ...retired.lifecycle, replaced_by: null };
    serve({
      [SCAN]: () => jsonResponse(scan2027),
      [REPORT]: () => jsonResponse(report2027),
      [CATALOG]: () => jsonResponse({ ...retired, lifecycle }),
    });

    const result = await runVerify("3.4", "example.com");

    expect(result).toEqual({
      ok: false,
      error: {
        exitCode: EXIT.NOT_FOUND,
        message: "No checkpoint 3.4 in the scan result for example.com. Methodology 2027-01 retired this checkpoint.",
      },
    });
  });

  it("names both versions when an older scan has no such checkpoint", async () => {
    const lifecycle = { introduced: "2027-01", revised: [], retired: null, replaced_by: null };
    mockFetch
      .mockResolvedValueOnce(jsonResponse(scan2026))
      .mockResolvedValueOnce(jsonResponse({ ...definition, id: "ia.semantic-structure", legacy_id: null, lifecycle }));

    const result = await runVerify("ia.semantic-structure", "example.com");

    expect(!result.ok && result.error.message).toContain(
      "The scan uses methodology 2026-08-24, and this checkpoint started in 2027-01."
    );
  });
});

describe("headlineReport", () => {
  const scan = scan2027 as unknown as ScanResult;

  it("gets the report of a scan whose categories have no weight", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(report2027));
    expect(await headlineReport(scan)).toEqual(report2027);
    expect(requestedUrls()[0]).toContain("/api/v2/scans/example.com/report");
  });

  it("sends no request for a scan with category weights", async () => {
    expect(await headlineReport(scan2026 as unknown as ScanResult)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("gives null for the report of another scan and for a failed request", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ ...report2027, id: "another-scan" }))
      .mockResolvedValueOnce(jsonResponse({ detail: "report_contract_v3" }, 409));
    expect(await headlineReport(scan)).toBeNull();
    expect(await headlineReport(scan)).toBeNull();
  });
});

describe("runVerify", () => {
  it("reports the status and the filled verify command", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanContract));

    const result = await runVerify("4.3", "example.com");

    expect(result).toEqual({
      ok: true,
      data: {
        domain: "example.com",
        checkpoint_id: "ia.a2a-agent-card",
        legacy_id: "4.3",
        name: "A2A Agent Card",
        status: "fail",
        exposure_status: null,
        passed: false,
        outcome: "fail",
        failure: expect.objectContaining({ reason_code: "agent_card_missing" }),
        details: "No agent card found",
        verify_source: "scan",
        verify: {
          command: "curl -sf https://example.com/.well-known/agent-card.json | jq -e '.name and .url'",
          expect: "exit code 0",
          rescan: "isagentready results example.com --checkpoint ia.a2a-agent-card",
        },
        command_executed: false,
        completed_at: "2026-10-20T10:30:00Z",
        methodology_version: "2026-09-02",
      },
      exitCode: EXIT.CHECK_FAILED,
    });
  });

  it("exits with success when the checkpoint passes", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanContract));

    const result = await runVerify("ia.webmcp", "example.com");

    expect(result).toMatchObject({
      ok: true,
      data: { status: "pass", passed: true, outcome: "pass" },
      exitCode: EXIT.SUCCESS,
    });
  });

  it("exits with success for a fail checkpoint that does not apply to the site", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanLegacy)).mockResolvedValueOnce(jsonResponse({}, 404));

    const result = await runVerify("5.12", "example.com");

    expect(result).toMatchObject({
      ok: true,
      data: { status: "fail", passed: false, outcome: "not_applicable" },
      exitCode: EXIT.SUCCESS,
    });
  });

  it("finds a training exposure check and reports it as informational", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanLegacy)).mockResolvedValueOnce(jsonResponse({}, 404));

    const result = await runVerify("te.3", "example.com");

    expect(result).toMatchObject({
      ok: true,
      data: {
        checkpoint_id: "te.3",
        status: "skip",
        exposure_status: "not_found",
        passed: false,
        outcome: "informational",
      },
      exitCode: EXIT.SUCCESS,
    });
  });

  it("finds a training exposure check for results --checkpoint", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanLegacy));

    const result = await runResultsCheckpoint("example.com", "te.1");

    expect(result).toMatchObject({ ok: true, data: { checkpoint: { id: "te.1", exposure_status: "unknown" } } });
  });

  it("gets the verify data from the catalog when the scan has no contract fields", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanLegacy)).mockResolvedValueOnce(jsonResponse(definition));

    const result = await runVerify("4.3", "example.com");

    expect(requestedUrls()[1]).toContain("/api/v2/checkpoints/4.3");
    expect(result).toMatchObject({
      ok: true,
      data: {
        checkpoint_id: "ia.a2a-agent-card",
        verify_source: "catalog",
        verify: { command: expect.stringContaining("https://example.com/") },
      },
    });
  });

  it("still reports the status when the catalog is not available", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanLegacy)).mockResolvedValueOnce(jsonResponse({}, 404));

    const result = await runVerify("4.3", "example.com");

    expect(result).toMatchObject({
      ok: true,
      data: {
        checkpoint_id: "4.3",
        status: "fail",
        details: "No agent card found",
        verify_source: null,
        verify: { command: null, expect: null, rescan: "isagentready verify 4.3 example.com --rescan" },
      },
    });
  });

  it("starts a new scan with --rescan", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ ...scanContract, status: "completed" }))
      .mockResolvedValueOnce(jsonResponse(scanContract));

    await runVerify("4.3", "example.com", { rescan: true });

    expect(mockFetch.mock.calls[0]![1]).toMatchObject({ method: "POST" });
    expect(requestedUrls()[1]).toContain("include=contract");
  });

  it("exits with scan failed when the scan of --rescan fails", async () => {
    const scan = { id: "scan-1", domain: "example.com" };
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ ...scan, status: "pending" }, 202))
      .mockResolvedValueOnce(jsonResponse({ ...scan, status: "failed" }));

    const result = await runVerify("4.3", "example.com", { rescan: true });

    expect(result).toEqual({
      ok: false,
      error: { message: "Scan failed for example.com", exitCode: EXIT.SCAN_FAILED },
    });
  });

  it("exits with not found for an id that is not in the scan", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(scanContract)).mockResolvedValueOnce(jsonResponse({ detail: "not found" }, 404));

    const result = await runVerify("ia.nope", "example.com");

    expect(result).toMatchObject({ ok: false, error: { exitCode: EXIT.NOT_FOUND } });
  });

  it("never spawns a shell or a child process", async () => {
    mockFetch.mockResolvedValue(jsonResponse(scanContract));

    await runVerify("4.3", "example.com");
    await runVerify("ia.llms-txt", "example.com");

    for (const fn of Object.values(childProcess)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("source code", () => {
  const srcDir = dirname(fileURLToPath(import.meta.url));
  const sources = readdirSync(srcDir)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => readFileSync(join(srcDir, file), "utf8"));

  it("has no way to run a command string", () => {
    for (const source of sources) {
      expect(source).not.toMatch(/child_process|\beval\(|new Function\(|node:vm|worker_threads/);
    }
  });
});
