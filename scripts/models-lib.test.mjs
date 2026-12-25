import { describe, expect, it } from "vitest";
import { problemsOf, traceOf } from "./models-lib.mjs";

const SOURCE = `
export const add = (): void => {};
export const staysSmall = (): boolean => count < 3;
export const reachesTwo = (): boolean => count !== 2;
export const knownSkipsOne = (): boolean => count !== 1;
`;

const violation = (rule) => `Error: Invariant ${rule} is violated.
Error: The behavior up to this point is:
State 1: <Initial predicate>
count = 0

State 2: <${rule}Step line 1, col 1 to line 1, col 9 of module ProgramCode>
count = 1

`;
const DONE = "4 states generated, 4 distinct states found, 0 states left on queue.\n";
const EXPECTED = violation("reachesTwo") + violation("knownSkipsOne");

const run = (changes) => problemsOf({ source: SOURCE, output: EXPECTED + DONE, exitCode: 12, ...changes });

describe("problemsOf", () => {
  it("accepts a run that violates only the reach rules and the known defects", () => {
    expect(run({})).toEqual([]);
  });

  it("accepts a run without a violation when the model expects none", () => {
    expect(run({ source: "export const staysSmall = (): boolean => true;", output: DONE, exitCode: 0 })).toEqual([]);
  });

  it.each([
    ["another rule is violated", { output: EXPECTED + violation("staysSmall") + DONE }, "staysSmall is violated"],
    ["the search does not reach a case", { output: violation("knownSkipsOne") + DONE }, "reachesTwo: the search does not reach this case"],
    ["a known defect is gone", { output: violation("reachesTwo") + DONE }, 'knownSkipsOne holds now: remove "known" from its name'],
    [
      "a rule stands below an inverted rule",
      { source: `${SOURCE}export const isLast = (): boolean => count >= 0;\n` },
      "isLast must stand above the known and reaches rules",
    ],
    [
      "the tool skips an action",
      { output: `tla-ts calls no add: its parameter by is any, whose values tla-ts can't list\n${EXPECTED}${DONE}` },
      "tla-ts calls no add: its parameter by is any, whose values tla-ts can't list",
    ],
    ["the tool stops with an engine error", { exitCode: 14 }, "tla stopped with exit status 14"],
    ["states are left", { output: `${EXPECTED}9 states generated, 9 distinct states found, 10 states left on queue.\n` }, "the search is not complete"],
    ["the tool has no result", { output: EXPECTED, exitCode: null }, "the search is not complete"],
  ])("reports when %s", (_case, changes, problem) => {
    expect(run(changes)).toContain(problem);
  });
});

describe("traceOf", () => {
  it("gives the steps of the violated rule only", () => {
    const output = violation("staysSmall") + violation("reachesTwo") + DONE;
    expect(traceOf(output, "staysSmall is violated")).toBe(violation("staysSmall").trim());
    expect(traceOf(output, "reachesTwo is violated")).toBe(violation("reachesTwo").trim());
  });

  it("gives no trace for another problem", () => {
    expect(traceOf(violation("staysSmall"), "the search is not complete")).toBe("");
  });
});
