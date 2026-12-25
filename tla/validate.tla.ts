// Model of the input validators. The code under test is src/validate.ts, not a copy.
// Each action gives one input to a validator and keeps what the validator made of it.
import "./host.js";
import { validateCheckpointId, validateDomain, validateUrl } from "../src/validate.js";

type DomainInput =
  | "example.com"
  | "www.example.com"
  | "WWW.example.com"
  | " www.example.com"
  | "www.www.example.com"
  | "https://www.Example.COM/some/path"
  | "https://WWW.example.com/";

/** The host that each scan target names. */
const TARGET_HOSTS = {
  "example.com": "example.com",
  "https://example.com/path": "example.com",
  "http://example.com": "example.com",
  "httpbin.org": "httpbin.org",
  "HTTPS://example.com": "example.com",
  "ftp://example.com": "example.com",
  "not a url": null,
} as const;

type UrlInput = keyof typeof TARGET_HOSTS;

/** The scan targets that have no protocol. The CLI must read them as https. */
const BARE_DOMAINS: readonly UrlInput[] = ["example.com", "httpbin.org"];

type IdInput = "ia.robots-txt" | " IA.Robots-Txt " | "1.1" | "TE.1" | "4.17" | "ia." | "1.123";

const attempt = (run: () => string): string | null => {
  try {
    return run();
  } catch {
    return null;
  }
};

/** The domain input, its normal form, and the normal form of that normal form. Null when rejected. */
let domainInput: DomainInput | null = null;
let domain: string | null = null;
let domainAgain: string | null = null;

/** The scan target and the URL that the CLI sends for it. Null when rejected. */
let urlInput: UrlInput | null = null;
let url: string | null = null;

let idInput: IdInput | null = null;
let checkpointId: string | null = null;
let checkpointIdAgain: string | null = null;

/** A behavior has one input. The inputs do not depend on each other. */
const hasInput = (): boolean => domainInput !== null || urlInput !== null || idInput !== null;

/** A user gives a domain to `results`, `verify` or the SDK. */
export const giveDomain = (input: DomainInput): void => {
  if (hasInput()) return;
  domainInput = input;
  domain = attempt(() => validateDomain(input));
  domainAgain = domain === null ? null : attempt(() => validateDomain(domain ?? ""));
};

/** A user gives a scan target to `scan` or to `startScan` of the SDK. */
export const giveUrl = (input: UrlInput): void => {
  if (hasInput()) return;
  urlInput = input;
  url = attempt(() => validateUrl(input));
};

/** A user gives a checkpoint id to `explain`, `verify` or `results --checkpoint`. */
export const giveCheckpointId = (input: IdInput): void => {
  if (hasInput()) return;
  idInput = input;
  checkpointId = attempt(() => validateCheckpointId(input));
  checkpointIdAgain = checkpointId === null ? null : attempt(() => validateCheckpointId(checkpointId ?? ""));
};

const hostOf = (target: string): string | null => /^https?:\/\/([^/:]+)/.exec(target)?.[1]?.toLowerCase() ?? null;

/** CONTEXT.md: "Domains are automatically normalized (lowercase, no www, no trailing slash)". */
export const domainHasNoWww = (): boolean => domain === null || !domain.startsWith("www.");

export const domainIsLowercaseHost = (): boolean => domain === null || /^[a-z0-9.-]+$/.test(domain);

/** A normal form does not change when the validator reads it again. */
export const domainIsNormalForm = (): boolean => domain === null || domainAgain === domain;

/** CONTEXT.md: "URLs without a protocol are assumed to be https://". */
export const urlAcceptsBareDomain = (): boolean =>
  urlInput === null || !BARE_DOMAINS.includes(urlInput) || url === `https://${urlInput}/`;

/** The URL that the CLI sends names the host that the user gave. */
export const urlKeepsTheHost = (): boolean =>
  urlInput === null || url === null || hostOf(url) === TARGET_HOSTS[urlInput];

export const checkpointIdIsNormalForm = (): boolean => checkpointId === null || checkpointIdAgain === checkpointId;

export const reachesADomain = (): boolean => domain !== "example.com";
export const reachesAUrl = (): boolean => url !== "https://httpbin.org/";
export const reachesACheckpointId = (): boolean => checkpointId !== "ia.robots-txt";
