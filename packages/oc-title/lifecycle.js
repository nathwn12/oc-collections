import { LIFECYCLE_METHOD } from "./rpc.js";

const ERROR_FOR = {
  "no record": "no_record",
  "no title": "no_title",
  "not stamped": "not_stamped",
  "unknown state": "invalid_state",
  "closed is final": "closed_is_final",
  "child has no lifecycle prefix": "child_prefix",
  failed: "failed",
};

export function callerSessionID(context) {
  if (!context || typeof context !== "object") return null;
  const candidates = [
    context.sessionID,
    context.session && context.session.id,
    context.caller && context.caller.sessionID,
    context.caller && context.caller.session && context.caller.session.id,
    context.location && context.location.sessionID,
    context.location && context.location.session && context.location.session.id,
  ];
  for (const value of candidates) if (typeof value === "string" && value) return value;
  return null;
}

export function makeLifecycleHandler(writer) {
  return {
    async [LIFECYCLE_METHOD](input, context) {
      const args = input && typeof input === "object" ? input : {};
      const id = typeof args.session === "string" && args.session ? args.session : "";
      const state = args.state;
      const fail = (type, message) => (typeof context?.error === "function"
        ? context.error(type, message, { session: id })
        : { type, message, data: { session: id } });
      if (!id) return fail("no_record", "no session id");
      if (state !== "closed") return fail("invalid_state", "only closing a title is accepted");
      const outcome = await writer.stamp(id, state);
      if (outcome !== "stamped" && outcome !== "unchanged") return fail(ERROR_FOR[outcome] || "failed", "lifecycle stamp not applied: " + outcome);
      return { ok: true, sessionID: id, state, prefixOwner: "oc-title" };
    },
  };
}
