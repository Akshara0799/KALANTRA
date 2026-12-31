/**
 * Untrusted text in prompts (KAL-ADD-1291/1292): clip labels, asset names,
 * transcripts, provider and editor error messages, read-tool results.
 *
 * Every such value reaches the model JSON-quoted (so it cannot start a new line
 * that looks like a speaker or a rule) with <, > and & escaped (so it cannot
 * open or close a tag such as </project_data>), plus the invisible bidi
 * controls that can reorder text. The result is still valid JSON.
 */

const UNSAFE = /[<>&\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const escapeUnsafe = (json: string) =>
  json.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** One untrusted string, as a quoted JSON string literal. */
export function quoteUntrusted(text: string): string {
  return escapeUnsafe(JSON.stringify(text));
}

/** Any JSON value built from untrusted data. */
export function jsonUntrusted(value: unknown): string {
  return escapeUnsafe(JSON.stringify(value, null, 1) ?? "null");
}

/**
 * One of Tantra's earlier replies, as it goes back to the model in the history.
 * Replies quote clip labels, asset names and error text, so they are fenced like
 * data: the text stays readable, but <, > and & are escaped so nothing inside can
 * close the fence or open another.
 */
export function earlierReply(text: string): string {
  return `<earlier_reply>\n${text.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}\n</earlier_reply>`;
}

/** Fences a block of data; tag names are fixed by Tantra, never taken from content. */
export function dataBlock(tag: "tool_results" | "previous_attempt" | "plan_issues", body: string): string {
  return `<${tag}>\n${body}\n</${tag}>`;
}
