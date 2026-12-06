const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const originalLoad = Module._load;
Module._load = function mockServerOnly(request, parent, isMain) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};
require.extensions[".ts"] = function loadTypeScript(module, filename) {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};
const { createSharedEasyKashCallbackRouter } = require(path.resolve(__dirname, "../src/features/payments/server/shared-easykash-callback-router.ts"));

const uid = "df2cb9c1-c24a-4c37-9c98-26e32f81eead";
const legacyUid = `${uid}-1a2b3c4d5e6f7890`;
const request = (body) => new Request("https://eg.successacademy.training/api/payments/easykash/callback", {
  method: "POST", headers: { "content-type": "application/json", cookie: "secret=do-not-forward", authorization: "secret" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

(async () => {
  let oldCalls = 0, remoteCalls = 0, forwarded = null;
  const oldHandler = async req => { oldCalls++; return Response.json({ legacy: true, raw: await req.text() }); };
  let remoteStatus = 200;
  let failRemote = false;
  const forward = async (url, options) => {
    remoteCalls++;
    forwarded = { url, options };
    if (failRemote) throw new Error("outage");
    return Response.json({ received: true }, { status: remoteStatus, headers: { "set-cookie": "do-not-return=yes" } });
  };
  const route = createSharedEasyKashCallbackRouter(oldHandler, forward);

  const signed = JSON.stringify({ customerReference: uid, signatureHash: "f".repeat(128), Amount: 10 });
  const twa = await route(request(signed));
  assert.equal(twa.status, 200);
  assert.equal(oldCalls, 0);
  assert.equal(remoteCalls, 1);
  assert.equal(forwarded.url, "https://tawwarha.successacademy.training/api/easykash/callback");
  assert.equal(forwarded.options.body, signed);
  assert.equal(forwarded.options.method, "POST");
  assert.equal(forwarded.options.redirect, "manual");
  assert.equal(forwarded.options.cache, "no-store");
  assert.deepEqual(forwarded.options.headers, { "content-type": "application/json" });
  assert.equal(twa.headers.get("set-cookie"), null);

  const legacy = await route(request({ customerReference: legacyUid }));
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).legacy, true);
  assert.equal(oldCalls, 1);
  assert.equal(remoteCalls, 1);
  await route(request("bad json"));
  await route(request({ customerReference: `${uid}-anything` }));
  await route(request({ customerReference: `https://malicious.example/${uid}` }));
  assert.equal(oldCalls, 4);
  assert.equal(remoteCalls, 1);

  remoteStatus = 403;
  assert.equal((await route(request({ customerReference: uid }))).status, 403);
  remoteStatus = 503;
  assert.equal((await route(request({ customerReference: uid }))).status, 503);
  assert.equal(oldCalls, 4);

  failRemote = true;
  const retry = await route(request({ customerReference: uid }));
  assert.equal(retry.status, 503);
  assert.equal((await retry.json()).error, "tawwarha_callback_unavailable");
  assert.equal(oldCalls, 4, "Never misclassify TAWWARHA into legacy during outage");

  console.log("Success Academy / TAWWARHA EasyKash callback routing tests passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
