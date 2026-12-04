// Pure event and record helpers: map lifecycle events to states and read record fields.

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

export const STATE_FOR = { // The seven lifecycle events and their target states.
  "session.created": "active",
  "session.execution.started": "active",
  "session.execution.succeeded": "parked",
  "session.execution.failed": "parked",
  "session.execution.interrupted": "parked",
  "session.idle": "parked",
  "session.archived": "closed",
};

// sessionIDOf: pull a usable session id from an event, tolerating wrapped shapes.
export function sessionIDOf(event) {
  const d = event?.data ?? {};
  const id = d.sessionID ?? d.info?.id ?? event?.durable?.aggregateID;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

// seqOf: read a durable sequence number only when it is a number.
export function seqOf(event) {
  const seq = event?.durable?.seq;
  return typeof seq === "number" ? seq : undefined;
}

// isChild: detect a child session so it gets a body-only title and no archived guard.
export function isChild(record) {
  return Boolean(record?.parentID || record?.parent_id);
}

// isArchived: detect archived sessions so a closed state stays final.
export function isArchived(record) {
  return record?.archived === true || Boolean(record?.time?.archived);
}

// deriveState: infer a state from a record when no mapped event was seen.
// time.busy and time.idle are epoch timestamps, not flags, so a stale busy is
// only busy while it is later than the last idle. outcome records how the last
// run ended and is set on every session that ever ran, so it never means closed:
// only an archived record is closed.
export function deriveState(record) {
  if (isArchived(record)) return "closed";
  const busy = record?.time?.busy;
  const idle = record?.time?.idle;
  if (typeof busy === "number" && typeof idle === "number") return busy > idle ? "active" : "parked";
  if (typeof busy === "number") return "active";
  return "parked";
}
