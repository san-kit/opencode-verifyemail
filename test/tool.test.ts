import test from "node:test";
import assert from "node:assert/strict";
import plugin from "../src/index.ts";

const SECRET = "tool-test-secret-key";

type Captured = {
  tool: any;
  /** Every registered tool, by name. */
  tools: Record<string, any>;
  integration: { name?: string; method?: any };
  permissions: any[];
};

/** Runs the plugin's setup against a fake context and captures what it registers. */
async function loadPlugin(
  options: {
    credential?: unknown;
    permission?: (input: any) => Promise<void>;
    lookupError?: Error;
  } = {},
): Promise<{ captured: Captured; activeCalls: number[] }> {
  const captured: Captured = {
    tool: undefined,
    tools: {},
    integration: {},
    permissions: [],
  };
  const activeCalls: number[] = [];
  const ctx: any = {
    integration: {
      transform: async (fn: any) =>
        fn({
          update: (_id: string, cb: (i: any) => void) => {
            const draft: any = {};
            cb(draft);
            captured.integration.name = draft.name;
          },
          method: {
            update: (input: any) => {
              captured.integration.method = input;
            },
          },
        }),
      connection: {
        active: async () => {
          activeCalls.push(1);
          if (options.lookupError) throw options.lookupError;
          return options.credential
            ? { type: "credential", id: "c1" }
            : undefined;
        },
        resolve: async () => options.credential,
      },
    },
    permission: {
      assert: async (input: any) => {
        captured.permissions.push(input);
        if (options.permission) await options.permission(input);
      },
    },
    tool: {
      transform: async (fn: any) =>
        fn({
          add: (tool: any) => {
            captured.tools[tool.name] = tool;
            if (tool.name === "verifyemail") captured.tool = tool;
          },
        }),
    },
  };
  await (plugin as any).setup(ctx);
  return { captured, activeCalls };
}

function withEnv(t: { after: (fn: () => void) => void }, key?: string): void {
  const previous = process.env.REOON_API_KEY;
  if (key === undefined) delete process.env.REOON_API_KEY;
  else process.env.REOON_API_KEY = key;
  t.after(() => {
    if (previous === undefined) delete process.env.REOON_API_KEY;
    else process.env.REOON_API_KEY = previous;
  });
}

