/**
 * Rule 5: Tantra never says it made an edit unless one was committed. Replies
 * the model writes itself (answers, refusals, chat) are checked for such claims;
 * the deterministic reports ("Done: …") are built from the execution instead.
 */

const EDIT_VERBS =
  "trimmed|cut|deleted|removed|moved|added|placed|inserted|split|generated|created|applied|muted|lowered|raised|changed|set|faded|cleaned|transcribed|replaced|shortened|extended|swapped";

const FIRST_PERSON = new RegExp(
  `\\bi(?:'ve|’ve| have| just)\\s+(?:now\\s+|also\\s+)?(?:${EDIT_VERBS})\\b`,
  "i",
);
const PASSIVE = new RegExp(`\\b(?:has|have)\\s+been\\s+(?:${EDIT_VERBS})\\b`, "i");

/**
 * True for a claim that an edit was made: "I've trimmed the clip", "I have added
 * music", "the intro has been removed". Negations ("I haven't changed anything",
 * "has not been removed") do not match.
 */
export function claimsEdit(text: string): boolean {
  return FIRST_PERSON.test(text) || PASSIVE.test(text);
}

/** Said instead of a model reply that claims an edit nobody made. */
export const NO_CHANGE_MADE =
  "I didn't change the project in this turn. If you want this change, ask me again and I'll show you the plan first.";
