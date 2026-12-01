/**
 * Account balance: how many Reoon credits are left and whether the key is
 * active. The check is free (it does not use credits) and verifies no email.
 */

import {
  REOON_API_BASE,
  requestReoon,
  unexpectedReply,
  type CallMessages,
  type Failure,
} from "./reoon.ts";

export const BALANCE_ENDPOINT = `${REOON_API_BASE}/check-account-balance/`;
/** A plain account lookup; it answers in well under a second. */
export const BALANCE_TIMEOUT_MS = 30_000;

export type BalanceResult = {
  /** Reoon's key status, normally "active"; "unrecognized" if malformed; null if Reoon did not send it. */
  api_status: string | null;
  remaining_daily_credits: number | null;
  remaining_instant_credits: number | null;
  /** Present only when the key is not reported as active. */
  note?: string;
};

export type BalanceOutcome = { ok: true; result: BalanceResult } | Failure;

const BALANCE_MESSAGES: CallMessages = {
  timeout: `Reoon did not answer the balance check within ${BALANCE_TIMEOUT_MS / 1000}s. No result. Balance checks are free; try again later.`,
  cancelled: "The balance check was cancelled before it finished. No result.",
  unexpected:
    "Reoon returned an unexpected reply to the balance check. No result. Balance checks are free; try again later.",
  retryHint: "Balance checks are free; try again later.",
};

const API_STATUS_RE = /^[a-z][a-z_]{0,31}$/;

/** A non-negative whole number of credits, or null. */
function credits(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return null;
  return Math.floor(value);
}

export function buildBalanceUrl(apiKey: string): string {
  const url = new URL(BALANCE_ENDPOINT);
  url.searchParams.set("key", apiKey);
  return url.toString();
}

/** Copies the documented fields out of Reoon's reply; null if it is not a balance reply. */
export function normalizeBalance(json: unknown): BalanceResult | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const raw = json as Record<string, unknown>;
  if (raw.status === "error") return null;

  const daily = credits(raw.remaining_daily_credits);
  const instant = credits(raw.remaining_instant_credits);
  const statusText =
    typeof raw.api_status === "string"
      ? raw.api_status.trim().toLowerCase()
      : "";
  if (!statusText && daily === null && instant === null) return null;

  const api_status = !statusText
    ? null
    : API_STATUS_RE.test(statusText)
      ? statusText
      : "unrecognized";
  const result: BalanceResult = {
    api_status,
    remaining_daily_credits: daily,
    remaining_instant_credits: instant,
  };
  if (api_status !== null && api_status !== "active")
    result.note =
      "Reoon does not report this API key as active, so verifications may be refused. Check the key in the Reoon dashboard.";
  return result;
}

/** Reads the account balance. Never throws and never retries. */
export async function checkBalance(
  apiKey: string,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<BalanceOutcome> {
  const reply = await requestReoon({
    url: buildBalanceUrl(apiKey),
    apiKey,
    timeoutMs: BALANCE_TIMEOUT_MS,
    messages: BALANCE_MESSAGES,
    ...options,
  });
  if (!reply.ok) return reply;
  const result = normalizeBalance(reply.json);
  if (result) return { ok: true, result };
  return unexpectedReply(
    reply.httpStatus,
    reply.json,
    apiKey,
    BALANCE_MESSAGES,
  );
}
