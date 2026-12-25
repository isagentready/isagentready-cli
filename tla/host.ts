// Stand-ins for the host APIs that TLA-ts leaves out of its JavaScript model.
// They hold no project logic. Each model imports this file before the project code,
// because src/api.ts calls `new URL` when the module loads.

/**
 * Accepts an absolute http or https URL. Throws a TypeError for any other text, as the host does.
 * As in the host, a port can be empty: `https://HTTPS://example.com` has the host `https`.
 */
class UrlStandIn {
  protocol: string;
  username = "";
  password = "";
  search = "";
  hash = "";
  pathname: string;
  origin: string;

  constructor(input: string) {
    const match = /^(https?:)\/\/([a-z0-9.-]+)(?::(\d*))?(\/[^\s?#]*)?$/i.exec(input);
    if (!match) throw new TypeError(`Invalid URL: ${input}`);
    this.protocol = (match[1] ?? "").toLowerCase();
    this.origin = `${this.protocol}//${(match[2] ?? "").toLowerCase()}${match[3] ? `:${match[3]}` : ""}`;
    this.pathname = match[4] ?? "/";
  }

  toString(): string {
    return `${this.origin}${this.pathname}`;
  }
}

class SearchParamsStandIn {
  entries: [string, string][] = [];

  set(key: string, value: string): void {
    this.entries = [...this.entries.filter((entry) => entry[0] !== key), [key, value]];
  }

  toString(): string {
    return this.entries.map((entry) => `${entry[0]}=${entry[1]}`).join("&");
  }
}

class AbortSignalStandIn {
  aborted = false;
  listeners: (() => void)[] = [];

  addEventListener(_type: string, listener: () => void): void {
    this.listeners = [...this.listeners, listener];
  }

  removeEventListener(_type: string, listener: () => void): void {
    this.listeners = this.listeners.filter((known) => known !== listener);
  }
}

class AbortControllerStandIn {
  signal = new AbortSignalStandIn();

  abort(): void {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    for (const listener of this.signal.listeners) listener();
  }
}

const host = globalThis as Record<string, unknown>;
host.URL = UrlStandIn;
host.URLSearchParams = SearchParamsStandIn;
host.AbortController = AbortControllerStandIn;

/** The part of an abort signal that the models read. */
export interface SignalLike {
  aborted: boolean;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

/** The part of a fetch response that src/api.ts reads. */
export interface ResponseLike {
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  json: () => Promise<unknown>;
}

/** Builds the answer of the modeled server. */
export const respond = (status: number, body: unknown, retryAfter: string | null = null): ResponseLike => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name: string): string | null => (name.toLowerCase() === "retry-after" ? retryAfter : null) },
  json: async (): Promise<unknown> => body,
});
