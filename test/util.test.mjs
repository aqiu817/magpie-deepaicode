import test from "node:test";
import assert from "node:assert/strict";

import { describeError, extractUpstreamMessage } from "../src/util.mjs";
import { HttpError } from "../src/http.mjs";

const VPN_MSG = "GET https://api.deepai.org/deepai_code/theos → HTTP 401: DeepAI is not available with a VPN. Disconnect and try your request again.";

test("describeError：401 默认是登录失效", () => {
  assert.equal(describeError({ status: 401, message: "x" }), "登录已失效，请重新登录。");
  assert.equal(describeError({ status: 401, message: "x" }, { lang: "en" }), "Sign-in expired. Please sign in again.");
});

test("describeError：401 带 VPN 文案 → 透传上游原话 + 指引，不误报登录失效", () => {
  const err = new HttpError({ op: "GET https://api.deepai.org/deepai_code/theos", status: 401, body: JSON.stringify({ error: { message: "DeepAI is not available with a VPN. Disconnect and try your request again.", type: "vpn_blocked", code: "vpn_blocked" } }) });
  const zh = describeError(err);
  assert.match(zh, /数据中心\/代理 IP/);
  assert.match(zh, /不是登录失效/);
  assert.match(zh, /not available with a VPN/); // 上游原话透传
  assert.doesNotMatch(zh, /登录已失效/);

  const en = describeError(err, { lang: "en" });
  assert.match(en, /datacenter\/proxy IP/);
  assert.match(en, /not a sign-in failure/);
});

test("describeError：401 VPN 文案长度截到 200 并加省略号", () => {
  const long = "DeepAI is not available with a VPN. " + "x".repeat(300);
  const err = new HttpError({ op: "GET x", status: 401, body: JSON.stringify({ error: { message: long } }) });
  const msg = describeError(err);
  assert.ok(msg.length < 450);
  assert.match(msg, /…。这不是登录失效|…\. /u);
});

test("describeError：401 上游 code=not_available（顶层平铺体）也识别为 VPN 风控", () => {
  // lwj19959632901-alt 报的形态：顶层 {message, type, code}，不是 {error:{...}} 包一层
  const err = new HttpError({ op: "GET https://api.deepai.org/deepai_code/theos", status: 401, body: JSON.stringify({ message: "DeepAI is not available with a VPN. Disconnect and try your request again.", type: "not_available", code: "not_available" }) });
  assert.equal(err.code, "not_available");
  const zh = describeError(err);
  assert.match(zh, /数据中心\/代理 IP/);
  assert.match(zh, /not available with a VPN/);
  assert.doesNotMatch(zh, /登录已失效/);
});

test("extractUpstreamMessage：剥出 '): ' 之后的上游原话并截断", () => {
  assert.equal(extractUpstreamMessage("GET https://x → HTTP 401: boom"), "boom");
  assert.equal(extractUpstreamMessage("no-prefix"), "no-prefix");
  const long = extractUpstreamMessage("GET x → HTTP 401: " + "y".repeat(300));
  assert.ok(long.length <= 201);
  assert.match(long, /…$/);
});
