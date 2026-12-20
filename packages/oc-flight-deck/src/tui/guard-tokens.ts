
import { asRecord } from "./coerce.js";
import { formatCount } from "./format.js";

function asGuardCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (Array.isArray(value)) return value.length;
  return undefined;
}

function guardCountOrZero(...candidates: readonly unknown[]): number {
  for (const candidate of candidates) {
    const count = asGuardCount(candidate);
    if (count !== undefined) return count;
  }
  return 0;
}

export function guardToken(value: unknown): string | undefined {
  try {
    const top = asRecord(value);
    if (top === undefined) return undefined;

  const air = asRecord(top.airworthiness);
  const war = asRecord(top.warden);
  const plan = asRecord(top.flightPlan);

  const airUsable = air !== undefined && (air.available === true || air.available === false);
  const warUsable = war !== undefined && (war.available === true || war.available === false);
  const planUsable = plan !== undefined && (plan.available === true || plan.available === false);
  if (!airUsable && !warUsable && !planUsable) return undefined;

  if ((airUsable && air.available === false) || (warUsable && war.available === false) || (planUsable && plan.available === false)) {
    return "unknown";
  }

  const breaches = warUsable ? guardCountOrZero(war.breaches) : 0;
  const orphans = warUsable ? guardCountOrZero(war.orphans) : 0;
  const findings = airUsable ? guardCountOrZero(air.findings, air.counts) : 0;

  if (breaches > 0) return `${formatCount(breaches)} breach`;
  if (orphans > 0) return `${formatCount(orphans)} orphan`;
  if (findings > 0) return `${formatCount(findings)} finding`;
  return "ok";
  } catch {
    return undefined;
  }
}
