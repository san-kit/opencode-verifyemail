import { Plugin } from "@opencode/plugin";
import { checkBalance } from "./balance.ts";
import {
  NotConnectedError,
  registerReoonIntegration,
  resolveReoonApiKey,
} from "./credentials.ts";
import {
  validateSingleEmail,
  verifyEmail,
  MAX_EMAIL_LENGTH,
} from "./verify.ts";

type ToolResult = { content: string };

function errorResult(message: string): ToolResult {
  return { content: JSON.stringify({ error: message }) };
}

export default Plugin.define({
  id: "opencode-verifyemail",
  async setup(ctx) {
    await registerReoonIntegration(ctx);

    /** The key, or a ready-made error result. Only our own message is shown; credential-store errors are not. */
    async function apiKeyOrError(): Promise<
      { ok: true; apiKey: string } | { ok: false; result: ToolResult }
    > {
      try {
        return { ok: true, apiKey: await resolveReoonApiKey(ctx) };
      } catch (error) {
        return {
          ok: false,
          result: errorResult(
            error instanceof NotConnectedError
              ? error.message
              : "Could not read the Reoon credential from OpenCode. Try /connect again. No request was made.",
          ),
        };
      }
    }

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "verifyemail",
        description:
          "Verify ONE email address in depth (Reoon power mode): syntax, disposable, role account, MX records, SMTP mailbox check, catch-all, full inbox, disabled and spam-trap detection. " +
          "Checks a single address per call and can take from a few seconds to over a minute. Each call uses a Reoon credit, so never re-check an address you already verified. " +
          "Returns a status (safe, invalid, disabled, disposable, inbox_full, catch_all, role_account, spamtrap, unknown), a verdict, a 0-100 score, and the individual checks. " +
          "To see how many credits are left, use verifyemail_balance.",
        input: {
          type: "object",
          properties: {
            email: {
              type: "string",
              minLength: 5,
              // Looser than the real limit: the code trims first, then enforces it.
              maxLength: MAX_EMAIL_LENGTH + 50,
              description:
                "Exactly one email address to verify, e.g. name@example.com.",
            },
          },
          required: ["email"],
          additionalProperties: false,
        },
        // `permission` ties the tool to the "verifyemail" action, so a blanket
        // `"resource": "*"` deny hides the tool from the model entirely.
        // Per-address and "ask" rules are enforced by the assert in execute.
        options: { codemode: false, permission: "verifyemail" },

        async execute(rawArgs, context) {
          const args = rawArgs as { email?: unknown };
          const check = validateSingleEmail(args.email);
          if (!check.ok) return errorResult(check.message);

          const key = await apiKeyOrError();
          if (!key.ok) return key.result;

          // The address is personal data sent to a third party, so users can
          // gate it with permission rules, e.g.
          //   { "action": "verifyemail", "resource": "*", "effect": "ask" }
          //   { "action": "verifyemail", "resource": "*@mycompany.com", "effect": "deny" }
          // OpenCode's base policy allows unknown actions, so nothing changes
          // unless the user adds a rule. Denials throw a Tool.Error that must
          // propagate, so this is deliberately not caught.
          const normalized = check.email.toLowerCase();
          const domain = normalized.slice(normalized.lastIndexOf("@") + 1);
          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            action: "verifyemail",
            resources: [normalized],
            save: [`*@${domain}`],
            source: {
              type: "tool",
              messageID: context.messageID,
              id: context.id,
            },
          });

          const outcome = await verifyEmail(check.email, key.apiKey, {
            signal: context.signal,
          });
          if (!outcome.ok)
            return {
              content: JSON.stringify({
                email: check.email,
                error: outcome.message,
                ...(outcome.httpStatus
                  ? { http_status: outcome.httpStatus }
                  : {}),
              }),
            };
          return { content: JSON.stringify(outcome.result) };
        },
      });

      editor.add({
        name: "verifyemail_balance",
        description:
          "Check the Reoon account used by verifyemail: whether the API key is active and how many daily and instant credits remain. " +
          "Free (uses no credits) and verifies no email. Use it when the user asks about Reoon credits or balance, or before verifying many addresses.",
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        // Its own action, so it can be allowed, asked, or denied separately
        // from verification; a blanket deny hides it from the model.
        options: { codemode: false, permission: "verifyemail_balance" },

        async execute(_rawArgs, context) {
          const key = await apiKeyOrError();
          if (!key.ok) return key.result;

          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            action: "verifyemail_balance",
            resources: ["*"],
            save: ["*"],
            source: {
              type: "tool",
              messageID: context.messageID,
              id: context.id,
            },
          });

          const outcome = await checkBalance(key.apiKey, {
            signal: context.signal,
          });
          if (!outcome.ok)
            return {
              content: JSON.stringify({
                error: outcome.message,
                ...(outcome.httpStatus
                  ? { http_status: outcome.httpStatus }
                  : {}),
              }),
            };
          return { content: JSON.stringify(outcome.result) };
        },
      });
    });
  },
});