function withFetch(
  t: { after: (fn: () => void) => void },
  impl: (url: string) => Response | Promise<Response>,
): string[] {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return impl(String(input));
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

const CONTEXT = {
  sessionID: "ses_test",
  agent: "build",
  messageID: "msg_test",
  id: "call_test",
  signal: new AbortController().signal,
};

const SAFE = (email = "a@x.com") =>
  new Response(
    JSON.stringify({
      email,
      status: "safe",
      overall_score: 90,
      is_safe_to_send: true,
      mx_records: ["mx.x.com"],
      verification_mode: "power",
    }),
  );

test("tool: plugin id, integration, and tool definition", async (t) => {
  withEnv(t);
  const { captured } = await loadPlugin();
  assert.equal((plugin as any).id, "opencode-verifyemail");
  assert.equal(captured.integration.name, "Reoon Email Verifier");
  assert.equal(captured.integration.method.integrationID, "reoon");
  assert.equal(captured.tool.name, "verifyemail");
  assert.deepEqual(captured.tool.options, {
    codemode: false,
    permission: "verifyemail",
  });
  assert.deepEqual(captured.tool.input.required, ["email"]);
  assert.equal(captured.tool.input.additionalProperties, false);
  assert.deepEqual(Object.keys(captured.tool.input.properties), ["email"]);
});

test("tool: invalid input returns an error without credentials, permission, or network", async (t) => {
  withEnv(t, SECRET);
  const calls = withFetch(t, () => new Response("{}"));
  const { captured, activeCalls } = await loadPlugin();

  for (const email of ["a@x.com, b@x.com", "nope", "", 42]) {
    const out = await captured.tool.execute({ email }, CONTEXT);
    assert.ok(JSON.parse(out.content).error, String(email));
  }
  assert.equal(calls.length, 0);
  assert.equal(activeCalls.length, 0);
  assert.equal(captured.permissions.length, 0);
});

test("tool: not connected is returned as a result, asks nothing, and spends nothing", async (t) => {
  withEnv(t);
  const calls = withFetch(t, () => new Response("{}"));
  const { captured } = await loadPlugin();

  const out = await captured.tool.execute({ email: "a@x.com" }, CONTEXT);
  assert.match(JSON.parse(out.content).error, /not connected/);
  assert.equal(calls.length, 0);
  assert.equal(captured.permissions.length, 0);
});

test("tool: credential-store errors are not shown verbatim", async (t) => {
  withEnv(t);
  const calls = withFetch(t, () => SAFE());
  const { captured } = await loadPlugin({
    lookupError: new Error("sqlite: database is locked at /secret/path"),
  });

  const out = await captured.tool.execute({ email: "a@x.com" }, CONTEXT);
  const body = JSON.parse(out.content);
  assert.match(body.error, /Could not read the Reoon credential/);
  assert.equal(out.content.includes("sqlite"), false);
  assert.equal(out.content.includes("/secret/path"), false);
  assert.equal(calls.length, 0);
  assert.equal(captured.permissions.length, 0);
});

test("tool: success returns the normalized result and uses power mode", async (t) => {
  withEnv(t, SECRET);
  const calls = withFetch(t, () => SAFE());
  const { captured } = await loadPlugin();

  const out = await captured.tool.execute({ email: " a@x.com " }, CONTEXT);
  const body = JSON.parse(out.content);
  assert.equal(body.status, "safe");
  assert.equal(body.verdict, "deliverable");
  assert.equal(body.verification_mode, "power");
  assert.equal(calls.length, 1);
  assert.match(calls[0], /mode=power/);
  assert.equal(out.content.includes(SECRET), false);
});

test("tool: checks the verifyemail permission with the address before calling Reoon", async (t) => {
  withEnv(t, SECRET);
  withFetch(t, () => SAFE("Jane.Doe@Example.COM"));
  const { captured } = await loadPlugin();

  await captured.tool.execute({ email: "Jane.Doe@Example.COM" }, CONTEXT);
  assert.equal(captured.permissions.length, 1);
  const request = captured.permissions[0];
  assert.equal(request.action, "verifyemail");
  assert.deepEqual(request.resources, ["jane.doe@example.com"]);
  assert.deepEqual(request.save, ["*@example.com"]);
  assert.equal(request.sessionID, CONTEXT.sessionID);
  assert.equal(request.agent, CONTEXT.agent);
  assert.deepEqual(request.source, {
    type: "tool",
    messageID: CONTEXT.messageID,
    id: CONTEXT.id,
  });
});

test("tool: a permission denial propagates and nothing is sent to Reoon", async (t) => {
  withEnv(t, SECRET);
  const calls = withFetch(t, () => SAFE());
  const denied = new Error("denied by rule");
  const { captured } = await loadPlugin({
    permission: async () => {
      throw denied;
    },
  });

  await assert.rejects(
    captured.tool.execute({ email: "a@x.com" }, CONTEXT),
    (error) => error === denied,
  );
  assert.equal(calls.length, 0);
});

test("tool: the stored /connect key is used when no env var is set", async (t) => {
  withEnv(t);
  const calls = withFetch(
    t,
    () => new Response(JSON.stringify({ email: "a@x.com", status: "invalid" })),
  );
  const { captured } = await loadPlugin({
    credential: { type: "key", key: "stored-key-xyz" },
  });

  const out = await captured.tool.execute({ email: "a@x.com" }, CONTEXT);
  assert.equal(JSON.parse(out.content).verdict, "undeliverable");
  assert.match(calls[0], /key=stored-key-xyz/);
  assert.equal(out.content.includes("stored-key-xyz"), false);
});

test("tool: failures include http_status and never contain the key", async (t) => {
  withEnv(t, SECRET);
  withFetch(
    t,
    () =>
      new Response(JSON.stringify({ reason: `Invalid API key ${SECRET}` }), {
        status: 401,
      }),
  );
  const { captured } = await loadPlugin();

  const out = await captured.tool.execute({ email: "a@x.com" }, CONTEXT);
  const body = JSON.parse(out.content);
  assert.equal(body.http_status, 401);
  assert.match(body.error, /rejected the API key/);
  assert.equal(out.content.includes(SECRET), false);
});

test("tool: a thrown fetch error does not leak the key", async (t) => {
  withEnv(t, SECRET);
  withFetch(t, (url) => {
    throw new Error(`failed: ${url}`);
  });
  const { captured } = await loadPlugin();

  const out = await captured.tool.execute({ email: "a@x.com" }, CONTEXT);
  assert.equal(out.content.includes(SECRET), false);
  assert.ok(JSON.parse(out.content).error);
});

/* verifyemail_balance */

const BALANCE = () =>
  new Response(
    JSON.stringify({
      api_status: "active",
      remaining_daily_credits: 673,
      remaining_instant_credits: 136997,
      status: "success",
    }),
  );

test("balance tool: registered with no input and its own permission action", async (t) => {
  withEnv(t);
  const { captured } = await loadPlugin();
  assert.deepEqual(Object.keys(captured.tools).sort(), [
    "verifyemail",
    "verifyemail_balance",
  ]);
  const tool = captured.tools.verifyemail_balance;
  assert.deepEqual(tool.input, {
    type: "object",
    properties: {},
    additionalProperties: false,
  });
  assert.deepEqual(tool.options, {
    codemode: false,
    permission: "verifyemail_balance",
  });
  assert.match(tool.description, /Free/);
});

test("balance tool: returns the balance, asks permission, and never leaks the key", async (t) => {
  withEnv(t, SECRET);
  const calls = withFetch(t, () => BALANCE());
  const { captured } = await loadPlugin();

  const out = await captured.tools.verifyemail_balance.execute({}, CONTEXT);
  assert.deepEqual(JSON.parse(out.content), {
    api_status: "active",
    remaining_daily_credits: 673,
    remaining_instant_credits: 136997,
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/check-account-balance\/\?key=/);
  assert.equal(out.content.includes(SECRET), false);
  assert.equal(captured.permissions.length, 1);
  assert.equal(captured.permissions[0].action, "verifyemail_balance");
  assert.deepEqual(captured.permissions[0].resources, ["*"]);
  assert.deepEqual(captured.permissions[0].save, ["*"]);
  assert.deepEqual(captured.permissions[0].source, {
    type: "tool",
    messageID: CONTEXT.messageID,
    id: CONTEXT.id,
  });
});

test("balance tool: not connected is a result and makes no request", async (t) => {
  withEnv(t);
  const calls = withFetch(t, () => BALANCE());
  const { captured } = await loadPlugin();

  const out = await captured.tools.verifyemail_balance.execute({}, CONTEXT);
  assert.match(JSON.parse(out.content).error, /not connected/);
  assert.equal(calls.length, 0);
  assert.equal(captured.permissions.length, 0);
});

test("balance tool: a rejected key is reported with http_status and no key", async (t) => {
  withEnv(t, SECRET);
  withFetch(
    t,
    () =>
      new Response(
        JSON.stringify({ reason: "Invalid API key.", status: "error" }),
        { status: 401 },
      ),
  );
  const { captured } = await loadPlugin();

  const out = await captured.tools.verifyemail_balance.execute({}, CONTEXT);
  const body = JSON.parse(out.content);
  assert.equal(body.http_status, 401);
  assert.match(body.error, /rejected the API key/);
  assert.equal(out.content.includes(SECRET), false);
});

test("balance tool: a permission denial propagates and nothing is sent", async (t) => {
  withEnv(t, SECRET);
  const calls = withFetch(t, () => BALANCE());
  const denied = new Error("denied by rule");
  const { captured } = await loadPlugin({
    permission: async () => {
      throw denied;
    },
  });

  await assert.rejects(
    captured.tools.verifyemail_balance.execute({}, CONTEXT),
    (error) => error === denied,
  );
  assert.equal(calls.length, 0);
});
