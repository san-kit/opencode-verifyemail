import test from "node:test";
import assert from "node:assert/strict";
import type { Plugin } from "@opencode/plugin";
import {
  registerReoonIntegration,
  resolveReoonApiKey,
} from "../src/credentials.ts";

function clearEnv(t: { after: (fn: () => void) => void }): void {
  const previous = process.env.REOON_API_KEY;
  delete process.env.REOON_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.REOON_API_KEY;
    else process.env.REOON_API_KEY = previous;
  });
}

function ctxWith(input: {
  connection?: unknown;
  credential?: unknown;
}): Plugin.Context {
  return {
    integration: {
      connection: {
        active: async () => input.connection,
        resolve: async () => input.credential,
      },
    },
  } as unknown as Plugin.Context;
}

const CONNECTION = { type: "credential", id: "cred_1", label: "Reoon" };

test("Reoon: environment variable wins", async (t) => {
  clearEnv(t);
  process.env.REOON_API_KEY = "  env-key  ";
  const ctx = ctxWith({
    connection: CONNECTION,
    credential: { type: "key", key: "stored-key" },
  });
  assert.equal(await resolveReoonApiKey(ctx), "env-key");
});

test("Reoon: key credential", async (t) => {
  clearEnv(t);
  const ctx = ctxWith({
    connection: CONNECTION,
    credential: { type: "key", key: " stored-key " },
  });
  assert.equal(await resolveReoonApiKey(ctx), "stored-key");
});

test("Reoon: credentials of other types are ignored", async (t) => {
  clearEnv(t);
  const ctx = ctxWith({
    connection: CONNECTION,
    credential: {
      type: "external",
      methodID: "x",
      metadata: { api_key: "meta-key" },
    },
  });
  await assert.rejects(resolveReoonApiKey(ctx), /not connected/);
});

test("Reoon: not connected", async (t) => {
  clearEnv(t);
  await assert.rejects(
    resolveReoonApiKey(ctxWith({})),
    /Run \/connect, choose "Reoon Email Verifier"/,
  );
});

test("Reoon: blank stored key counts as not connected", async (t) => {
  clearEnv(t);
  const ctx = ctxWith({
    connection: CONNECTION,
    credential: { type: "key", key: "   " },
  });
  await assert.rejects(resolveReoonApiKey(ctx), /not connected/);
});

test("Reoon: registers a single key method with no form", async () => {
  let integrationName = "";
  let registered: any;
  const ctx = {
    integration: {
      transform: async (fn: any) =>
        fn({
          update: (_id: string, cb: (i: any) => void) => {
            const draft: any = {};
            cb(draft);
            integrationName = draft.name;
          },
          method: {
            update: (input: any) => {
              registered = input;
            },
          },
        }),
    },
  } as unknown as Plugin.Context;

  await registerReoonIntegration(ctx);

  assert.equal(integrationName, "Reoon Email Verifier");
  assert.equal(registered.integrationID, "reoon");
  assert.equal(registered.method.type, "key");
  assert.equal(registered.method.label, "Reoon API key");
  assert.equal("form" in registered.method, false);
});
