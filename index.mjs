// magpie 供应商插件入口：DeepAI Code（直连上游）。
//
// 钩子清单（magpie 会调用的只有这些）：
//   config / auth(methods, loader, usage, checkin) / provider.models / chat.headers
// 导出纪律：入口只导出插件函数与 _internal；辅助函数不要从入口导出。

import {
  catalogFromDirect,
  createCatalogCache,
  fallbackModels,
  modelsFromCatalog,
} from "./src/catalog.mjs";
import {
  CHECKIN_LOCK_TTL_MS,
  DEFAULT_OPTIONS,
  FALLBACK_SNAPSHOT_DATE,
  PROVIDER,
  USAGE_TTL_ERR_MS,
  USAGE_TTL_OK_MS,
  VERSION,
} from "./src/constants.mjs";
import { directBase, getDirectModels, getTheos as getDirectTheos, getUsageSummary, normalizeAllowance, normalizeCheckIn, resolveLaneVersion } from "./src/direct.mjs";
import { createLoader, isVpnBlockedBody, normalizeIncomingUrl, guardResponse, loaderTargets, sessionAffinityHeaders } from "./src/fetch.mjs";
import { HttpError } from "./src/http.mjs";
import { ICON_DATA_URI } from "./src/icon.mjs";
import { resolveLang, t } from "./src/i18n.mjs";
import { findDesktopCredentials } from "./src/credentials.mjs";
import { createMethods, startCallbackServer } from "./src/login.mjs";
import { detectDeviceRaw, machineFingerprint, parseUuid, sha256Hex } from "./src/machine.mjs";
import { accountIdFor, resolveAccountSettings } from "./src/modes.mjs";
import { buildDirectCheckin, buildDirectUsage } from "./src/usage.mjs";
import { describeError, extractUpstreamMessage, formatNumber, isZeroCost, parseResetTime, toNumber, trimSlash } from "./src/util.mjs";

/** 合并选项来源：函数第二参 + magpie 的 options/option。 */
export function resolveOptions(input, options) {
  const merged = {
    ...DEFAULT_OPTIONS,
    ...(options && typeof options === "object" ? options : {}),
    ...(input?.magpie?.options && typeof input.magpie.options === "object" ? input.magpie.options : {}),
    ...(input?.magpie?.option && typeof input.magpie.option === "object" ? input.magpie.option : {}),
  };
  return {
    ...merged,
    baseOrigin: String(merged.baseOrigin || DEFAULT_OPTIONS.baseOrigin).trim(),
    laneVersion: String(merged.laneVersion || DEFAULT_OPTIONS.laneVersion).trim(),
  };
}

