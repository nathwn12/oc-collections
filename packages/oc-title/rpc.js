// The lifecycle-prefix RPC: a non-conversation channel owned by oc-title.

export const LIFECYCLE_RPC_ID = "oc-title";
export const LIFECYCLE_METHOD = "stampLifecycle";

const sessionSchema = { type: "string", minLength: 1 };
const stateSchema = { type: "string", enum: ["closed"] };
const sessionOnly = {
  type: "object",
  properties: { session: sessionSchema },
  required: ["session"],
  additionalProperties: false,
};

// defineRpc: the host helper's only runtime behaviour is this reserved name guard.
export function defineRpc(definition) {
  for (const method of Object.values(definition.methods || {})) {
    for (const name of Object.keys(method.errors || {})) {
      if (name.startsWith("rpc.")) throw new Error('RPC error names starting with "rpc." are reserved: ' + name);
    }
  }
  return definition;
}

export const LifecycleRpc = defineRpc({
  id: LIFECYCLE_RPC_ID,
  methods: {
    [LIFECYCLE_METHOD]: {
      input: {
        type: "object",
        properties: { session: sessionSchema, state: stateSchema },
        required: ["session", "state"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          sessionID: { type: "string" },
          state: stateSchema,
          prefixOwner: { type: "string" },
        },
        required: ["ok", "sessionID", "state", "prefixOwner"],
        additionalProperties: false,
      },
      errors: {
        forbidden: sessionOnly,
        invalid_state: sessionOnly,
        no_record: sessionOnly,
        no_title: sessionOnly,
        not_stamped: sessionOnly,
        closed_is_final: sessionOnly,
        child_prefix: sessionOnly,
        failed: sessionOnly,
      },
    },
  },
  events: {},
});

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
      const caller = callerSessionID(context);
      if (caller && caller !== id) return fail("forbidden", "caller session does not match target session");
      if (!caller && state !== "closed") return fail("forbidden", "caller session does not match target session");
      if (state !== "closed") return fail("invalid_state", "only closing a title is accepted");
      const outcome = await writer.stamp(id, state);
      if (outcome !== "stamped" && outcome !== "unchanged") return fail(ERROR_FOR[outcome] || "failed", "lifecycle stamp not applied: " + outcome);
      return { ok: true, sessionID: id, state, prefixOwner: "oc-title" };
    },
  };
}
