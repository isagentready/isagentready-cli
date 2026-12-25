// Model of the verify command that a user can copy into a shell.
// The code under test is `fillPlaceholders` in src/checkpoints.ts, not a copy.
import "./host.js";
import { fillPlaceholders } from "../src/checkpoints.js";

type Target =
  | "example.com"
  | "EXAMPLE.com"
  | "sub.example.com:8080"
  | "https://example.com"
  | "http://example.com:3000"
  | "example.com; id"
  | "example.com\nid"
  | "example.com\n"
  | "$(id).com"
  | "`id`.com"
  | "a.com|id"
  | "a.com&id"
  | "-oProxyCommand=id"
  | "https://-x.com"
  | "https://example.com/path"
  | "https://example.com\nid"
  | "ftp://example.com"
  | "{origin}"
  | "example.com:"
  | "";
type Template = "curl -sf https://{domain}/openapi.json" | "curl -sf {origin}/llms.txt" | "curl {origin} {domain} {origin}";

let target: Target | null = null;
let template: Template | null = null;
let command: string | null = null;

/** The server sends a template and the user gives a domain. A behavior has one command. */
export const fill = (text: Template, domain: Target): void => {
  if (target !== null) return;
  target = domain;
  template = text;
  command = fillPlaceholders(text, domain);
};

/** The text of the command without the text of the template. */
const fixedText = (text: Template): string[] => text.split(/\{domain\}|\{origin\}/);

/** The texts that stand in the place of the placeholders. Null when the fixed text of the template changed. */
const filled = (text: Template, result: string): string[] | null => {
  const [first = "", ...others] = fixedText(text);
  if (!result.startsWith(first)) return null;
  let rest = result.slice(first.length);
  const values: string[] = [];
  for (const part of others) {
    const end = part === "" ? rest.length : rest.indexOf(part);
    if (end === -1) return null;
    values.push(rest.slice(0, end));
    rest = rest.slice(end + part.length);
  }
  return values;
};

/** src/checkpoints.ts: "the value must be a strict host name or origin. For any other value the placeholders stay as they are." */
export const onlyAHostOrAnOriginGoesIn = (): boolean => {
  if (template === null || command === null) return true;
  const values = filled(template, command);
  return values !== null && values.every((value) => ["{domain}", "{origin}"].includes(value) || /^(https?:\/\/)?[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?$/.test(value) && !value.includes("\n"));
};

/** A strict host or origin fills each placeholder. */
export const aHostFillsEachPlaceholder = (): boolean =>
  command === null || target === null || !["example.com", "EXAMPLE.com", "sub.example.com:8080", "https://example.com", "http://example.com:3000"].includes(target) ||
  !/[{}]/.test(command);

export const reachesAFilledDomain = (): boolean => command !== "curl -sf https://sub.example.com:8080/openapi.json";
export const reachesAFilledOrigin = (): boolean => command !== "curl http://example.com:3000 example.com:3000 http://example.com:3000";
export const reachesAnUnfilledTemplate = (): boolean => !(target === "example.com; id" && command === template);
