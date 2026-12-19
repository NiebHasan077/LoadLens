// Tests and evaluation fixtures write Coach answers in the readable branch
// form (CoachModelOutput). The model answers in the envelope form that
// COACH_MODEL_OUTPUT_SCHEMA describes, and the Coach route accepts nothing
// else. This writes a branch as the envelope. It keeps every key it does not
// know, and every value as written, so a malformed fixture stays malformed.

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
  const { type, message, citedFactIds, operation, itemKind, targetId, changes, ...extra } = output;
  return {
    ...extra,
    type,
    message,
    citedFactIds: citedFactIds ?? [],
    operation: operation ?? "none",
    itemKind: itemKind ?? "none",
    targetId: targetId === null || targetId === undefined ? "none" : targetId,
    changes: changes === undefined ? [] : changeList(changes),
  };
}
