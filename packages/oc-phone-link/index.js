import { Plugin } from "@opencode/plugin";
import { startBeacon } from "./beacon.mjs";

const validPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;

function portFrom(ctx) {
  const raw = ctx && ctx.options && (ctx.options.port ?? ctx.options.upstreamPort);
  if (validPort(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "" && validPort(Number(raw))) return Number(raw);
  return 0;
}

export default Plugin.define({
  id: "oc-phone-link",
  setup(ctx) {
    let stop = null;
    try {
      const port = portFrom(ctx);
      stop = startBeacon(port ? { port } : {}) || null;
    } catch (e) {
      console.error("oc-phone-link: beacon failed to start:", e?.message || e);
      stop = null;
    }
    return () => {
      if (stop) { stop(); stop = null; }
    };
  },
});
