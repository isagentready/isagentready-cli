import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = resolve(import.meta.dirname, "..");
const CLI_TIMEOUT_MS = 20_000;

// The limit of the process ends first, so a slow run shows as a stopped process.
vi.setConfig({ testTimeout: CLI_TIMEOUT_MS + 5_000 });

/** Sends the API requests of the CLI process to the server of the test. */
const REDIRECT = `data:text/javascript,${encodeURIComponent(`
const send = globalThis.fetch;
globalThis.fetch = (url, init) => send(String(url).replace("https://isagentready.com", process.env.TEST_API), init);
`)}`;

interface CliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

let server: Server | null = null;

const serve = async (listener: RequestListener): Promise<string> => {
  const started = createServer(listener);
  server = started;
  await new Promise<void>((done) => started.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(started.address() as AddressInfo).port}`;
};

/** Rejects when the process did not end by itself, for example at the time limit. */
const runCli = (api: string, ...args: string[]): Promise<CliRun> =>
  new Promise((done, reject) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "--import", REDIRECT, "src/index.ts", ...args],
      { cwd: root, env: { ...process.env, TEST_API: api }, timeout: CLI_TIMEOUT_MS },
      (error, stdout, stderr) => {
        const exitCode = error ? error.code : 0;
        if (typeof exitCode === "number") done({ exitCode, stdout, stderr });
        else reject(error);
      }
    );
  });

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

describe("rankings", () => {
  /** The size of the public list in December 2026, and the hourly request limit of the API. */
  const SITES = 4675;
  const REQUEST_LIMIT = 100;

  const rankingsServer = async (): Promise<{ api: string; pageSizes: number[] }> => {
    const pageSizes: number[] = [];
    const api = await serve((request, response) => {
      const query = new URL(request.url ?? "", "http://localhost").searchParams;
      const page = Number(query.get("page"));
      const perPage = Number(query.get("per_page"));
      pageSizes.push(perPage);
      if (pageSizes.length > REQUEST_LIMIT) {
        response.writeHead(429, { "retry-after": "1800" }).end(JSON.stringify({ error: "Rate limit exceeded" }));
        return;
      }
      const first = (page - 1) * perPage;
      const entries = Array.from({ length: Math.max(0, Math.min(perPage, SITES - first)) }, (_, index) => ({
        domain: `site-${first + index}.example`,
      }));
      response.end(
        JSON.stringify({ entries, total: SITES, page, per_page: perPage, total_pages: Math.ceil(SITES / perPage) })
      );
    });
    return { api, pageSizes };
  };

  it("streams each site of the list with --page-all inside the request limit", async () => {
    const { api } = await rankingsServer();

    const result = await runCli(api, "rankings", "--page-all", "--fields", "domain");

    const domains = result.stdout.trim().split("\n").map((line) => (JSON.parse(line) as { domain: string }).domain);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(new Set(domains).size).toBe(SITES);
    expect(domains[SITES - 1]).toBe("site-4674.example");
  });

  it.each([
    { args: ["--json"], pageSize: 25 },
    { args: ["--json", "--per-page", "10"], pageSize: 10 },
    { args: ["--page-all", "--per-page", "50"], pageSize: 50 },
    { args: ["--page-all", "--per-page", "500"], pageSize: 100 },
  ])("asks for $pageSize sites per page with $args", async ({ args, pageSize }) => {
    const { api, pageSizes } = await rankingsServer();

    const result = await runCli(api, "rankings", ...args);

    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(new Set(pageSizes)).toEqual(new Set([pageSize]));
  });
});

describe("scan", () => {
  it.each([
    { status: "completed", exitCode: 0 },
    { status: "failed", exitCode: 3 },
  ])("exits with $exitCode when the scan ends as $status", async ({ status, exitCode }) => {
    const scan = { id: "scan-1", domain: "example.com" };
    const api = await serve((request, response) => {
      const started = request.method === "POST";
      response.writeHead(started ? 202 : 200).end(JSON.stringify({ ...scan, status: started ? "pending" : status }));
    });

    const result = await runCli(api, "scan", "example.com", "--json");

    expect(result.exitCode).toBe(exitCode);
    if (exitCode === 0) expect(JSON.parse(result.stdout)).toMatchObject({ status });
    else expect(JSON.parse(result.stderr)).toEqual({ error: true, message: "Scan failed for example.com", exit_code: exitCode });
  });

  it("exits with 2 and sends no request for a URL with another scheme", async () => {
    let requests = 0;
    const api = await serve((_request, response) => {
      requests += 1;
      response.end("{}");
    });

    const result = await runCli(api, "scan", "ftp://example.com", "--json");

    expect(requests).toBe(0);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr)).toEqual({ error: true, message: "URL must use http:// or https://", exit_code: 2 });
  });
});
