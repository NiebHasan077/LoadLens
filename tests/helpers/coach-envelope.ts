// Tests and evaluation fixtures write Coach answers in the readable branch
// form (CoachModelOutput). The model answers in the envelope form that
// COACH_MODEL_OUTPUT_SCHEMA describes, and the Coach route accepts nothing
// else. This writes a branch as the envelope. It keeps every key it does not
// know and every value as written, so an extra key or a wrong value stays
// wrong. A key the branch leaves out gets the envelope's empty value ("none"
// or an empty list) and null changes are dropped, so a fixture that must lack
// a key, or carry a null, has to be written as an envelope instead.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function changeList(changes: unknown) {
  if (!isRecord(changes)) return changes;
  return Object.entries(changes)
    .filter(([, value]) => value !== null)
    .map(([field, value]) => ({ field, value }));
}

export function asCoachEnvelope(output: unknown): unknown {
  // An envelope already carries both of these; a branch never does.
  if (!isRecord(output) || ("citedFactIds" in output && "operation" in output)) return output;
  const { type, message, citedFactIds, citedItemIds, operation, itemKind, targetId, changes, ...extra } = output;
  return {
    ...extra,
    type,
    message,
    citedFactIds: citedFactIds ?? [],
    citedItemIds: citedItemIds ?? [],
    operation: operation ?? "none",
    itemKind: itemKind ?? "none",
    targetId: targetId === null || targetId === undefined ? "none" : targetId,
    changes: changes === undefined ? [] : changeList(changes),
  };
}
