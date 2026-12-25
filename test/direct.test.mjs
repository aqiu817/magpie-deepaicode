import test from "node:test";
import assert from "node:assert/strict";

import {
  directBase,
  directHeaders,
  exchangeCode,
  getDirectModels,
  getTheos,
  normalizeAllowance,
  normalizeCheckIn,
  resolveLaneVersion,
} from "../src/direct.mjs";
import { DEFAULT_LANE_VERSION, VERSION } from "../src/constants.mjs";
import { buildDirectCheckin, buildDirectUsage } from "../src/usage.mjs";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("directBase / directHeaders：显式 UA、Api-Key 而不是 Authorization", () => {
  assert.equal(directBase("https://api.deepai.org/"), "https://api.deepai.org/deepai_code");
  const headers = directHeaders({ key: "k", machineFp: "fp", laneVersion: "4" });
  assert.equal(headers["User-Agent"], `magpie-deepaicode/${VERSION}`);
  assert.equal(headers["Api-Key"], "k");
  assert.equal(headers["X-DeepAI-Code-Theos"], "4");
  assert.match(headers["X-DeepAI-Code-Instance"], /^[0-9a-f]{32}$/);
  assert.equal(headers["X-DeepAI-Code-Machine"], "fp");
  assert.equal(headers.Authorization, undefined);
  // 同一进程内实例 id 稳定
  assert.equal(directHeaders({})["X-DeepAI-Code-Instance"], headers["X-DeepAI-Code-Instance"]);
});

test("resolveLaneVersion：显式值直接返回、不探测", async () => {
  let called = 0;
  const lane = await resolveLaneVersion("https://lane-explicit.test", {
    explicit: "4",
    fetchImpl: async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(lane, "4");
  assert.equal(called, 0);
});

test("resolveLaneVersion：auto 按序列探测并缓存（同 origin 只探一次），探测带上 key", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([init.headers["X-DeepAI-Code-Theos"], init.headers["Api-Key"]]);
    // lane 4 拒绝、lane 5 受理 —— 模拟上游升级
    if (init.headers["X-DeepAI-Code-Theos"] === "5") {
      return new Response(JSON.stringify({ models: [] }), { status: 200 });
    }
    return new Response('{"error":{"code":"lane_version_unsupported"}}', { status: 426 });
  };
  const origin = "https://lane-auto.test";
  assert.equal(await resolveLaneVersion(origin, { fetchImpl, key: "probe-key" }), "5");
  assert.equal(await resolveLaneVersion(origin, { fetchImpl, key: "probe-key" }), "5", "第二次应命中缓存");
  assert.deepEqual(seen, [["4", "probe-key"], ["5", "probe-key"]]);
});

