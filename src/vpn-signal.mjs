// VPN/出口 IP 风控的判别信号（唯一来源）。
//
// 2026-12 起上游对数据中心/代理出口 IP 的注册用户返回
// 401 "DeepAI is not available with a VPN..."（issue #13，两位报告者独立复现）。
// 与登录失效同码不同因：插件必须识别出来，避免 magpie 把账号标成登录失效
// （用户重登救不了 IP 风控，只会"重登 → 一用就掉"打转）。
//
// 判别依据（按可靠度）：
//   1. 上游 code/type === "not_available"（lwj19959632901-alt 报的形态；
//      同 key 住宅出口 → auth_required、机房出口 → not_available，出口判别实锤）；
//   2. 响应文案 "not available with a VPN" / "datacenter ip"。
// auth_required 是普通鉴权失败，不是风控信号。

export const VPN_BLOCKED_RE = /not available with a VPN|vpn[- ]?blocked|datacenter ip/i;
export const VPN_BLOCKED_CODES = new Set(["not_available", "vpn_blocked"]);
