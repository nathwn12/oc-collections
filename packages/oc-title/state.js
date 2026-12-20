import { isClosedTitle } from "./title.js";
export const BUSY_STALE_MS = 5 * 60 * 1000;
export const STALE_BUSY_MS = BUSY_STALE_MS;
export const SESSION_EVENT_TYPES = [
  "session.created",
  "session.agent.selected",
  "session.model.selected",
  "session.moved",
  "session.renamed",
  "session.metadata.updated",
  "session.permissions",
  "session.viewed",
  "session.archived",
  "session.unarchived",
  "session.usage.updated",
  "session.deleted",
  "session.forked",
  "session.inbox.delivered",
  "session.inbox.enqueued",
  "session.inbox.cancelled",
  "session.inbox.delivery.changed",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.instructions.updated",
  "session.synthetic",
  "session.skill.activated",
  "session.shell.started",
  "session.shell.ended",
  "session.step.started",
  "session.step.first-token",
  "session.step.streamed",
  "session.step.ended",
  "session.step.failed",
  "session.text.started",
  "session.text.delta",
  "session.text.ended",
  "session.reasoning.started",
  "session.reasoning.delta",
  "session.reasoning.ended",
  "session.tool.input.started",
  "session.tool.input.delta",
  "session.tool.input.ended",
  "session.tool.called",
  "session.tool.progress",
  "session.tool.success",
  "session.tool.failed",
  "session.retry.scheduled",
  "session.compaction.started",
  "session.compaction.delta",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.revert.staged",
  "session.revert.cleared",
  "session.revert.committed",
  "session.status",
  "session.idle",
];
export const STATE_FOR = {
  "session.created": "active",
  "session.execution.started": "active",
  "session.execution.succeeded": "parked",
  "session.execution.failed": "parked",
  "session.execution.interrupted": "parked",
  "session.idle": "parked",
  "session.unarchived": "parked",
  "session.archived": "closed",
};
export function sessionIDOf(event) {
  const d = event?.data ?? {};
  const id = d.sessionID ?? d.info?.id ?? event?.durable?.aggregateID;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}
export function seqOf(event) {
  const seq = event?.durable?.seq;
  return typeof seq === "number" ? seq : undefined;
}
export function isChild(record) {
  return Boolean(record?.parentID || record?.parent_id || (typeof record?.parentId === "string" && record.parentId.length > 0));
}
export function isArchived(record) {
  return record?.archived === true || Boolean(record?.time?.archived);
}
export function isClosedRecord(record) {
  if (!record || typeof record !== "object") return false;
  const meta = record.metadata && typeof record.metadata === "object" ? record.metadata["oc-title"] : undefined;
  return isArchived(record) || Boolean(meta && typeof meta === "object" && meta.state === "closed") || isClosedTitle(record.title);
}
export function outcomeOf(record) {
  return record?.outcome === "failed" || record?.outcome === "interrupted" ? record.outcome : undefined;
}
export function deriveState(record, now = Date.now()) {
  if (isArchived(record)) return "closed";
  if (isClosedRecord(record)) return "closed";
  const busy = record?.time?.busy;
  const idle = record?.time?.idle;
  if (typeof busy === "number") {
    if (typeof idle === "number" && idle >= busy) return "parked";
    if (typeof now === "number" && Number.isFinite(now) && now - busy > BUSY_STALE_MS) return "parked";
    return "active";
  }
  return "parked";
}
