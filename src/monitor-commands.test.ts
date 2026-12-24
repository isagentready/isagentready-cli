import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import recorded from "./fixtures/monitoring.json" with { type: "json" };
import definition from "./fixtures/checkpoint-definition.json" with { type: "json" };

// These tests run the CLI as a process against a local server. They never call the public API.

const SITE = "00000000-0000-4000-8000-000000000001";
const RUN = "00000000-0000-4000-8000-000000000011";
const CHANNEL = "00000000-0000-4000-8000-000000000027";
const SCAN = "00000000-0000-4000-8000-000000000003";
const TOKEN = `iar_mon_${"T".repeat(43)}`;
const BASE = "/api/v1/monitoring/sites";
const ENTRY = fileURLToPath(new URL("./index.ts", import.meta.url));

/** Sends each request of the CLI to the local server. A request to another origin fails. */
const TO_LOCAL_SERVER = `data:text/javascript,${encodeURIComponent(`
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if (!String(url).startsWith("https://isagentready.com/")) throw new Error("Wrong origin");
    return real(String(url).replace("https://isagentready.com", process.env.LOCAL_API), init);
  };
`)}`;

type Recording = { status: number; body: unknown };
type Sent = { method: string; path: string; token: string | null; body: unknown };

interface Outcome {
  code: number | null;
  stdout: string;
  stderr: string;
  sent: Sent[];
}