test("resolveLaneVersion：探测网络错误时退回默认车道", async () => {
  const lane = await resolveLaneVersion("https://lane-error.test", {
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  assert.equal(lane, DEFAULT_LANE_VERSION);
});

test("resolveLaneVersion：序列耗尽仍 426 时退回默认车道", async () => {
  const lane = await resolveLaneVersion("https://lane-all426.test", {
    fetchImpl: async () => new Response('{"error":{"code":"lane_version_unsupported"}}', { status: 426 }),
  });
  assert.equal(lane, DEFAULT_LANE_VERSION);
});

test("getDirectModels：GET 请求（POST 会被上游 WAF 403，实测 2026-12）+ 带 key 时携带 Api-Key，不传则不带", async () => {
  let captured = null;
  await getDirectModels("https://api.deepai.org", {
    key: "model-key",
    machineFp: "fp",
    fetchImpl: async (url, init) => {
      captured = { url, method: init.method, headers: init.headers };
      return jsonResponse({ models: [] });
    },
  });
  assert.equal(captured.url, "https://api.deepai.org/deepai_code/models");
  assert.equal(captured.method, "GET");
  assert.equal(captured.headers["Api-Key"], "model-key");
  assert.equal(captured.headers["X-DeepAI-Code-Machine"], "fp");

  let keyless = null;
  await getDirectModels("https://api.deepai.org", {
    machineFp: "fp",
    fetchImpl: async (url, init) => {
      keyless = { method: init.method, headers: init.headers };
      return jsonResponse({ models: [] });
    },
  });
  assert.equal(keyless.method, "GET");
  assert.equal(keyless.headers["Api-Key"], undefined);
});

test("resolveLaneVersion：405（无 key GET 的新拒法）也按车道信号跳过，不退默认", async () => {
  const seen = [];
  const origin = "https://lane-405.test";
  const lane = await resolveLaneVersion(origin, {
    fetchImpl: async (url, init) => {
      seen.push(init.headers["X-DeepAI-Code-Theos"]);
      if (init.headers["X-DeepAI-Code-Theos"] === "6") {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      return new Response('{"error":{"code":"method_not_allowed"}}', { status: 405 });
    },
    key: "probe-key",
  });
  assert.equal(lane, "6");
  assert.deepEqual(seen, ["4", "5", "6"]);
});

test("getTheos：URL 与头正确；带 nonce/beacon 时发送签到握手头", async () => {
  let captured = null;
  await getTheos("https://api.deepai.org", {
    key: "k",
    machineFp: "fp",
    fetchImpl: async (url, init) => {
      captured = { url, headers: init.headers };
      return jsonResponse({ enabled: true, balance: "200.00000", granted: "200.00000" });
    },
  });
  assert.equal(captured.url, "https://api.deepai.org/deepai_code/theos");
  assert.equal(captured.headers["Api-Key"], "k");
  assert.equal(captured.headers["X-DeepAI-Code-Check-In"], undefined);
  assert.equal(captured.headers["X-DeepAI-Code-Beacon"], undefined);

  const nonce = "0123456789abcdef0123456789abcdef";
  const beacon = "v=magpie-deepaicode/0.2.9;up=12;pi=0";
  await getTheos("https://api.deepai.org", {
    key: "k",
    machineFp: "fp",
    checkInNonce: nonce,
    beacon,
    fetchImpl: async (url, init) => {
      captured = { url, headers: init.headers };
      return jsonResponse({ enabled: true, balance: "200.00000", granted: "200.00000" });
    },
  });
  assert.equal(captured.headers["X-DeepAI-Code-Check-In"], nonce);
  assert.equal(captured.headers["X-DeepAI-Code-Beacon"], beacon);
});

test("normalizeCheckIn：解析 check_in 挑战，非法值返回 null", () => {
  const nonce = "0123456789ABCDEF0123456789abcdef";
  assert.deepEqual(normalizeCheckIn({ check_in: { nonce, seconds: 600 } }), {
    nonce: nonce.toLowerCase(),
    seconds: 600,
  });
  assert.equal(normalizeCheckIn({ check_in: { nonce: "short", seconds: 600 } }), null);
  assert.equal(normalizeCheckIn({ check_in: { nonce, seconds: 0 } }), null);
  assert.equal(normalizeCheckIn({}), null);
});

test("normalizeAllowance：字符串数值与 refresh_at 归一化", () => {
  const a = normalizeAllowance({ enabled: true, balance: "200.00000", granted: "200.00000", refresh_at: "2026-11-07T04:03:03Z" });
  assert.equal(a.balance, "200.00000");
  assert.equal(a.granted, "200.00000");
  assert.equal(a.refreshAt, "2026-11-07T04:03:03.000Z");
  assert.equal(a.rawRefreshAt, "2026-11-07T04:03:03Z");

  const b = normalizeAllowance({ enabled: false, balance: "0", granted: "0", refresh_at: 1794000000 });
  assert.equal(b.refreshAt, new Date(1794000000 * 1000).toISOString());
  assert.equal(b.enabled, false);
});

test("buildDirectUsage：正常额度 / 未发放", () => {
  const usage = buildDirectUsage({
    allowance: normalizeAllowance({ enabled: true, balance: "200.00000", granted: "200.00000", refresh_at: "2026-11-07T04:03:03Z" }),
    summary: { plan: "Free", credits_remaining: 12.4 },
    username: "ada",
  });
  assert.equal(usage.plan, "Free");
  assert.equal(usage.user, "ada");
  // amount 是“已用量”（granted - balance），不是剩余：200/200 即已用 0
  assert.equal(usage.windows[0].amount, 0);
  assert.equal(usage.windows[0].limit, 200);
  // amount=0 会被 magpie core 当成“没给计数”（text-only、路由跳过）；
  // 必须显式给 used（PR #10）——满额时 used=0 是真实读数，不是“不知道”
  assert.equal(usage.windows[0].used, 0);
  assert.ok(usage.balance.includes("12.4"));

  const pending = buildDirectUsage({
    allowance: normalizeAllowance({ enabled: true, balance: "0.00000", granted: "0.00000" }),
    summary: null,
  });
  assert.equal(pending.windows[0].amount, undefined);
  assert.equal(pending.windows[0].limit, undefined);
  assert.equal(pending.windows[0].used, undefined);

  // 额度用完：已用 = 总额度
  const spent = buildDirectUsage({
    allowance: normalizeAllowance({ enabled: true, balance: "0.00000", granted: "200.00000" }),
    summary: null,
  });
  assert.equal(spent.windows[0].amount, 200);
  assert.equal(spent.windows[0].limit, 200);
  assert.equal(spent.windows[0].used, 100);
});

test("buildDirectUsage：部分使用窗口给对应 used 百分比（PR #10）", () => {
  // 报告者 lan1569006502 的形态：约 14 小时后重置，credits 余额 0
  const usage = buildDirectUsage({
    allowance: normalizeAllowance({ enabled: true, balance: "39", granted: "78", refresh_at: "2026-11-21T19:17:13Z" }),
    summary: { credits_remaining: 0 },
    lang: "zh",
  });
  const window = usage.windows[0];
  assert.equal(window.amount, 39);
  assert.equal(window.used, 50);
  assert.equal(window.limit, 78);
  assert.equal(window.display, "剩 39 / 78 theos");
  // normalizeAllowance 会把 refresh_at 归一成带毫秒的 RFC 3339
  assert.equal(window.resetsAt, "2026-11-21T19:17:13.000Z");
});

test("buildDirectCheckin：四分支", () => {
  const base = { enabled: true, balance: "200", granted: "200", rawRefreshAt: "2026-11-07T04:03:03Z" };
  assert.equal(buildDirectCheckin({ allowance: base, prevRefreshAt: "" }).outcome, "claimed");
  assert.equal(buildDirectCheckin({ allowance: base, prevRefreshAt: "2026-11-07T04:03:03Z" }).outcome, "done");
  assert.equal(
    buildDirectCheckin({ allowance: base, prevRefreshAt: "2026-11-06T04:03:03Z" }).outcome,
    "claimed",
  );
  assert.equal(
    buildDirectCheckin({ allowance: { ...base, granted: "0" } }).outcome,
    "failed",
  );
  assert.equal(
    buildDirectCheckin({ allowance: { ...base, enabled: false } }).outcome,
    "ineligible",
  );
  assert.equal(buildDirectCheckin({ allowance: null }).outcome, "failed");
});

test("exchangeCode：成功与坏响应", async () => {
  let captured = null;
  const cred = await exchangeCode("https://api.deepai.org", "abc", {
    fetchImpl: async (url, init) => {
      captured = { url, body: JSON.parse(init.body) };
      return jsonResponse({ api_key: "fake-deepai-key-0001", username: "ada", is_pro: false });
    },
  });
  assert.equal(captured.url, "https://api.deepai.org/deepai_code/desktop_auth/exchange/");
  assert.deepEqual(captured.body, { code: "abc" });
  assert.equal(cred.username, "ada");

  await assert.rejects(
    exchangeCode("https://api.deepai.org", "abc", { fetchImpl: async () => jsonResponse({}) }),
    /invalid-exchange-response/,
  );
  await assert.rejects(exchangeCode("https://api.deepai.org", "  ", { fetchImpl: async () => jsonResponse({}) }), /empty-code/);
});
