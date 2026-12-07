import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { compareHealth, healthKey, healthSnapshotSchema, STALE_MS, type HealthSnapshot, type ModelHealth } from "./health";

export const pickerChoiceSchema = z.object({
  provider: z.string(),
  model: z.string(),
  historyModel: z.string(),
  label: z.string(),
  connection: z.string(),
  agent: z.string(),
});
export type PickerChoice = z.infer<typeof pickerChoiceSchema>;
export const modelPickerRpc = defineRpc({
  name: "manager.model-picker",
  input: z.object({}),
  output: z.object({ choices: z.array(pickerChoiceSchema), health: healthSnapshotSchema }),
});

/** Failures affect rank, never membership. An existing session keeps its provider. */
export function rankedChoices(choices: readonly PickerChoice[], health: HealthSnapshot | undefined,
  provider: string | null, query: string, now = Date.now()) {
  const rows = new Map((health?.available ? health.rows : []).map((row) => [healthKey(row.provider, row.model), row]));
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return choices.filter((choice) => {
    if (provider !== null && choice.provider !== provider) return false;
    const text = `${choice.model} ${choice.historyModel} ${choice.label} ${choice.connection} ${choice.agent}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  }).map((choice) => ({ choice, health: rows.get(healthKey(choice.provider, choice.historyModel)) }))
    .sort((a, b) => compareHealth(a.health, b.health, now));
}

export function pickerOutcome(row?: ModelHealth, now = Date.now()): "unknown" | "stale" | "success" | "failed" {
  const last = row?.samples.findLast((s) => s.outcome === "completed" || s.outcome === "failed");
  if (!last) return "unknown";
  if (now - last.at > STALE_MS) return "stale";
  return last.outcome === "completed" ? "success" : "failed";
}

interface SelectionTarget {
  readonly context: "agent" | "draft" | "new-workspace";
  readonly agent: { readonly provider: string | null; readonly model: string | null };
  setProvider(provider: string): Promise<void>;
  setModel(model: string): Promise<void>;
}

/** Only called by a deliberate click. Never edits the maintained list or sends a prompt. */
export async function selectPickerChoice(composer: SelectionTarget, choice: PickerChoice) {
  if (composer.context === "agent" && composer.agent.provider !== choice.provider)
    throw new Error("An existing conversation keeps its provider.");
  const previous = { ...composer.agent };
  if (previous.provider === choice.provider) {
    if (previous.model !== choice.model) await composer.setModel(choice.model);
    return;
  }
  await composer.setProvider(choice.provider);
  try {
    // setProvider resets the model. Even an identical ID must be applied again.
    await composer.setModel(choice.model);
  } catch (error) {
    if (previous.provider) {
      try {
        await composer.setProvider(previous.provider);
        if (previous.model) await composer.setModel(previous.model);
      } catch { /* The host still exposes the actual current choice; report the original error. */ }
    }
    throw error;
  }
}
