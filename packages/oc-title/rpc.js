import { Rpc } from "@opencode/plugin/rpc";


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

export const LifecycleRpc = Rpc.define({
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
