// Model of `--fields` and of the removal of control characters.
// The code under test is src/output.ts: applyFieldMask, printable and printableData.
import { applyFieldMask, printable, printableData } from "../src/output.js";

/** One server answer with each kind of value: text, null, an object, a list of objects, a list of texts. */
const DATA = {
  domain: "example.com",
  grade: null,
  outcome: { status: "scored", reason: null },
  categories: [
    { label: "Discovery", checkpoints: [{ id: "1.1", status: "pass" }] },
    { label: "Content", checkpoints: [] },
  ],
  legacy_ids: ["4.5", "4.6"],
};

type Fields =
  | "domain"
  | "grade"
  | "outcome.status"
  | "outcome.reason.code"
  | "categories.label"
  | "categories.checkpoints.status"
  | "domain,categories.checkpoints.id"
  | "outcome,outcome.status"
  | "outcome.status,outcome"
  | "legacy_ids"
  | "legacy_ids.name"
  | "domain.name"
  | "missing"
  | "__proto__.polluted"
  | " domain , outcome . status ";

/** Texts with terminal control characters. The tab and the line feed stay. */
type Dirty = "plain" | "\u001b[31mred" | "bell\u0007" | "csi\u009b2J" | "del\u007f" | "tab\tline\n";

let fields: Fields | null = null;
let masked: unknown = null;
let maskedAgain: unknown = null;
let dirty: Dirty | null = null;
let cleaned: unknown = null;

/** A behavior has one input. The inputs do not depend on each other. */
const hasInput = (): boolean => fields !== null || dirty !== null;

/** A user gives `--fields <list>`. */
export const mask = (list: Fields): void => {
  if (hasInput()) return;
  fields = list;
  masked = applyFieldMask(DATA, list);
  maskedAgain = applyFieldMask(masked, list);
};

/** The server sends a text of the scanned page, as a value and as a key. */
export const print = (text: Dirty): void => {
  if (hasInput()) return;
  dirty = text;
  cleaned = printableData({ [text]: [text, { note: text }], same: printable(text) });
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** If `part` holds only values of `whole`, each at the same place. */
const isPartOf = (part: unknown, whole: unknown): boolean => {
  if (Array.isArray(part)) return Array.isArray(whole) && part.length === whole.length && part.every((item, index) => isPartOf(item, whole[index]));
  if (isObject(part)) return isObject(whole) && Object.keys(part).every((key) => Object.hasOwn(whole, key) && isPartOf(part[key], whole[key]));
  return part === whole;
};

const texts = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  return isObject(value) ? Object.entries(value).flatMap(([key, child]) => [key, ...texts(child)]) : [];
};

/** src/output.ts, applyFieldMask: "Keeps only the listed fields." The output holds no value that the answer does not hold. */
export const maskGivesOnlyDataOfTheAnswer = (): boolean => fields === null || isPartOf(masked, DATA);

/** A second mask with the same list changes nothing. */
export const maskIsStable = (): boolean => fields === null || JSON.stringify(maskedAgain) === JSON.stringify(masked);

/** The output of a mask is always an object, also for a list that matches nothing. */
export const maskGivesAnObject = (): boolean => fields === null || isObject(masked);

/** src/output.ts, printableData: "Removes the control characters from each text of a server answer." */
export const noControlCharacterStays = (): boolean =>
  dirty === null || texts(cleaned).every((text) => !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text));

export const reachesANestedField = (): boolean =>
  !(fields === "categories.checkpoints.status" && JSON.stringify(masked) === '{"categories":[{"checkpoints":[{"status":"pass"}]},{"checkpoints":[]}]}');
export const reachesACleanedText = (): boolean => !(dirty === "\u001b[31mred" && texts(cleaned).includes("[31mred"));
export const reachesATextWithTabAndLine = (): boolean => !(dirty === "tab\tline\n" && texts(cleaned).includes("tab\tline\n"));