export const DeepAICodePlugin = async (input = {}, options = {}) => {
  const opts = resolveOptions(input, options);
  const lang = resolveLang(opts);
  const catalogCache = createCatalogCache();
  const state = { lastRefreshAt: new Map(), usageCache: new Map(), checkinLockUntil: new Map(), checkIn: new Map() };
  const fetchImpl = globalThis.fetch;

  /** 识别上游"当日签到次数用尽"（403）。新文案只有 check_in_refused + temporarily unavailable。 */
  const isCheckInRefused = (err) => {
    if (!(err instanceof HttpError) || err.status !== 403) return false;
    const code = String(err?.upstream?.code ?? err?.upstream?.type ?? err?.code ?? "").toLowerCase();
    if (code === "check_in_refused" || code === "checkin_refused") return true;
    return /restarted its? check-?in|check[_-]?in[ _-]?refused/i.test(String(err?.message ?? ""));
  };
  const checkInBeacon = () => `v=${VERSION};up=${Math.floor(process.uptime())};pi=0`;

  const log = async (level, message) => {
    try {
      await input?.client?.app?.log?.({ body: { service: "magpie-deepaicode", level, message } } );
    } catch {
      // 日志不可用时不影响主流程
    }
    if (opts.debug) console.error(`[magpie-deepaicode] ${level}: ${message}`);
  };

  /** 拉目录：上游 /deepai_code/models。2026-11-14 起该端点要求鉴权，必须带 key。 */
  async function loadCatalog(settings) {
    return catalogCache.get(settings.origin, async () => {
      const lane = await resolveLaneVersion(settings.origin, { explicit: settings.laneVersion, fetchImpl, key: settings.key });
      const payload = await getDirectModels(settings.origin, {
        key: settings.key,
        machineFp: settings.machineFp,
        laneVersion: lane,
        fetchImpl,
      });
      const list = catalogFromDirect(payload);
      if (list.length === 0) throw new Error("upstream model catalog is empty");
      return list;
    });
  }

  /**
   * 调 /theos 并维护签到握手状态。
   *
   * /theos 是签到通道：响应里的 `check_in.{nonce,seconds}` 要在下一次 /theos 回传到
   * `X-DeepAI-Code-Check-In`，并附 `X-DeepAI-Code-Beacon`。不回传 nonce 时上游把
   * 每次调用都当作"重启签到"；一天次数用尽后返回 403 check_in_refused（新文案是
   * "DeepAI models are temporarily unavailable"）。按桌面端节奏：回传成功后
   * seconds/2 内不再请求，直接复用上次响应。
   */
  async function theosFor(settings, accountId, lane) {
    const now = Date.now();
    if (now < (state.checkinLockUntil.get(accountId) ?? 0)) {
      const locked = new Error(t(lang, "checkinLocked"));
      locked.checkInLocked = true;
      throw locked;
    }
    const prev = state.checkIn.get(accountId);
    const ttlMs = prev && prev.seconds > 0 ? prev.seconds * 1000 : 0;
    if (prev?.payload && prev.ackedAt && ttlMs > 0 && now - prev.ackedAt < ttlMs / 2) return prev.payload;
    try {
      const payload = await getDirectTheos(settings.origin, {
        key: settings.key,
        machineFp: settings.machineFp,
        laneVersion: lane,
        fetchImpl,
        checkInNonce: prev?.nonce ?? "",
        beacon: checkInBeacon(),
      });
      const next = normalizeCheckIn(payload);
      state.checkIn.set(accountId, {
        nonce: next?.nonce ?? prev?.nonce ?? "",
        seconds: next?.seconds ?? prev?.seconds ?? 0,
        ackedAt: Date.now(),
        payload,
      });
      return payload;
    } catch (err) {
      if (isCheckInRefused(err)) state.checkinLockUntil.set(accountId, Date.now() + CHECKIN_LOCK_TTL_MS);
      throw err;
    }
  }

  const provider = {
    id: PROVIDER,
    async models(p, ctx = {}) {
      const auth = ctx?.auth;
      // 还没有账号时 magpie 也会问一次：直接给声明里的模型，别白跑一次网络探测。
      if (!auth) return { ...(p?.models ?? fallbackModels({})) };
      const settings = resolveAccountSettings(auth, opts);
      try {
        const list = await loadCatalog(settings);
        return modelsFromCatalog(list, p?.models ?? {});
      } catch (err) {
        if (err instanceof HttpError && err.status === 401) {
          // 上游 VPN 风控（2026-12 起）与登录失效同码不同因：不是登录失效，
          // 不让 magpie 把账号标记成已退出（否则用户会白白重登，重登也救不了 IP 风控）。
          if (isVpnBlockedBody(err.message, err.upstream)) {
            await log("warn", `upstream VPN/IP block: ${err.message}`);
            throw Object.assign(new Error(t(lang, "errVpnBlocked", { upstream: extractUpstreamMessage(err.message) })), { signIn: "kept" });
          }
          // 登录失效：让 magpie 标记账号，而不是把它当成“目录不可用”
          throw Object.assign(new Error(t(lang, "errSignInExpired")), { signIn: "expired" });
        }
        await log("warn", `catalog fallback: ${err?.status ?? ""} ${err?.message ?? err}`);
        const out = fallbackModels(p?.models ?? {});
        out[Symbol.for("magpie.fellBack")] = true;
        return out;
      }
    },
  };

  /** 额度：/theos + /get_usage_summary，带进程内缓存（面板刷新频繁，避免高频打上游）。 */
  async function usage(getAuth) {
    const auth = await getAuth();
    const settings = resolveAccountSettings(auth, opts);
    const accountId = String(auth?.accountId ?? "").trim() || accountIdFor({ key: settings.key });

    const cached = state.usageCache.get(accountId);
    if (cached && Date.now() - cached.at < cached.ttl) return cached.value;

    try {
      const lane = await resolveLaneVersion(settings.origin, { explicit: settings.laneVersion, fetchImpl, key: settings.key });
      const [allowancePayload, summary] = await Promise.all([
        theosFor(settings, accountId, lane),
        getUsageSummary(settings.origin, {
          key: settings.key,
          machineFp: settings.machineFp,
          laneVersion: lane,
          fetchImpl,
        }).catch(() => null),
      ]);
      const value = buildDirectUsage({
        allowance: normalizeAllowance(allowancePayload),
        summary,
        username: settings.username,
        lang,
      });
      state.usageCache.set(accountId, { at: Date.now(), ttl: USAGE_TTL_OK_MS, value });
      return value;
    } catch (err) {
      // 上游"当日签到重启次数超限"（403）：锁定数小时，期间不再请求，显示中性文案
      if (isCheckInRefused(err) || err?.checkInLocked) {
        const value = {
          windows: [{ name: t(lang, "usageTodayName"), unit: "theos", aside: false, display: t(lang, "usageCheckinLocked") }],
        };
        state.usageCache.set(accountId, { at: Date.now(), ttl: CHECKIN_LOCK_TTL_MS, value });
        return value;
      }
      const value = { error: describeError(err, { lang }), windows: [] };
      state.usageCache.set(accountId, { at: Date.now(), ttl: USAGE_TTL_ERR_MS, value });
      return value;
    }
  }

  /** 签到：触发并锁定当日额度（403 锁定期间直接跳过，不打上游）。 */
  async function checkin(getAuth) {
    const auth = await getAuth();
    const settings = resolveAccountSettings(auth, opts);
    const accountId = String(auth?.accountId ?? "").trim()
      || accountIdFor({ key: settings.key });

    if (Date.now() < (state.checkinLockUntil.get(accountId) ?? 0)) {
      return { outcome: "ineligible", message: t(lang, "checkinLocked") };
    }

    try {
      const lane = await resolveLaneVersion(settings.origin, { explicit: settings.laneVersion, fetchImpl, key: settings.key });
      const payload = await theosFor(settings, accountId, lane);
      const allowance = normalizeAllowance(payload);
      const prev = state.lastRefreshAt.get(accountId) ?? "";
      const out = buildDirectCheckin({ allowance, prevRefreshAt: prev, lang });
      // 只有真正领到才推进基线；granted=0 时保留旧值，让当天稍后的重试能识别“刚领到”
      if (out.outcome !== "failed") {
        state.lastRefreshAt.set(accountId, String(allowance.rawRefreshAt ?? ""));
      }
      if (out.outcome === "claimed") {
        state.usageCache.delete(accountId); // 额度刚变化，下一次额度查询重新拉
      }
      return out;
    } catch (err) {
      if (isCheckInRefused(err) || err?.checkInLocked) {
        return { outcome: "ineligible", message: t(lang, "checkinLocked") };
      }
      return { outcome: "failed", message: describeError(err, { lang }) };
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER] ??= {
        name: t(lang, "providerName"),
        npm: "@ai-sdk/openai-compatible",
        api: directBase(opts.baseOrigin),
        models: fallbackModels({}),
      };
    },

    auth: {
      provider: PROVIDER,
      methods: createMethods({ options: opts, deps: { fetchImpl } }),
      loader: async (getAuth) => createLoader(await getAuth(), opts, { fetchImpl }),
      usage,
      checkin,
    },

    provider,

    "chat.headers": async (hookInput, output) => {
      if (hookInput?.model?.providerID !== PROVIDER) return;
      Object.assign(output.headers, sessionAffinityHeaders(hookInput?.sessionID));
    },
  };
};

/** 单测与探针脚本用；不属于公开 API。 */
export const _internal = {
  resolveOptions,
  normalizeIncomingUrl,
  guardResponse,
  loaderTargets,
  resolveAccountSettings,
  accountIdFor,
  resolveLaneVersion,
  buildDirectUsage,
  buildDirectCheckin,
  normalizeCheckIn,
  catalogFromDirect,
  modelsFromCatalog,
  fallbackModels,
  createMethods,
  findDesktopCredentials,
  startCallbackServer,
  detectDeviceRaw,
  machineFingerprint,
  parseUuid,
  sha256Hex,
  describeError,
  formatNumber,
  isZeroCost,
  parseResetTime,
  toNumber,
  trimSlash,
  ICON_DATA_URI,
  FALLBACK_SNAPSHOT_DATE,
};
