import type { Plugin } from "@opencode/plugin";

/**
 * Integration ID shown in `/connect`. It is the service name, not a personal
 * handle, so the stored credential has a neutral identifier.
 */
export const REOON_INTEGRATION_ID = "reoon";

/**
 * Registers the Reoon integration.
 *
 * A key method without a form gives the user a single "API key" prompt in
 * `/connect`, which is all Reoon needs. The key is stored by OpenCode's
 * credential store, never by this plugin.
 */
export async function registerReoonIntegration(
  ctx: Plugin.Context,
): Promise<void> {
  await ctx.integration.transform((editor) => {
    editor.update(REOON_INTEGRATION_ID, (integration) => {
      integration.name = "Reoon Email Verifier";
    });

    editor.method.update({
      integrationID: REOON_INTEGRATION_ID,
      method: {
        type: "key",
        label: "Reoon API key",
      },
    });
  });
}

/**
 * Thrown when no key is configured. Its message is written for the model and
 * the user; any other error from the credential store is not shown verbatim.
 */
export class NotConnectedError extends Error {
  override name = "NotConnectedError";
}

/**
 * Resolves the Reoon API key in this order:
 *
 * 1. `REOON_API_KEY` environment variable (CI, scripts).
 * 2. The active `reoon` connection created through `/connect`.
 *
 * If none is available it throws `NotConnectedError` and no request is made.
 */
export async function resolveReoonApiKey(ctx: Plugin.Context): Promise<string> {
  const envKey = process.env.REOON_API_KEY?.trim();
  if (envKey) return envKey;

  const connection =
    await ctx.integration.connection.active(REOON_INTEGRATION_ID);
  if (connection) {
    const credential = await ctx.integration.connection.resolve(connection);
    if (credential?.type === "key" && typeof credential.key === "string") {
      const apiKey = credential.key.trim();
      if (apiKey) return apiKey;
    }
  }

  throw new NotConnectedError(
    `verifyemail is not connected. Run /connect, choose "Reoon Email Verifier", and enter your API key. ` +
      `Alternatively set REOON_API_KEY. Do not retry until configured.`,
  );
}
