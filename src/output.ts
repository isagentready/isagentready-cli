export type OutputFormat = "json" | "text";

export const resolveOutputFormat = (options: {
  json?: boolean;
  output?: string;
}): OutputFormat => {
  if (options.json) return "json";
  if (options.output === "json") return "json";
  if (options.output === "text") return "text";

  const envFormat = process.env["OUTPUT_FORMAT"];
  if (envFormat === "json") return "json";

  if (!process.stdout.isTTY) return "json";

  return "text";
};

export const isJsonMode = (options: { json?: boolean; output?: string }): boolean =>
  resolveOutputFormat(options) === "json";

/** The C0 and C1 control characters and DEL, without the tab and the line feed. */
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

export const printable = (text: string): string => text.replace(CONTROL_CHARS, "");

/**
 * Removes the control characters from each text of a server answer. An answer can hold
 * text of the scanned page, and an escape sequence in it could change the terminal.
 */
export const printableData = <T>(value: T): T => {
  const clean = (item: unknown): unknown => {
    if (typeof item === "string") return printable(item);
    if (Array.isArray(item)) return item.map(clean);
    if (!isPlainObject(item)) return item;
    return Object.fromEntries(Object.entries(item).map(([key, child]) => [printable(key), clean(child)]));
  };
  return clean(value) as T;
};

/** A node is `true` when the full value is kept, or a map of child keys. */
type MaskTree = true | Map<string, MaskTree>;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const addPath = (tree: Map<string, MaskTree>, segments: string[]): void => {
  const [head, ...rest] = segments;
  if (!head || UNSAFE_KEYS.has(head)) return;

  const current = tree.get(head);
  if (current === true) return;
  if (rest.length === 0) {
    tree.set(head, true);
    return;
  }

  const child = current ?? new Map<string, MaskTree>();
  tree.set(head, child);
  addPath(child, rest);
};

const buildMaskTree = (fields: string): Map<string, MaskTree> => {
  const tree = new Map<string, MaskTree>();
  for (const field of fields.split(",")) {
    addPath(tree, field.trim().split(".").map((segment) => segment.trim()));
  }
  return tree;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Keeps the listed fields of an object. An object without these fields gives an empty object, and null stays null.
 * A value that cannot have fields, such as a text, gives undefined. A list leaves out each element that gives
 * undefined. When no element stays, the list gives undefined too: an empty list says that there are no elements.
 */
const project = (value: unknown, tree: MaskTree): unknown => {
  if (tree === true) return value;
  if (value === null) return null;
  if (Array.isArray(value)) {
    const matches = value.map((item) => project(item, tree)).filter((item) => item !== undefined);
    return matches.length === 0 && value.length > 0 ? undefined : matches;
  }
  if (!isPlainObject(value)) return undefined;

  const result: Record<string, unknown> = {};
  for (const [key, subtree] of tree) {
    if (!Object.hasOwn(value, key)) continue;
    const projected = project(value[key], subtree);
    if (projected !== undefined) result[key] = projected;
  }
  return result;
};

/**
 * Keeps only the listed fields. A field can be a dot path such as
 * `categories.checkpoints.status`. A path step into an array applies the
 * rest of the path to each element.
 */
export const applyFieldMask = (data: unknown, fields?: string): unknown => {
  if (!fields) return data;
  return project(data, buildMaskTree(fields)) ?? {};
};
