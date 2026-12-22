import { once } from "node:events";
import { closeSync, openSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { ValidationError, validateManagementToken, validateUuid } from "./validate.js";
import type { MonitoringAccess } from "./monitoring-api.js";

/** The names are the names in the CI documentation of isagentready.com. */
export const SITE_VARIABLE = "ISAGENTREADY_SITE_ID";
export const TOKEN_VARIABLE = "ISAGENTREADY_TOKEN";

export interface AccessOptions {
  site?: string;
  tokenStdin?: boolean;
}

type Environment = Record<string, string | undefined>;

/** Reads all of stdin. A terminal has no end of input, so it is an error. */
export const readStdin = async (): Promise<string> => {
  if (process.stdin.isTTY) throw new ValidationError("There is no input on stdin. Send the value through a pipe or a file.");
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += String(chunk);
  return text;
};

/** The site ID of the option, or of the environment. */
export const resolveSiteId = (options: AccessOptions, env: Environment = process.env): string => {
  const siteId = options.site ?? env[SITE_VARIABLE];
  if (!siteId) throw new ValidationError(`No site ID. Use --site <id> or set ${SITE_VARIABLE}.`);
  return validateUuid(siteId, "site ID");
};

/** The management token of stdin with --token-stdin, or of the environment. No option takes the token itself. */
export const resolveToken = async (
  options: AccessOptions,
  env: Environment = process.env,
  stdin: () => Promise<string> = readStdin
): Promise<string> => {
  const token = (options.tokenStdin ? await stdin() : (env[TOKEN_VARIABLE] ?? "")).trim();
  if (token) return validateManagementToken(token);
  throw new ValidationError(
    options.tokenStdin
      ? "No management token on stdin."
      : `No management token. Set ${TOKEN_VARIABLE}, or send the token to stdin with --token-stdin.`
  );
};

export const resolveAccess = async (
  options: AccessOptions,
  env: Environment = process.env,
  stdin: () => Promise<string> = readStdin
): Promise<MonitoringAccess> => ({ siteId: resolveSiteId(options, env), token: await resolveToken(options, env, stdin) });

export interface SecretFile {
  write: (secret: string) => void;
  /** Removes the file. Use it when there is no secret to write. */
  discard: () => void;
}

/**
 * Makes a new file that only its owner can read. Call it before the request that creates
 * the secret: the server shows a secret one time, so a bad path must fail first.
 */
export const reserveSecretFile = (path: string): SecretFile => {
  let descriptor: number;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch (error) {
    const exists = error instanceof Error && "code" in error && error.code === "EEXIST";
    throw new ValidationError(
      exists ? `The file ${path} exists. Use a new path.` : `Cannot create the file ${path}. Check the path.`
    );
  }
  return {
    write: (secret) => {
      try {
        // This writes all bytes or fails. One low-level write can stop after a part of them.
        writeFileSync(descriptor, `${secret}\n`);
        closeSync(descriptor);
      } catch {
        throw new Error(`Cannot write the secret to ${path}. The secret is lost, because the server shows it one time.`);
      }
    },
    discard: () => {
      closeSync(descriptor);
      rmSync(path, { force: true });
    },
  };
};

export interface Terminal {
  interactive: boolean;
  ask: (question: string) => Promise<string>;
}

/** The question goes to stderr, so stdout holds only the result. */
export const processTerminal = (): Terminal => ({
  interactive: Boolean(process.stdin.isTTY && process.stderr.isTTY),
  ask: async (question) => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try {
      // The end of the input closes the prompt without a reply. That is not a yes.
      const closed = once(prompt, "close").then(() => "");
      return await Promise.race([prompt.question(question), closed]);
    } finally {
      prompt.close();
    }
  },
});

const NOT_CONFIRMED = "Nothing changed: add --yes to confirm this without a terminal.";

/** Stops a change that nobody can confirm. Call it before a read of stdin, which can wait without an end. */
export const requireConfirmation = (options: { yes?: boolean }, terminal: Terminal = processTerminal()): void => {
  if (!options.yes && !terminal.interactive) throw new ValidationError(NOT_CONFIRMED);
};

/** Stops a change that nobody confirmed. */
export const confirmChange = async (
  change: string,
  options: { yes?: boolean },
  terminal: Terminal = processTerminal()
): Promise<void> => {
  if (options.yes) return;
  if (!terminal.interactive) {
    throw new ValidationError(`${change} ${NOT_CONFIRMED}`);
  }
  const reply = (await terminal.ask(`\n  ${change}\n  Continue? [y/N] `)).trim().toLowerCase();
  if (reply !== "y" && reply !== "yes") throw new ValidationError("Not confirmed. Nothing changed.");
};
