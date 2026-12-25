#!/usr/bin/env node
// Checks the TLA-ts models in tla/:
//   node scripts/models.mjs            all models, one after the other
//   node scripts/models.mjs sdk ids    only the models with these names
//   node scripts/models.mjs --jobs 4   four models at the same time

import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { problemsOf, traceOf } from "./models-lib.mjs";

const SUFFIX = ".tla.ts";
const TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_LOG_CHARACTERS = 2000;

const fail = (message) => {
  console.error(`models: ${message}`);
  process.exit(2);
};

const available = readdirSync("tla")
  .filter((file) => file.endsWith(SUFFIX))
  .map((file) => file.slice(0, -SUFFIX.length));
const { values, positionals } = parseArgs({ allowPositionals: true, options: { jobs: { type: "string", default: "1" } } });
const jobs = Number(values.jobs);
if (!Number.isInteger(jobs) || jobs < 1) fail("--jobs must be a whole number of 1 or more.");
const unknown = positionals.filter((name) => !available.includes(name));
if (unknown.length > 0) fail(`no model ${unknown.join(", ")}. Use ${available.join(", ")}.`);

const runTool = (file) =>
  new Promise((resolve) => {
    // -continue finds each violated rule. More than one worker can crash the tool on the poll models.
    execFile(
      "node_modules/.bin/tla",
      [file, "-continue", "-noTE", "-workers", "1"],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES },
      (error, stdout, stderr) =>
        resolve({ output: `${stdout}\n${stderr}`, exitCode: error ? error.code : 0, killed: error?.killed ?? false }),
    );
  });

const check = async (name) => {
  const file = `tla/${name}${SUFFIX}`;
  const started = Date.now();
  const { output, exitCode, killed } = await runTool(file);
  const problems = problemsOf({ source: readFileSync(file, "utf8"), output, exitCode });
  if (killed) problems.push(`the check was stopped: more than ${TIMEOUT_MS / 60_000} minutes or too much output`);

  const lines = [`${problems.length === 0 ? "ok  " : "FAIL"} ${name} (${Math.round((Date.now() - started) / 1000)}s)`];
  for (const problem of problems) {
    lines.push(`  ${problem}`);
    const trace = traceOf(output, problem);
    if (trace) lines.push(trace.replace(/^/gm, "    "));
  }
  if (!output.includes("states generated")) lines.push(output.trim().slice(-MAX_LOG_CHARACTERS));
  console.log(lines.join("\n"));
  if (problems.length > 0) process.exitCode = 1;
};

const queue = positionals.length > 0 ? positionals : available;
const work = async () => {
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) await check(name);
};
await Promise.all(Array.from({ length: jobs }, work));
