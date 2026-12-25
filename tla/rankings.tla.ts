// Model of `isagentready rankings --page-all`.
// `pageAll` below is a transcription of the `--page-all` loop in src/index.ts,
// because that file starts the CLI when it loads. `getRankings` is the code under test in src/api.ts.
// The model has two servers. "live" has the size and the quota of the public API and answers at once.
// "small" has three sites and answers when `serve` runs, so a new scan can change the order between two pages.
import { respond } from "./host.js";
import type { ResponseLike } from "./host.js";
import { getRankings } from "../src/api.js";
import { EXIT } from "../src/checkpoints.js";

/** `total` in GET /api/v1/rankings on 2026-12-24. */
const LIVE_SITES = 4675;
/** CONTEXT.md: "100 requests per IP per hour". The header `ratelimit-limit` of the API gives the same number. */
const HOURLY_QUOTA = 100;
/** The page sizes in src/index.ts. */
const DEFAULT_PER_PAGE = 25;
const MAX_PER_PAGE = 100;

type Site = "a" | "b" | "c";

let server: "live" | "small" | null = null;
/** The sites of the small server, highest score first. */
let ranking: Site[] = ["a", "b", "c"];
let newScans = 0;
/** The number of requests in this hour. */
let requests = 0;
/** The number of lines that the command printed. */
let printed = 0;
/** The domains that the command printed for the small server. */
let domains: string[] = [];
/** The query of the request that waits for the small server. */
let query: string | null = null;
let answerRequest: ((response: ResponseLike) => void) | null = null;
/** Null while the command runs. */
let exitCode: number | null = null;

const numberIn = (text: string, key: string): number => Number(new RegExp(`[?&]${key}=(\\d+)`).exec(text)?.[1] ?? 0);

const pageOf = (total: number, text: string, entries: (from: number, count: number) => object[]): object => {
  const page = numberIn(text, "page");
  const perPage = numberIn(text, "per_page");
  const from = (page - 1) * perPage;
  return {
    entries: entries(from, Math.max(0, Math.min(perPage, total - from))),
    total,
    page,
    per_page: perPage,
    total_pages: Math.ceil(total / perPage),
  };
};

const liveAnswer = (text: string): ResponseLike =>
  requests > HOURLY_QUOTA
    ? respond(429, { error: "Rate limit exceeded" }, "1800")
    : respond(200, pageOf(LIVE_SITES, text, (_from, count) => Array.from({ length: count }, () => ({ domain: "site" }))));

const smallAnswer = (text: string): ResponseLike =>
  respond(200, pageOf(ranking.length, text, (from, count) => ranking.slice(from, from + count).map((domain) => ({ domain }))));

(globalThis as Record<string, unknown>).fetch = (url: string): Promise<ResponseLike> => {
  requests += 1;
  if (server === "live") return Promise.resolve(liveAnswer(url));
  return new Promise((resolve) => {
    query = url.slice(url.indexOf("?"));
    answerRequest = resolve;
  });
};

const print = (domain: string): void => {
  printed += 1;
  if (server === "small") domains = [...domains, domain];
};

const pageAll = async (options: { pageAll: boolean; perPage?: string }): Promise<void> => {
  const defaultPerPage = options.pageAll ? MAX_PER_PAGE : DEFAULT_PER_PAGE;
  const perPage = Math.min(parseInt(options.perPage ?? "", 10) || defaultPerPage, MAX_PER_PAGE);
  let page = 1;
  let totalPages = 1;

  do {
    const result = await getRankings({ page, per_page: perPage });

    totalPages = result.total_pages;

    for (const entry of result.entries) print(entry.domain);

    page++;
  } while (page <= totalPages);
};

const run = (kind: "live" | "small", perPage?: string): void => {
  if (server !== null) return;
  server = kind;
  pageAll({ pageAll: true, perPage }).then(
    () => {
      exitCode = EXIT.SUCCESS;
    },
    () => {
      exitCode = EXIT.ERROR;
    }
  );
};

/** A user runs `isagentready rankings --page-all`, with or without `--per-page 100`, with a full quota. */
export const streamLive = (perPage: "default" | "100"): void => run("live", perPage === "default" ? undefined : perPage);

/** A user runs `isagentready rankings --page-all --per-page 2` on the small server. */
export const streamSmall = (): void => run("small", "2");

/** The small server handles the request that waits, with the order at this moment. */
export const serve = (): void => {
  if (query === null || answerRequest === null) return;
  const text = query;
  const answer = answerRequest;
  query = null;
  answerRequest = null;
  answer(smallAnswer(text));
};

/** A new scan gives one site the highest score. */
export const completeNewScan = (site: Site): void => {
  if (server !== "small" || exitCode !== null || newScans === 1) return;
  newScans += 1;
  ranking = [site, ...ranking.filter((other) => other !== site)];
};

/** README: "Stream all ranked websites as newline-delimited JSON". One command with a full quota must do that. */
export const streamsAllSitesInOneHour = (): boolean => server !== "live" || exitCode === null || (exitCode === EXIT.SUCCESS && printed === LIVE_SITES);

const hasEachSiteOnce = (): boolean => domains.length === 3 && ["a", "b", "c"].every((site) => domains.includes(site));

/** CONTEXT.md: "Use `--page-all` for complete rankings data". The output has each site one time. */
export const givesEachSiteOnce = (): boolean => server !== "small" || exitCode !== EXIT.SUCCESS || newScans > 0 || hasEachSiteOnce();

/** The command stops after the last page. */
export const sendsNoRequestAfterTheLastPage = (): boolean => server !== "small" || requests <= 2;

/** A scan that completes between two pages moves a site to another page. Only the server can prevent this. */
export const knownScanBetweenTwoPagesRepeatsASite = (): boolean =>
  server !== "small" || exitCode !== EXIT.SUCCESS || newScans === 0 || hasEachSiteOnce();

export const reachesTheLastLivePage = (): boolean => !(server === "live" && exitCode === EXIT.SUCCESS);