let server: Server;
let dir: string;
let origin: string;
/** Each test has its own path prefix, so the tests can run at the same time. */
const sessions = new Map<string, { answers: Record<string, Recording>; sent: Sent[] }>();
let sessionCount = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "iar-cli-"));
  server = createServer((request, response) => {
    const [, session = "", ...rest] = (request.url ?? "").split("/");
    const path = `/${rest.join("/")}`;
    let text = "";
    request.on("data", (chunk) => (text += String(chunk)));
    request.on("end", () => {
      const current = sessions.get(session);
      const method = request.method ?? "";
      const token = request.headers.authorization?.replace("Bearer ", "") ?? null;
      current?.sent.push({ method, path, token, body: text ? (JSON.parse(text) as unknown) : null });
      const answer = current?.answers[`${method} ${path}`] ?? { status: 599, body: { message: `No answer for ${path}` } };
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(answer.body === null ? undefined : JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No port");
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

let secretPath: string;
beforeEach(() => {
  secretPath = join(dir, `secret-${sessionCount}`);
});

const cli = async (
  args: string[],
  answers: Record<string, Recording> = {},
  options: { env?: Record<string, string>; stdin?: string; openStdin?: boolean } = {}
): Promise<Outcome> => {
  const session = `s${sessionCount++}`;
  const sent: Sent[] = [];
  sessions.set(session, { answers, sent });
  const child = spawn(process.execPath, ["--import", "tsx", "--import", TO_LOCAL_SERVER, ENTRY, ...args], {
    env: {
      PATH: process.env.PATH,
      LOCAL_API: `${origin}/${session}`,
      ISAGENTREADY_TOKEN: TOKEN,
      ISAGENTREADY_SITE_ID: SITE,
      ...options.env,
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  if (!options.openStdin) child.stdin.end(options.stdin ?? "");
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  // No test case may print a token or a secret.
  expect(stdout + stderr).not.toMatch(/iar_mon_[A-Za-z0-9]|test-webhook-secret/);
  return { code, stdout, stderr, sent };
};

const jsonOf = (outcome: Outcome): unknown => JSON.parse(outcome.stdout);
const errorOf = (outcome: Outcome): { message: string; exit_code: number } => {
  expect(outcome.stdout).toBe("");
  return JSON.parse(outcome.stderr) as { message: string; exit_code: number };
};

describe("monitor status", () => {
  const path = `${BASE}/${SITE}/status`;

  it.each([
    ["passed", 0, recorded.status_passed, "Passed"],
    ["pending", 0, recorded.status_pending, "Pending"],
    ["failed", 5, recorded.status_failed, "Failed"],
    ["scan_failed", 3, recorded.status_broken, "Scan failed"],
  ])("exits for the state %s with code %i", async (state, code, answer, word) => {
    const [json, text] = await Promise.all([
      cli(["monitor", "status"], { [`GET ${path}`]: answer }),
      cli(["monitor", "status", "--output", "text"], { [`GET ${path}`]: answer }),
    ]);
    expect(json.code).toBe(code);
    expect(jsonOf(json)).toEqual({ state, ...answer.body });
    expect(json.sent).toEqual([{ method: "GET", path, token: TOKEN, body: null }]);
    expect(text.code).toBe(code);
    expect(text.stdout).toContain(word);
  });

  it("exits 4 for a 404 and says what it can mean", async () => {
    const outcome = await cli(["monitor", "status"], { [`GET ${path}`]: recorded.status_norun });
    expect(outcome.code).toBe(4);
    expect(errorOf(outcome).message).toMatch(/token.*first run/s);
  });

  it("exits 1 for a 503 that is not a result", async () => {
    const outcome = await cli(["monitor", "status"], {
      [`GET ${path}`]: { status: 503, body: { error: "monitoring_unavailable", message: "Not available" } },
    });
    expect(outcome.code).toBe(1);
    expect(errorOf(outcome).message).toContain("Not available");
  });

  it("selects fields", async () => {
    const outcome = await cli(["monitor", "status", "--fields", "state,violations.checkpoint_id"], {
      [`GET ${path}`]: recorded.status_failed,
    });
    expect(jsonOf(outcome)).toEqual({ state: "failed", violations: [{ checkpoint_id: "1.1" }] });
  });
});

describe("the token", () => {
  it("comes from stdin with --token-stdin", async () => {
    const outcome = await cli(
      ["monitor", "site", "--token-stdin", "--site", SITE],
      { [`GET ${BASE}/${SITE}`]: recorded.site },
      { env: { ISAGENTREADY_TOKEN: "", ISAGENTREADY_SITE_ID: "" }, stdin: `${TOKEN}\n` }
    );
    expect(outcome.code).toBe(0);
    expect(outcome.sent[0]?.token).toBe(TOKEN);
    expect(jsonOf(outcome)).toEqual(recorded.site.body);
  });

  it("is never an option or an argument, and a wrong use does not print it", async () => {
    const outcomes = await Promise.all([
      cli(["monitor", "site", `--token=${TOKEN}`]),
      cli(["monitor", "site", "--token", TOKEN]),
      cli(["monitor", "site", "--site", TOKEN]),
      cli(["monitor", "diff", TOKEN]),
      cli(["monitor", "set-policy", "--baseline", SCAN, "--require", TOKEN, "--yes"]),
      cli(["monitor", "set-policy", "--baseline", SCAN, "--require", "1.1", "--exception", `${TOKEN},x,y`, "--yes"]),
      cli(["monitor", "create", `https://[${TOKEN}`, "--token-file", secretPath, "--yes"]),
      cli(["explain", TOKEN]),
      cli(["schema", TOKEN]),
      cli(["monitor", TOKEN]),
      cli([TOKEN]),
    ]);
    for (const outcome of outcomes) {
      expect(outcome.code).not.toBe(0);
      expect(outcome.sent).toEqual([]);
    }
  });

  it("exits 2 without a token or a site ID", async () => {
    const [token, site] = await Promise.all([
      cli(["monitor", "site"], {}, { env: { ISAGENTREADY_TOKEN: "" } }),
      cli(["monitor", "site"], {}, { env: { ISAGENTREADY_SITE_ID: "" } }),
    ]);
    expect([token.code, site.code]).toEqual([2, 2]);
    expect(errorOf(token).message).toContain("ISAGENTREADY_TOKEN");
    expect(errorOf(site).message).toContain("--site");
  });
});

describe("the other reads", () => {
  it("print the server answer", async () => {
    const cases: Array<[string[], string, Recording]> = [
      [["policy"], "/policy", recorded.policy],
      [["history", "--limit", "10", "--before", RUN], `/history?limit=10&before=${RUN}`, recorded.history],
      [["diff", RUN], `/runs/${RUN}/diff`, recorded.diff],
    ];
    await Promise.all(
      cases.map(async ([args, path, answer]) => {
        const outcome = await cli(["monitor", ...args], { [`GET ${BASE}/${SITE}${path}`]: answer });
        expect(outcome).toMatchObject({ code: 0, stderr: "" });
        expect(jsonOf(outcome)).toEqual(answer.body);
      })
    );
  });

  it("refuse a bad limit before a request", async () => {
    const outcomes = await Promise.all(["0", "101", "1x", "-1"].map((n) => cli(["monitor", "history", `--limit=${n}`])));
    for (const outcome of outcomes) expect(outcome).toMatchObject({ code: 2, sent: [] });
  });
});

describe("a change without a confirmation", () => {
  it("sends no request and exits 2", async () => {
    const changes = [
      ["create", "example.com", "--token-file", join(dir, "unconfirmed")],
      ["verify-ownership"],
      ["update", "--pause"],
      ["set-policy", "--baseline", SCAN, "--require", "1.1"],
      ["add-channel", "email", "owner@example.com"],
      ["rotate-secret", CHANNEL, "--secret-file", join(dir, "unconfirmed")],
      ["remove-channel", CHANNEL],
      ["recover"],
      ["delete", SITE],
    ];
    const outcomes = await Promise.all(changes.map((args) => cli(["monitor", ...args])));
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ code: 2, sent: [] });
      expect(errorOf(outcome).message).toContain("--yes");
    }
    expect(existsSync(join(dir, "unconfirmed"))).toBe(false);
  });
});

it("does not wait for a token on stdin when the confirmation is missing", async () => {
  const changes = [["update", "--pause"], ["remove-channel", CHANNEL], ["delete", SITE]];
  const outcomes = await Promise.all(
    changes.map((args) => cli(["monitor", ...args, "--token-stdin"], {}, { openStdin: true }))
  );
  for (const outcome of outcomes) expect(outcome).toMatchObject({ code: 2, sent: [] });
});

it("prints no credential that the server adds to an answer", async () => {
  const body = {
    ...recorded.site_channels.body,
    management_token: TOKEN,
    note: `Use ${TOKEN}`,
    [TOKEN]: true,
    channels: [{ ...recorded.webhook.body.channel, webhook_secret: "test-webhook-secret" }],
  };
  const outcome = await cli(["monitor", "site"], { [`GET ${BASE}/${SITE}`]: { status: 200, body } });
  // The function cli() checks the output for a token and a secret.
  expect(jsonOf(outcome)).toEqual({ ...recorded.site.body, ...recorded.site_channels.body, note: "Use [token]", "[token]": true, channels: [recorded.webhook.body.channel] });
});

describe("monitor create", () => {
  it("writes the token to a private file and prints only its path", async () => {
    const outcome = await cli(["monitor", "create", "claim.example.com", "--token-file", secretPath, "--yes"], {
      [`POST ${BASE}`]: recorded.created,
    });
    expect(outcome.code).toBe(0);
    const { management_token: token, ...rest } = recorded.created.body;
    expect(jsonOf(outcome)).toEqual({ ...rest, token_file: secretPath });
    expect(readFileSync(secretPath, "utf8")).toBe(`${token}\n`);
    if (process.platform !== "win32") expect(statSync(secretPath).mode & 0o777).toBe(0o600);
    expect(outcome.sent).toEqual([
      { method: "POST", path: BASE, token: null, body: { url: "https://claim.example.com/" } },
    ]);
  });

  it("removes the file after a refusal and explains the conflict", async () => {
    const outcome = await cli(["monitor", "create", "claim.example.com", "--token-file", secretPath, "--yes"], {
      [`POST ${BASE}`]: recorded.created_again,
    });
    expect(outcome.code).toBe(1);
    expect(errorOf(outcome).message).toMatch(/claim_pending/);
    expect(existsSync(secretPath)).toBe(false);
  });

  it("says that the token is lost after an answer that is not valid", async () => {
    const { site: _site, ...body } = recorded.created.body;
    const outcome = await cli(["monitor", "create", "claim.example.com", "--token-file", secretPath, "--yes"], {
      [`POST ${BASE}`]: { status: 201, body },
    });
    expect(outcome.code).toBe(1);
    expect(errorOf(outcome).message).toMatch(/can have.*lost/s);
    expect(existsSync(secretPath)).toBe(false);
  });

  it("sends no request when the file exists or the option is missing", async () => {
    writeFileSync(secretPath, "mine");
    const [exists, missing] = await Promise.all([
      cli(["monitor", "create", "claim.example.com", "--token-file", secretPath, "--yes"]),
      cli(["monitor", "create", "claim.example.com", "--yes"]),
    ]);
    expect(exists).toMatchObject({ code: 2, sent: [] });
    expect(missing).toMatchObject({ code: 2, sent: [] });
    expect(readFileSync(secretPath, "utf8")).toBe("mine");
  });
});

describe("the other changes with --yes", () => {
  it("update sends only the given values", async () => {
    const answers = { [`PATCH ${BASE}/${SITE}`]: recorded.resumed };
    const [both, pause, none, conflict, schedule] = await Promise.all([
      cli(["monitor", "update", "--resume", "--schedule", "weekly", "--yes"], answers),
      cli(["monitor", "update", "--pause", "--yes"], answers),
      cli(["monitor", "update", "--yes"], answers),
      cli(["monitor", "update", "--pause", "--resume", "--yes"], answers),
      cli(["monitor", "update", "--schedule", "hourly", "--yes"], answers),
    ]);
    expect(both.sent[0]?.body).toEqual({ status: "verified", schedule: "weekly" });
    expect(jsonOf(both)).toEqual(recorded.resumed.body);
    expect(pause.sent[0]?.body).toEqual({ status: "paused" });
    for (const outcome of [none, conflict, schedule]) expect(outcome).toMatchObject({ code: 2, sent: [] });
  });

  it("set-policy sends legacy ids, minimum statuses and exceptions", async () => {
    const outcome = await cli(
      [
        "monitor", "set-policy", "--baseline", SCAN, "--yes", "--request-id", RUN,
        "--require", "1.1", "--require", "ia.a2a-agent-card=partial",
        "--exception", "1.1,2027-02-01T00:00:00Z,Migration, step 2",
      ],
      {
        "GET /api/v2/checkpoints/ia.a2a-agent-card": { status: 200, body: definition },
        [`POST ${BASE}/${SITE}/policies`]: recorded.policy_created,
      }
    );
    expect(outcome.code).toBe(0);
    expect(jsonOf(outcome)).toEqual(recorded.policy_created.body);
    // The public catalog gets no token.
    expect(outcome.sent.map(({ method, token }) => [method, token])).toEqual([["GET", null], ["POST", TOKEN]]);
    expect(outcome.sent[1]?.body).toEqual({
      request_id: RUN,
      schema_version: "1",
      profile: "stable_core",
      baseline_scan_id: SCAN,
      required_checks: [
        { id: "1.1", minimum_status: "pass" },
        { id: "4.3", minimum_status: "partial" },
      ],
      exceptions: [{ checkpoint_id: "1.1", expires_at: "2027-02-01T00:00:00Z", reason: "Migration, step 2" }],
    });
  });

  it("set-policy shows why the server refused it, and refuses bad input itself", async () => {
    const base = ["monitor", "set-policy", "--baseline", SCAN, "--yes"];
    const [refused, ...invalid] = await Promise.all([
      cli([...base, "--require", "2.1"], { [`POST ${BASE}/${SITE}/policies`]: recorded.policy_refused }),
      cli(base),
      cli([...base, "--require", "1.1=great"]),
      cli([...base, "--require", "1.1", "--require", "1.1=fail"]),
      cli([...base, "--require", "1.1", "--profile", "seo"]),
      cli([...base, "--require", "1.1", "--exception", "1.1,2027-02-01T00:00:00Z"]),
      cli([...base, "--require", "1.1", "--exception", "1.1,soon,Reason"]),
      cli(["monitor", "set-policy", "--require", "1.1", "--yes"]),
    ]);
    expect(refused.code).toBe(1);
    expect(errorOf(refused!).message).toContain("required_checks is not a stable checkpoint");
    for (const outcome of invalid) expect(outcome).toMatchObject({ code: 2, sent: [] });
  });

  it("add-channel writes the webhook secret to a file, and reads the target from stdin", async () => {
    const outcome = await cli(
      ["monitor", "add-channel", "webhook", "-", "--secret-file", secretPath, "--request-id", RUN, "--yes"],
      { [`POST ${BASE}/${SITE}/channels`]: recorded.webhook },
      { stdin: "https://hooks.example.net/in\n" }
    );
    expect(outcome.code).toBe(0);
    expect(jsonOf(outcome)).toEqual({ channel: recorded.webhook.body.channel, secret_file: secretPath });
    expect(readFileSync(secretPath, "utf8")).toBe("test-webhook-secret\n");
    expect(outcome.sent[0]?.body).toEqual({ request_id: RUN, kind: "webhook", target: "https://hooks.example.net/in" });
  });

  it("add-channel does not print a private target or a new secret that the server repeats", async () => {
    const target = "https://hooks.example.net/private/path";
    const path = `POST ${BASE}/${SITE}/channels`;
    const channel = { ...recorded.webhook.body.channel, target, note: "test-webhook-secret" };
    const args = ["monitor", "add-channel", "webhook", "-", "--yes", "--secret-file"];
    const [refused, added] = await Promise.all([
      cli([...args, `${secretPath}-1`], { [path]: { status: 422, body: { message: `Bad ${target}` } } }, { stdin: target }),
      cli([...args, `${secretPath}-2`], { [path]: { status: 201, body: { ...recorded.webhook.body, channel } } }, { stdin: target }),
    ]);
    expect([refused.code, added.code]).toEqual([1, 0]);
    expect(refused.stderr + added.stdout + added.stderr).not.toContain("private/path");
    expect(readFileSync(`${secretPath}-2`, "utf8")).toBe("test-webhook-secret\n");
  });

  it("add-channel needs a file for a webhook and none for an e-mail", async () => {
    const [email, webhook, both, kind, replay] = await Promise.all([
      cli(["monitor", "add-channel", "email", "owner@example.com", "--yes"], {
        [`POST ${BASE}/${SITE}/channels`]: recorded.email,
      }),
      cli(["monitor", "add-channel", "webhook", "https://hooks.example.net/in", "--yes"]),
      cli(["monitor", "add-channel", "email", "-", "--token-stdin", "--yes"], {}, { stdin: TOKEN }),
      cli(["monitor", "add-channel", "sms", "x", "--yes"]),
      // The same request ID again: the server gives the channel without its secret.
      cli(["monitor", "add-channel", "webhook", "https://hooks.example.net/in", "--secret-file", secretPath, "--yes"], {
        [`POST ${BASE}/${SITE}/channels`]: { status: 201, body: { channel: recorded.webhook.body.channel } },
      }),
    ]);
    expect(email.code).toBe(0);
    expect(jsonOf(email)).toEqual({ channel: recorded.email.body.channel });
    for (const outcome of [webhook, both, kind]) expect(outcome).toMatchObject({ code: 2, sent: [] });
    expect(replay.code).toBe(1);
    expect(errorOf(replay).message).toContain("rotate-secret");
    expect(existsSync(secretPath)).toBe(false);
  });

  it("rotate-secret, remove-channel, verify-ownership and recover call their routes", async () => {
    const channel = `${BASE}/${SITE}/channels/${CHANNEL}`;
    const [rotate, remove, verify, recover] = await Promise.all([
      cli(["monitor", "rotate-secret", CHANNEL, "--secret-file", secretPath, "--yes"], {
        [`POST ${channel}/rotate-secret`]: recorded.rotated,
      }),
      cli(["monitor", "remove-channel", CHANNEL, "--yes"], { [`DELETE ${channel}`]: recorded.channel_deleted }),
      cli(["monitor", "verify-ownership", "--yes"], { [`POST ${BASE}/${SITE}/verify`]: recorded.verify }),
      cli(["monitor", "recover", "--yes"], { [`POST ${BASE}/${SITE}/recovery`]: recorded.recover }),
    ]);
    expect([rotate.code, remove.code, verify.code, recover.code]).toEqual([0, 0, 0, 0]);
    expect(readFileSync(secretPath, "utf8")).toBe("test-webhook-secret\n");
    expect(jsonOf(remove)).toEqual({ deleted: true, channel_id: CHANNEL });
    expect(jsonOf(verify)).toEqual({ status: "verification_queued" });
    expect(recover.sent[0]?.token).toBeNull();
  });

  it("delete takes the site only as an argument", async () => {
    const answers = { [`DELETE ${BASE}/${SITE}`]: { status: 204, body: null } };
    const [done, missing] = await Promise.all([
      cli(["monitor", "delete", SITE, "--yes"], answers),
      cli(["monitor", "delete", "--yes"], answers),
    ]);
    expect(done.code).toBe(0);
    expect(jsonOf(done)).toEqual({ deleted: true, site_id: SITE });
    expect(missing.code).not.toBe(0);
    expect(missing.sent).toEqual([]);
  });
});

it("runs each example of the README that reads stdin", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const examples = readme.split("\n").filter((line) => /^isagentready monitor .*(<|--token-stdin)/.test(line) && / < /.test(line));
  expect(examples.length).toBeGreaterThan(0);
  for (const example of examples) expect(example).toContain("--yes");
});

it("describes each monitor command in the schema", async () => {
  const [group, one, help] = await Promise.all([
    cli(["schema", "monitor"]),
    cli(["schema", "monitor", "status"]),
    cli(["monitor", "--help"]),
  ]);
  const { commands } = jsonOf(group) as { commands: Array<{ name: string }> };
  const names = commands.map(({ name }) => name.replace("monitor ", ""));
  const listed = [...help.stdout.matchAll(/^ {2}([a-z-]+) (?:\[options\]|\[command\])/gm)].map(([, name]) => name);
  expect([...names].sort()).toEqual(listed.filter((name) => name !== "help").sort());
  expect(names).toHaveLength(14);
  expect(jsonOf(one)).toMatchObject({ name: "monitor status", output: { type: "MonitoringStatus" } });
});
