import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmChange, reserveSecretFile, resolveAccess, resolveSiteId } from "./credentials.js";
import { ValidationError, redactTokens } from "./validate.js";

const SITE = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const TOKEN = `iar_mon_${"T".repeat(43)}`;
const STDIN_TOKEN = `iar_mon_${"S".repeat(43)}`;
const noStdin = (): Promise<string> => Promise.reject(new Error("stdin was read"));

describe("resolveAccess", () => {
  it("reads the site and the token from the environment", async () => {
    const env = { ISAGENTREADY_SITE_ID: SITE, ISAGENTREADY_TOKEN: `${TOKEN}\n` };
    expect(await resolveAccess({}, env, noStdin)).toEqual({ siteId: SITE, token: TOKEN });
    expect(await resolveAccess({ site: OTHER.toUpperCase() }, env, noStdin)).toEqual({ siteId: OTHER, token: TOKEN });
  });

  it("reads the token from stdin only with the option, and then before the environment", async () => {
    const env = { ISAGENTREADY_SITE_ID: SITE, ISAGENTREADY_TOKEN: TOKEN };
    const stdin = async (): Promise<string> => `${STDIN_TOKEN}\r\n`;
    expect(await resolveAccess({ tokenStdin: true }, env, stdin)).toEqual({ siteId: SITE, token: STDIN_TOKEN });
    await expect(resolveAccess({ tokenStdin: true }, env, async () => "")).rejects.toThrow(/stdin/);
  });

  it("names what is missing, and never prints a value", async () => {
    await expect(resolveAccess({ site: SITE }, {}, noStdin)).rejects.toThrow(/ISAGENTREADY_TOKEN/);
    await expect(resolveAccess({}, { ISAGENTREADY_TOKEN: TOKEN }, noStdin)).rejects.toThrow(/--site/);
    const wrong = await resolveAccess({ site: TOKEN }, { ISAGENTREADY_TOKEN: TOKEN }, noStdin).catch(String);
    expect(wrong).toMatch(/site ID/);
    expect(wrong).not.toContain(TOKEN);
    const token = await resolveAccess({ site: SITE }, { ISAGENTREADY_TOKEN: "hunter2" }, noStdin).catch(String);
    expect(token).toMatch(/token/);
    expect(token).not.toContain("hunter2");
  });

  it("gives a site ID without a token", () => {
    expect(resolveSiteId({ site: SITE }, {})).toBe(SITE);
    expect(() => resolveSiteId({}, {})).toThrow(ValidationError);
  });
});

it("removes each token from a text", () => {
  expect(redactTokens(`unknown option '--token=${TOKEN}' ${STDIN_TOKEN}`)).toBe(
    "unknown option '--token=[token]' [token]"
  );
  expect(redactTokens("no token here")).toBe("no token here");
});

describe("reserveSecretFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "iar-cli-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes the secret in a new file that only the owner can read", () => {
    const path = join(dir, "token");
    const file = reserveSecretFile(path);
    file.write(TOKEN);
    expect(readFileSync(path, "utf8")).toBe(`${TOKEN}\n`);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it.runIf(process.platform === "linux")("fails when the disk takes only a part of the secret", () => {
    // The file size limit of the shell stands for a full disk. The write is longer than one block.
    const script = `
      import { reserveSecretFile } from ${JSON.stringify(new URL("./credentials.ts", import.meta.url).href)};
      process.on("SIGXFSZ", () => {});
      try { reserveSecretFile(process.argv[1]).write("x".repeat(3000)); console.log("written"); }
      catch (error) { console.log(error.message); }
    `;
    const command = 'ulimit -f 1; exec "$0" --import tsx --input-type=module -e "$1" "$2"';
    const result = spawnSync("bash", ["-c", command, process.execPath, script, join(dir, "token")], { encoding: "utf8" });
    expect(result.stdout).toMatch(/Cannot write the secret/);
  });

  it("does not write over a file and does not remove it", () => {
    const path = join(dir, "token");
    writeFileSync(path, "mine");
    expect(() => reserveSecretFile(path)).toThrow(ValidationError);
    expect(readFileSync(path, "utf8")).toBe("mine");
    expect(() => reserveSecretFile(join(dir, "none", "token"))).toThrow(ValidationError);
  });

  it("removes the empty file after a failure", () => {
    const path = join(dir, "token");
    reserveSecretFile(path).discard();
    expect(existsSync(path)).toBe(false);
  });
});

describe("confirmChange", () => {
  const asked: string[] = [];
  const terminal = (reply: string) => ({
    interactive: true,
    ask: async (question: string): Promise<string> => {
      asked.push(question);
      return reply;
    },
  });
  const script = { interactive: false, ask: (): Promise<string> => Promise.reject(new Error("asked")) };

  it("accepts --yes without a question", async () => {
    await expect(confirmChange("Pause the monitor.", { yes: true }, script)).resolves.toBeUndefined();
  });

  it("stops without a terminal and names --yes", async () => {
    await expect(confirmChange("Pause the monitor.", {}, script)).rejects.toThrow(/Pause the monitor\..*--yes/s);
  });

  it("accepts only a clear yes on a terminal", async () => {
    for (const reply of ["y", "Yes "]) await confirmChange("Pause the monitor.", {}, terminal(reply));
    expect(asked[0]).toContain("Pause the monitor.");
    for (const reply of ["", "n", "yep"]) {
      await expect(confirmChange("Pause the monitor.", {}, terminal(reply))).rejects.toThrow(/Nothing changed/);
    }
  });
});
