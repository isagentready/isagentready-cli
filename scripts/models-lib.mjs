// Pure helpers for scripts/models.mjs. No I/O, so the tests can cover them.

/** Exit status of `tla` when a rule is violated. */
const VIOLATED = 12;

const matches = (text, pattern) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]))];

/**
 * Returns the reasons why a run of `tla` is not good. An empty list is a pass.
 * A rule that starts with `reaches` or `known` must be violated. Each other rule must hold.
 * @param {{ source: string, output: string, exitCode: number | null }} run
 * @returns {string[]}
 */
export const problemsOf = ({ source, output, exitCode }) => {
  const mustFail = matches(source, /^export const ((?:reaches|known)[A-Z]\w*)/gm);
  const violated = matches(output, /^Error: Invariant (\w+) is violated/gm);
  // In one state the tool reports only the first violated rule of the file. An inverted rule can hide a rule below it.
  const inverted = new Set(mustFail);
  const rules = matches(source, /^export const (\w+) = \(\): boolean/gm);
  const hidden = rules.slice(rules.findIndex((rule) => inverted.has(rule))).filter((rule) => inverted.size > 0 && !inverted.has(rule));
  const problems = [
    ...hidden.map((rule) => `${rule} must stand above the known and reaches rules`),
    ...violated.filter((rule) => !mustFail.includes(rule)).map((rule) => `${rule} is violated`),
    ...mustFail
      .filter((rule) => !violated.includes(rule))
      .map((rule) => (rule.startsWith("known") ? `${rule} holds now: remove "known" from its name` : `${rule}: the search does not reach this case`)),
    // The tool still exits with 0 when it skips an export.
    ...matches(output, /^(tla-ts (?:calls no|can't) .*)$/gm),
  ];
  const expectedExit = violated.length > 0 ? VIOLATED : 0;
  if (exitCode !== expectedExit) problems.push(`tla stopped with exit status ${exitCode}`);
  if (!/^[\d,]+ states generated.*[^\d,]0 states left on queue\.$/m.test(output)) problems.push("the search is not complete");
  return problems;
};

/**
 * Returns the trace of a problem "<rule> is violated", or an empty text for each other problem.
 * The search is breadth-first, so the first trace of a rule is the shortest.
 * @param {string} output
 * @param {string} problem
 * @returns {string}
 */
export const traceOf = (output, problem) => {
  const start = problem.endsWith(" is violated") ? output.indexOf(`Error: Invariant ${problem}`) : -1;
  if (start === -1) return "";
  const rest = output.slice(start);
  const end = rest.slice(1).search(/^(?:Error: Invariant |[\d,]+ states generated|Progress\()/m);
  return (end === -1 ? rest : rest.slice(0, end + 1)).trim();
};
