// 通用工具（纯函数，方便单测）。

import { t } from "./i18n.mjs";
// VPN 风控判别的唯一实现放在 fetch.mjs（isVpnBlockedBody），此处只做文案映射；
// 为避免 util→fetch 的循环依赖，这里用延迟 import 不可行（同步函数），改为
// 判别词复制一份并加对账测试（test/util.test.mjs 锁两处一致）。
import { VPN_BLOCKED_RE, VPN_BLOCKED_CODES } from "./vpn-signal.mjs";

/** 去掉首尾空白与末尾斜杠。 */
export function trimSlash(value) {
  return String(value ?? "").trim().replace(/\/+$/, "");
}

/** 上游的数值常是字符串（"200.00000"），统一转数字；不认识返回 fallback。 */
export function toNumber(value, fallback = 0) {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (typeof value !== "string") return fallback;
  const n = Number(value.trim());
  return Number.isFinite(n) ? n : fallback;
}

/** 展示用数字：去掉 5 位小数尾巴（2400.00000 → 2400）。 */
export function formatNumber(value) {
  const n = toNumber(value, NaN);
  if (!Number.isFinite(n)) return String(value ?? "");
  const fixed = Number(n.toFixed(5));
  return String(fixed);
}

/** theosPerRequest 是否为 0（"0" / "0.0" / "0.00"）。 */
export function isZeroCost(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return false;
  return /^0(\.0+)?$/.test(raw);
}

/**
 * 把 ISO 字符串 / 秒 / 毫秒时间戳统一成 ISO 字符串；不认识返回 undefined。
 * magpie 的 windows 接受 ISO、秒、毫秒三种写法，这里统一成 ISO 最稳。
 */
export function parseResetTime(value) {
  if (value === undefined || value === null || value === "") return undefined;

  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }

  const raw = String(value).trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return parseResetTime(n > 1e12 ? n : n * 1000);
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** 把错误变成用户能看懂的一句话（不泄露 Key）。 */
export function describeError(err, { lang = "zh" } = {}) {
  const status = Number(err?.status ?? 0);
  const raw = String(err?.message ?? err ?? "");

  if (status === 401) {
    // 上游 VPN 风控（2026-12 起）与登录失效同码不同因：透传上游原话并给出动作指引，
    // 避免把风控误标成登录失效、诱导用户白白重登。
    const upstreamCode = String(err?.upstream?.code ?? err?.code ?? "").toLowerCase();
    if (VPN_BLOCKED_RE.test(raw) || VPN_BLOCKED_CODES.has(upstreamCode)) {
      return t(lang, "errVpnBlocked", { upstream: extractUpstreamMessage(raw) });
    }
    return t(lang, "errSignInExpired");
  }
  if (status === 426) return t(lang, "errLane");
  if (/redirect/i.test(raw)) return t(lang, "errRedirect");
  if (/timeout|timed out|AbortError/i.test(raw)) return t(lang, "errTimeout");
  return raw || t(lang, "errSignInExpired");
}

/** 从 HttpError 的 message 里剥出上游原话（"OP → HTTP 401: <message>" 的 <message> 段）。 */
export function extractUpstreamMessage(raw) {
  // HttpError 的 message 形如 "GET https://x → HTTP 401: <message>"；取最后一个 ": " 之后
  const idx = raw.lastIndexOf(": ");
  const msg = idx >= 0 ? raw.slice(idx + 2) : raw;
  return msg.length > 200 ? `${msg.slice(0, 199)}…` : msg;
}
