import { z } from "zod";
import { defineTool } from "@kalantra/tantra-contracts";
import { blocking, ref } from "../common";

const input = z.object({
  transaction: ref("a previous Tantra change (X handle)"),
});

export const undoTantraTransaction = defineTool({
  name: "history.undo_tantra_transaction",
  version: "1.0.0",
  owner: "editor",
  category: "history",
  summary: "Undo one of Tantra's previous changes as a whole.",
  whenToUse:
    "'Undo that', 'revert what you just did'. Only the most recent change can be undone if later edits depend on it.",
  actionClass: "reversible_edit",
  input,
  refs: { transaction: "transaction" },
  preconditions(i, { snapshot }) {
    const record = snapshot.recentActions.find((a) => a.txId === i.transaction);
    if (!record) return [blocking("TRANSACTION_NOT_FOUND", `No change ${i.transaction} in recent history.`)];
    if (record.origin !== "tantra")
      return [blocking("NOT_TANTRA_CHANGE", "Tantra only undoes its own changes; use Ctrl+Z for yours.")];
    return [];
  },
  binding: { kind: "undo", transaction: (i) => i.transaction },
  describeEffect(i, { snapshot }) {
    const record = snapshot.recentActions.find((a) => a.txId === i.transaction);
    // The editor's label is "Tantra: <goal>"; the user reads the goal.
    const what = (record?.label ?? i.transaction).replace(/^Tantra:\s*/, "").replace(/[.\s]+$/, "");
    return `Undo "${what}".`;
  },
  // Verified by the executor: the project must match its state before that transaction.
  examples: [{ request: "Undo what you just did.", input: { transaction: "X1" } }],
});
