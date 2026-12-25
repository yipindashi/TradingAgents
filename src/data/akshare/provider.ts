// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * AKShare as a provider: A-share (Shanghai / Shenzhen / Beijing) quotes, daily price history,
 * news, financial statements, company profiles, technical indicators, dividend/split history,
 * shareholder transactions and top circulating holders, and instrument search. The data comes from
 * the akshare-gateway service (public endpoints of Tencent Finance, CLS / Eastmoney / Wallstreetcn
 * news, Eastmoney F10 financials, dividends and shareholders; no token), addressed by
 * AKSHARE_GATEWAY_URL; without one this provider is not added.
 *
 * The gateway serves only A-share instruments. Any other key is `unsupported`, so the chain passes
 * it to Yahoo or Tauric as before. Prices are quoted as traded; daily bars are front-adjusted (qfq)
 * by the source, so `price_basis` is split_dividend_adjusted. The session under way is not a daily
 * bar yet: bars on the current day are left out until the market closes (15:00 Asia/Shanghai).
 */

import { addDays, errorText } from "../../contracts/index.js";
import { REQUEST_MS } from "../../contracts/limits.js";
import type {
  Call,
  DailyBar,
  DailyBars,
  DataProvider,
  INDICATORS,
  Instrument,
  InstrumentMatch,
  Profile,
  Quote,
  QuoteBatch,
  Statement,
  TechnicalsAnswer,
} from "../capabilities.js";
import { DataError } from "../errors.js";
import { parseInstrument } from "../instrument-key.js";

const NAME = "AKShare";

export type AkshareGatewayQuote = {
  symbol: string;
  code?: string;
  name?: string;
  price?: number | null;
  prevClose?: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  volume?: number | null;
  amount?: number | null;
  change?: number | null;
  changePct?: number | null;
  high52w?: number | null;
  low52w?: number | null;
  marketCap?: number | null;
  currency?: string | null;
  type?: string | null;
  time?: string | null;
  marketState?: string | null;
};

export type AkshareGatewayBar = {
  date: string;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close?: number | null;
  volume?: number | null;
};

export type AkshareGatewayArticle = {
  id: string;
  source?: string | null;
  publisher?: string | null;
  title?: string | null;
  summary?: string | null;
  content?: string | null;
  url?: string | null;
  publishedAt?: string | null;
  symbols?: string[];
};

export type AkshareGatewayStatementLine = {
  key?: string;
  label?: string;
  value?: number | null;
  unit?: string | null;
  periodStart?: string | null;
};

export type AkshareGatewayStatementPeriod = {
  periodEnd: string;
  periodName?: string | null;
  reportType?: string | null;
  noticeDate?: string | null;
  currency?: string | null;
  orgType?: string | null;
  lines?: AkshareGatewayStatementLine[];
};

export type AkshareGatewayProfile = {
  symbol?: string;
  name?: string | null;
  sector?: string | null;
  industry?: string | null;
  subIndustry?: string | null;
  country?: string | null;
  financialCurrency?: string | null;
  marketCap?: number | null;
  marketCapBasis?: string | null;
  marketCapPriceDate?: string | null;
  enterpriseValue?: number | null;
  peRatio?: number | null;
  priceToBook?: number | null;
  priceToSales?: number | null;
  profitMargin?: number | null;
  grossMargin?: number | null;
  returnOnEquity?: number | null;
  revenueGrowth?: number | null;
  earningsGrowth?: number | null;
  totalCash?: number | null;
  totalDebt?: number | null;
  debtToEquity?: number | null;
  currentRatio?: number | null;
  quickRatio?: number | null;
  sharesOutstanding?: number | null;
  floatShares?: number | null;
  employees?: number | null;
  website?: string | null;
  description?: string | null;
  reportPeriod?: string | null;
  reportType?: string | null;
};

export type AkshareGatewaySearchRow = {
  symbol: string;
  code?: string;
  name?: string;
  type?: string;
};

type HistoryEnvelope = {
  ok?: boolean;
  count?: number;
  rows?: AkshareGatewayBar[];
  notes?: string[];
  error?: string;
  fromDate?: string | null;
  through?: string | null;
  earlierEnd?: string | null;
  nextCursor?: string | null;
};

type Envelope<T> = {
  ok?: boolean;
  count?: number;
  rows?: T[];
  notes?: string[];
  error?: string;
  earlierEnd?: string | null;
  nextCursor?: string | null;
};

export type AkshareGatewayAction = {
  ex_date: string;
  action_type: string;
  value?: number | null;
  unit?: string | null;
  revised?: boolean | null;
};

export type AkshareGatewayActionsEnvelope = Envelope<AkshareGatewayAction> & {
  through?: string | null;
  stale?: boolean | null;
};

export type AkshareGatewayTechnicals = Partial<Record<(typeof INDICATORS)[number], number | null>> & {
  through?: string | null;
  last_value?: { value?: number | null; date?: string | null } | null;
  window?: {
    bars?: number | null;
    missing?: { date: string; reason?: string | null }[] | null;
    settled_through?: string | null;
  } | null;
  price_basis?: string | null;
  volume_available?: boolean | null;
  field_states?: Record<string, { reason?: string | null; retry?: string | null } | undefined> | null;
  price_vs_sma50?: string | null;
  price_vs_sma200?: string | null;
  sma50_vs_sma200?: string | null;
};

export type AkshareGatewayInsiderRow = {
  accession: string;
  transaction_date?: string | null;
  code?: string | null;
  shares?: number | null;
  security_title?: string | null;
  derivative?: boolean | null;
  price?: number | null;
  acquired_disposed?: string | null;
  owned_following?: number | null;
};

export type AkshareGatewayFiling = {
  accession: string;
  form?: string | null;
  accepted_at?: string | null;
  owners?: {
    name?: string | null;
    officer_title?: string | null;
    is_director?: boolean | null;
    is_ten_percent_owner?: boolean | null;
  }[];
};

export type AkshareGatewayTransactionsEnvelope = Envelope<AkshareGatewayInsiderRow> & {
  filings?: AkshareGatewayFiling[];
  coverage?: {
    from?: string | null;
    through?: string | null;
    complete?: boolean | null;
    complete_reason?: string | null;
  } | null;
};

export type AkshareGatewayHolderRow = {
  manager: string;
  filed?: string | null;
  form?: string | null;
  value?: number | null;
  value_unit?: string | null;
  shares?: number | null;
  shares_type?: string | null;
  put_call?: string | null;
  discretion?: string | null;
  accession: string;
};

export type AkshareGatewayHoldersEnvelope = Envelope<AkshareGatewayHolderRow> & {
  quarter?: string | null;
  complete?: boolean | null;
  quarters?: string[];
  caveats?: string[];
};

/** Venue names by exchange prefix; the key's own spelling keeps the exchange. */
const VENUE: Record<string, string> = {
  sh: "Shanghai Stock Exchange",
  sz: "Shenzhen Stock Exchange",
  bj: "Beijing Stock Exchange",
};

/**
 * The Tencent symbol (sh600519 / sz000001 / bj920002) of an A-share key, or undefined when the
 * key is not an A-share instrument. Accepts a bare 6-digit code, an exchange prefix
 * (SH600519, 600519.SH, XSHG:600519) and ignores case.
 */
export function akshareSymbol(key: string): string | undefined {
  const { kind, id } = parseInstrument(key);
  if (kind !== "security") return undefined;
  const raw = id.trim().toLowerCase();
  if (!raw) return undefined;
  // An explicit exchange: prefix (MIC) or suffix.
  const mic = /^(xshg|xsge|szse|xsze|xshe|xbjs|bse):(\d{6})$/.exec(raw);
  if (mic) {
    const ex = micEx(String(mic[1]));
    return ex ? `${ex}${String(mic[2])}` : undefined;
  }
  const suffix = /^(\d{6})\.(sh|ss|sz|sj|bj)$/.exec(raw);
  if (suffix) {
    const market = String(suffix[2]);
    const ex = market === "ss" || market === "sj" ? "sh" : market;
    return `${ex}${String(suffix[1])}`;
  }
  const prefix = /^(sh|sz|bj)[.:]?(\d{6})$/.exec(raw);
  if (prefix) return `${String(prefix[1])}${String(prefix[2])}`;
  if (/^\d{6}$/.test(raw)) {
    // Beijing codes (4/8/920) first: 920 starts with 9, which would otherwise read as Shanghai.
    if (raw.startsWith("92") || raw.startsWith("4") || raw.startsWith("8")) return `bj${raw}`;
    if (raw.startsWith("6") || raw.startsWith("9")) return `sh${raw}`;
    return `sz${raw}`;
  }
  return undefined;
}

function micEx(mic: string): string | undefined {
  switch (mic) {
    case "xshg":
    case "xsge":
      return "sh";
    case "szse":
    case "xsze":
    case "xshe":
      return "sz";
    case "xbjs":
    case "bse":
      return "bj";
    default:
      return undefined;
  }
}

function exchangeOf(symbol: string): string {
  return symbol.slice(0, 2).toLowerCase();
}

/** The date in Asia/Shanghai, and whether the market is open at `now` (Beijing time). */
export function shanghaiNow(now: Date): { date: string; minutes: number; open: boolean } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", weekday: "short" }).format(
    now,
  );
  const tradingDay = weekday !== "Sat" && weekday !== "Sun";
  const morning = minutes >= 9 * 60 + 30 && minutes <= 11 * 60 + 30;
  const afternoon = minutes >= 13 * 60 && minutes < 15 * 60;
  return { date, minutes, open: tradingDay && (morning || afternoon) };
}

export function akshareProvider(options: {
  baseURL: string;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
  timeoutMs?: number;
}) {
  const base = options.baseURL.replace(/\/+$/, "");
  const now = options.now ?? (() => new Date());
  const request = async <T>(
    path: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const query = new URLSearchParams(params).toString();
    const url = `${base}${path}${query ? `?${query}` : ""}`;
    const timeout = options.timeoutMs ?? REQUEST_MS.akshare;
    const deadline = AbortSignal.timeout(timeout);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, {
        signal: combined,
        headers: { accept: "application/json" },
      });
    } catch (cause) {
      const reason =
        (cause as { name?: string })?.name === "AbortError" ? "the request was cancelled" : errorText(cause);
      throw new DataError("unavailable", `AKShare gateway could not be reached (${reason})`, {
        source: NAME,
      });
    }
    if (!response.ok) {
      throw new DataError("unavailable", `AKShare gateway answered HTTP ${response.status}`, {
        source: NAME,
        status: response.status,
      });
    }
    let body: T;
    try {
      body = (await response.json()) as T;
    } catch (cause) {
      throw new DataError("unavailable", `AKShare gateway answer could not be read (${errorText(cause)})`, {
        source: NAME,
      });
    }
    const answer = body as { ok?: boolean; error?: string };
    if (!answer?.ok) {
      const said = answer?.error ?? "unknown error";
      // The gateway reports a request it cannot serve (an unknown code) as ok:false.
      if (/无法识别的新闻 id/.test(said))
        throw new DataError("no_data", `AKShare gateway: ${said}`, { source: NAME });
      if (/无法识别的/.test(said))
        throw new DataError("unsupported", `AKShare gateway: ${said}`, { source: NAME });
      throw new DataError("unavailable", `AKShare gateway: ${said}`, { source: NAME });
    }
    return body;
  };

  const quoteOne = async (key: string, call?: Call): Promise<Quote> => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError("unsupported", `AKShare serves A-share securities only, not ${key}`, {
        source: NAME,
      });
    const body = await request<Envelope<AkshareGatewayQuote>>("/a/quote", { symbols: symbol }, call?.signal);
    const row = body.rows?.[0];
    if (!row) throw new DataError("no_data", `AKShare gateway has no quote for ${key}`, { source: NAME });
    return toQuote(key, symbol, row);
  };

  const dailyOne = async (
    key: string,
    window: { from: string; to: string },
    call?: Call,
  ): Promise<DailyBars> => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError("unsupported", `AKShare serves A-share securities only, not ${key}`, {
        source: NAME,
      });
    // The gateway pages back from the latest bar to `start`; it is asked without `end` because the
    // source leaves the latest session out when its date is given, and the window is cut here instead.
    // A fortnight before the window shows whether the source has bars older than it.
    const probe = addDays(window.from, -14);
    const body = await request<HistoryEnvelope>("/a/kline", { symbol, start: probe }, call?.signal);
    const clock = shanghaiNow(now());
    const openToday = clock.open;
    const rows = (body.rows ?? []).filter((row) => row.date >= window.from && row.date <= window.to);
    // The session under way is not a daily bar yet; after the close today's bar is final.
    const shown: DailyBar[] = [];
    let missing = 0;
    for (const row of rows) {
      const close = row.close;
      if (typeof close !== "number" || !Number.isFinite(close) || close <= 0) {
        missing++;
        continue;
      }
      if (row.date === clock.date && openToday) continue;
      shown.push({
        date: row.date,
        open: finiteOrNull(row.open),
        high: finiteOrNull(row.high),
        low: finiteOrNull(row.low),
        close,
        volume: finiteOrNull(row.volume),
        revision: "final",
      });
    }
    const first = body.fromDate ?? undefined;
    // The source's history begins after the window: say so, and where it begins.
    const short = first !== undefined && first > window.from;
    // Any bar before the window is reachable by paging back from the day before it.
    const earlier =
      body.earlierEnd ?? (first !== undefined && first <= window.from ? addDays(window.from, -1) : null);
    return {
      instrument: instrumentOf(key, symbol, undefined),
      price_basis: "split_dividend_adjusted",
      bars: shown,
      coverage: {
        from: shown[0]?.date ?? null,
        through: shown.at(-1)?.date ?? null,
        complete: short ? false : null,
        ...(short ? { complete_reason: "insufficient_history", history_from: first } : {}),
        missing_sessions: missing,
      },
      earlier_end: short ? null : earlier,
    };
  };

  const articles = async (
    ask: {
      symbol?: string;
      query?: string;
      since?: string;
      until?: string;
      limit: number;
      after?: string;
      topic?: string;
      eventType?: string;
      sentiment?: string;
      impact?: string;
    },
    call?: Call,
  ) => {
    // The gateway's news covers A-shares and has no topic/sentiment filters; such a request is
    // passed on to a source that does.
    if (ask.topic || ask.eventType || ask.sentiment || ask.impact)
      throw new DataError(
        "unsupported",
        "AKShare news has no topic, event-type, sentiment or impact filter; ask again without those filters",
        { source: NAME },
      );
    // A symbol outside the A-shares is passed on to the next source.
    let symbol = "";
    if (ask.symbol) {
      const mapped = akshareSymbol(ask.symbol);
      if (!mapped)
        throw new DataError("unsupported", `AKShare news covers A-share securities only, not ${ask.symbol}`, {
          source: NAME,
        });
      symbol = mapped;
    }
    const params: Record<string, string> = { limit: String(ask.limit) };
    if (symbol) params.symbol = symbol;
    if (ask.query) params.query = ask.query;
    if (ask.since) params.since = ask.since;
    if (ask.until) params.until = ask.until;
    if (ask.after) params.after = ask.after;
    const body = await request<Envelope<AkshareGatewayArticle>>("/a/news", params, call?.signal);
    return {
      articles: (body.rows ?? []).map((row) => ({
        id: row.id,
        title: row.title ?? null,
        publisher: row.publisher ?? null,
        url: row.url ?? null,
        published_at: row.publishedAt ?? null,
        time_kind: "published",
        annotations: { summary: row.summary ?? null, sentiment: null, impact: null },
      })),
      next_cursor: body.nextCursor ?? null,
    };
  };

  const article = async (id: string, call?: Call) => {
    const body = await request<Envelope<AkshareGatewayArticle>>("/a/news/article", { id }, call?.signal);
    const row = body.rows?.[0];
    if (!row) throw new DataError("no_data", `AKShare gateway has no article ${id}`, { source: NAME });
    return {
      id: row.id,
      title: row.title ?? null,
      publisher: row.publisher ?? null,
      url: row.url ?? null,
      published_at: row.publishedAt ?? null,
      available_at: row.publishedAt ?? null,
      time_kind: "published",
      word_count: row.content ? row.content.length : null,
      // The gateway's detail carries the article body; the contract shows it as the summary points.
      annotations: { summary: row.content || row.summary || null, sentiment: null, impact: null },
      topics: [],
      instruments: [],
      events: [],
      figures: [],
      quotations: [],
    };
  };

  const statement = async (
    key: string,
    query: {
      statement: "income_statement" | "balance_sheet" | "cash_flow";
      periodType: "quarterly" | "annual";
      limit: number;
      after?: string;
    },
    call?: Call,
  ): Promise<Statement> => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError("unsupported", `AKShare statements cover A-share securities only, not ${key}`, {
        source: NAME,
      });
    const params: Record<string, string> = {
      symbol,
      statement: query.statement,
      period_type: query.periodType,
      limit: String(query.limit),
    };
    if (query.after) params.after = query.after;
    const body = await request<Envelope<AkshareGatewayStatementPeriod>>(
      "/a/financials",
      params,
      call?.signal,
    );
    const rows = body.rows ?? [];
    if (!rows.length)
      throw new DataError(
        "no_data",
        `AKShare has no ${query.statement.replaceAll("_", " ")} for ${key} (funds and ETFs have none)`,
        { source: NAME },
      );
    // The gateway's reports are Eastmoney F10 filings; each period is named by its report (一季报, 年报...).
    const filer = `CN${symbol.slice(2)}`;
    return {
      instrument: instrumentOf(key, symbol, undefined),
      periods: rows.map((period) => ({
        period_end: period.periodEnd,
        lines: (period.lines ?? []).map((line) => ({
          line: line.label || line.key || "",
          value: finiteOrNull(line.value),
          unit: line.unit ?? null,
          period_start: line.periodStart ?? null,
          field_states: null,
          sources: [
            {
              accession: `EM-F10-${period.periodEnd}`,
              form: period.reportType || "定期报告",
              accepted_at: period.noticeDate ?? null,
              cik: filer,
              predecessor: false,
            },
          ],
        })),
      })),
      succession: { registrants: [{ cik: filer, complete: true }], stop: null },
      next_cursor: body.nextCursor ?? null,
    };
  };

  const technicals = async (key: string, call?: Call): Promise<TechnicalsAnswer> => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError("unsupported", `AKShare technicals cover A-share securities only, not ${key}`, {
        source: NAME,
      });
    const body = await request<Envelope<AkshareGatewayTechnicals>>("/a/technicals", { symbol }, call?.signal);
    const row = body.rows?.[0];
    if (!row || typeof row.through !== "string")
      throw new DataError(
        "no_data",
        `AKShare has no technical indicators for ${key} yet (not enough daily bars)`,
        {
          source: NAME,
        },
      );
    return {
      instrument: instrumentOf(key, symbol, undefined),
      through: row.through ?? null,
      last_value: row.last_value ?? null,
      window: {
        bars: row.window?.bars ?? null,
        missing: row.window?.missing ?? [],
        settled_through: row.window?.settled_through ?? null,
      },
      price_basis: row.price_basis ?? null,
      volume_available: row.volume_available ?? null,
      field_states: row.field_states ?? null,
      price_vs_sma50: row.price_vs_sma50 ?? null,
      price_vs_sma200: row.price_vs_sma200 ?? null,
      sma50_vs_sma200: row.sma50_vs_sma200 ?? null,
      rsi: finiteOrNull(row.rsi),
      macd: finiteOrNull(row.macd),
      macd_signal: finiteOrNull(row.macd_signal),
      macd_histogram: finiteOrNull(row.macd_histogram),
      sma_50: finiteOrNull(row.sma_50),
      sma_200: finiteOrNull(row.sma_200),
      ema_10: finiteOrNull(row.ema_10),
      ema_50: finiteOrNull(row.ema_50),
      bb_upper: finiteOrNull(row.bb_upper),
      bb_middle: finiteOrNull(row.bb_middle),
      bb_lower: finiteOrNull(row.bb_lower),
      atr: finiteOrNull(row.atr),
      atr_5: finiteOrNull(row.atr_5),
      stochastic_k: finiteOrNull(row.stochastic_k),
      stochastic_d: finiteOrNull(row.stochastic_d),
      cci: finiteOrNull(row.cci),
      adx: finiteOrNull(row.adx),
      z_score_75: finiteOrNull(row.z_score_75),
      roc: finiteOrNull(row.roc),
      mfi: finiteOrNull(row.mfi),
      vwma: finiteOrNull(row.vwma),
      pvo: finiteOrNull(row.pvo),
    };
  };

  const corporateActions = async (key: string, call?: Call) => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError(
        "unsupported",
        `AKShare corporate actions cover A-share securities only, not ${key}`,
        {
          source: NAME,
        },
      );
    const body = await request<AkshareGatewayActionsEnvelope>(
      "/a/corporate-actions",
      { symbol },
      call?.signal,
    );
    return {
      instrument: instrumentOf(key, symbol, undefined),
      actions: (body.rows ?? [])
        .map((row) => ({
          ex_date: row.ex_date,
          action_type: row.action_type,
          value: finiteOrNull(row.value),
          unit: row.unit ?? null,
          revised: row.revised === true,
        }))
        .sort((a, b) => b.ex_date.localeCompare(a.ex_date)),
      through: body.through ?? null,
      stale: body.stale ?? null,
    };
  };

  const insiderTransactions = async (
    key: string,
    query: { limit: number; start?: string; end?: string; codes?: string[]; after?: string },
    call?: Call,
  ) => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError("unsupported", `AKShare ownership covers A-share securities only, not ${key}`, {
        source: NAME,
      });
    const params: Record<string, string> = { symbol, limit: String(query.limit) };
    if (query.start) params.start = query.start;
    if (query.end) params.end = query.end;
    if (query.codes?.length) params.codes = query.codes.join(",");
    if (query.after) params.after = query.after;
    const body = await request<AkshareGatewayTransactionsEnvelope>(
      "/a/ownership/transactions",
      params,
      call?.signal,
    );
    const filings = body.filings ?? [];
    const ordered = (body.rows ?? []).map((row) => ({
      accession: row.accession,
      transaction_date: row.transaction_date ?? null,
      code: row.code ?? null,
      shares: finiteOrNull(row.shares),
      security_title: row.security_title ?? null,
      derivative: row.derivative === true,
      price: finiteOrNull(row.price),
      acquired_disposed: row.acquired_disposed ?? null,
      owned_following: finiteOrNull(row.owned_following),
    }));
    return {
      instrument: instrumentOf(key, symbol, undefined),
      filings: filings.map((filing) => ({
        accession: filing.accession,
        form: filing.form ?? null,
        accepted_at: filing.accepted_at ?? null,
        owners: filing.owners ?? [],
      })),
      coverage: body.coverage ?? null,
      data: ordered,
      next_cursor: body.nextCursor ?? null,
    };
  };

  const holders = async (
    key: string,
    query: { limit: number; quarter?: string; after?: string },
    call?: Call,
  ) => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError("unsupported", `AKShare ownership covers A-share securities only, not ${key}`, {
        source: NAME,
      });
    const params: Record<string, string> = { symbol, limit: String(query.limit) };
    if (query.quarter) params.quarter = query.quarter;
    if (query.after) params.after = query.after;
    const body = await request<AkshareGatewayHoldersEnvelope>("/a/ownership/holders", params, call?.signal);
    return {
      instrument: instrumentOf(key, symbol, undefined),
      quarter: body.quarter ?? null,
      complete: body.complete ?? null,
      quarters: body.quarters ?? [],
      caveats: body.caveats ?? [],
      holders: (body.rows ?? []).map((row) => ({
        manager: row.manager,
        filed: row.filed ?? null,
        form: row.form ?? null,
        value: finiteOrNull(row.value),
        value_unit: row.value_unit ?? null,
        shares: finiteOrNull(row.shares),
        shares_type: row.shares_type ?? null,
        put_call: row.put_call ?? null,
        discretion: row.discretion ?? null,
        accession: row.accession,
      })),
      next_cursor: body.nextCursor ?? null,
    };
  };

  const profile = async (key: string, call?: Call): Promise<Profile> => {
    const symbol = akshareSymbol(key);
    if (!symbol)
      throw new DataError("unsupported", `AKShare profiles cover A-share securities only, not ${key}`, {
        source: NAME,
      });
    const body = await request<Envelope<AkshareGatewayProfile>>("/a/profile", { symbol }, call?.signal);
    const row = body.rows?.[0];
    if (!row)
      throw new DataError("no_data", `AKShare has no company profile for ${key} (funds and ETFs have none)`, {
        source: NAME,
      });
    const ex = exchangeOf(symbol);
    const industry = row.industry ?? null;
    const parts = industry
      ? industry
          .split("-")
          .map((part) => part.trim())
          .filter(Boolean)
      : [];
    return {
      instrument: {
        key,
        name: row.name ?? null,
        currency: row.financialCurrency ?? "CNY",
        venue: VENUE[ex] ?? null,
        listing: { state: "listed" },
        classification: { instrument_type: "stock" },
      },
      field_states: null,
      dataset_status: { complete: true, complete_reason: null },
      sector: row.sector ?? null,
      industry_group: parts.length > 1 ? (parts[1] ?? null) : null,
      industry: parts.length > 1 ? parts.slice(1).join("-") : industry,
      sub_industry: row.subIndustry ?? (parts.length > 1 ? (parts[parts.length - 1] ?? null) : null),
      country: row.country ?? null,
      financial_currency: row.financialCurrency ?? "CNY",
      market_cap: finiteOrNull(row.marketCap),
      market_cap_basis: row.marketCapBasis ?? null,
      market_cap_price_date: row.marketCapPriceDate ?? null,
      enterprise_value: finiteOrNull(row.enterpriseValue),
      pe_ratio: finiteOrNull(row.peRatio),
      price_to_book: finiteOrNull(row.priceToBook),
      price_to_sales: finiteOrNull(row.priceToSales),
      profit_margin: finiteOrNull(row.profitMargin),
      return_on_equity: finiteOrNull(row.returnOnEquity),
      revenue_growth: finiteOrNull(row.revenueGrowth),
      earnings_growth: finiteOrNull(row.earningsGrowth),
      total_cash: finiteOrNull(row.totalCash),
      total_debt: finiteOrNull(row.totalDebt),
      debt_to_equity: finiteOrNull(row.debtToEquity),
      current_ratio: finiteOrNull(row.currentRatio),
      quick_ratio: finiteOrNull(row.quickRatio),
      shares_outstanding: finiteOrNull(row.sharesOutstanding),
      float_shares: finiteOrNull(row.floatShares),
      employees: finiteOrNull(row.employees),
      website: row.website ?? null,
      description: row.description ?? null,
    };
  };

  return {
    name: NAME,
    capabilities: {
      quotes: {
        quote: quoteOne,
        many: async (keys: readonly string[], call?: Call): Promise<QuoteBatch> => {
          const quotes: QuoteBatch["quotes"] = [];
          const errors: QuoteBatch["errors"] = [];
          const mapped = new Map<string, string>();
          const served: string[] = [];
          for (const key of keys) {
            const symbol = akshareSymbol(key);
            if (!symbol) {
              errors.push({
                instrument: key,
                message: `AKShare serves A-share securities only, not ${key}`,
                kind: "unsupported",
              });
              continue;
            }
            mapped.set(symbol, key);
            if (!served.includes(symbol)) served.push(symbol);
          }
          if (!served.length) return { quotes, errors };
          let body: Envelope<AkshareGatewayQuote>;
          try {
            body = await request<Envelope<AkshareGatewayQuote>>(
              "/a/quote",
              { symbols: served.join(",") },
              call?.signal,
            );
          } catch (error) {
            // Whole batch failed at the source: one error per instrument, kind passed on.
            const kind = error instanceof DataError ? error.kind : "unavailable";
            const message = errorText(error);
            for (const symbol of served) {
              errors.push({ instrument: mapped.get(symbol) as string, message, kind });
            }
            return { quotes, errors };
          }
          const bySymbol = new Map((body.rows ?? []).map((row) => [row.symbol.toLowerCase(), row]));
          for (const symbol of served) {
            const key = mapped.get(symbol) as string;
            const row = bySymbol.get(symbol);
            if (!row) {
              errors.push({
                instrument: key,
                message: `AKShare gateway has no quote for ${key}`,
                kind: "no_data",
              });
              continue;
            }
            quotes.push({ instrument: key, quote: toQuote(key, symbol, row) });
          }
          return { quotes, errors };
        },
      },
      priceHistory: {
        daily: dailyOne,
        dailyPair: async ([first, second], window, call?) => [
          await dailyOne(first, window, call),
          await dailyOne(second, window, call),
        ],
      },
      news: {
        articles,
        article,
      },
      statements: {
        statement,
      },
      profiles: {
        profile,
      },
      technicals: {
        latest: technicals,
      },
      corporateActions: {
        list: corporateActions,
      },
      ownership: {
        transactions: insiderTransactions,
        holders,
      },
      instruments: {
        search: async (query: string, kind: string | undefined, call?: Call): Promise<InstrumentMatch[]> => {
          if (kind !== undefined && kind !== "security") {
            throw new DataError("unsupported", `AKShare serves listed securities only, not ${kind}`, {
              source: NAME,
            });
          }
          const body = await request<Envelope<AkshareGatewaySearchRow>>(
            "/a/search",
            { q: query, limit: "10" },
            call?.signal,
          );
          return (body.rows ?? []).map((row) => {
            const key = `${row.symbol.slice(0, 2).toUpperCase()}${row.symbol.slice(2)}`;
            return {
              key,
              name: row.name ?? null,
              type: row.type ?? "stock",
              listing_state: "listed",
              serves:
                (row.type ?? "stock") === "stock"
                  ? [
                      "quotes",
                      "priceHistory",
                      "news",
                      "statements",
                      "profiles",
                      "technicals",
                      "corporateActions",
                      "ownership",
                    ]
                  : ["quotes", "priceHistory", "news", "technicals"],
            };
          });
        },
      },
    },
  } satisfies DataProvider;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function instrumentOf(key: string, symbol: string, row: AkshareGatewayQuote | undefined): Instrument {
  const ex = exchangeOf(symbol);
  return {
    key,
    name: row?.name ?? null,
    currency: row?.currency ?? "CNY",
    venue: VENUE[ex] ?? null,
    listing: { state: "listed" },
    classification: { instrument_type: row?.type ? normalizeType(row.type) : "stock" },
  };
}

function normalizeType(raw: string): string {
  const t = raw.toUpperCase();
  if (t.startsWith("GP-A") || t === "GP") return "stock";
  if (t.startsWith("ETF")) return "etf";
  if (t.startsWith("ZS")) return "index";
  if (t.startsWith("LOF")) return "fund";
  return raw.toLowerCase();
}

function toQuote(key: string, symbol: string, row: AkshareGatewayQuote): Quote {
  const regular = (row.marketState ?? "").toLowerCase() === "regular";
  const sessionDate = typeof row.time === "string" && row.time.length >= 10 ? row.time.slice(0, 10) : null;
  return {
    instrument: instrumentOf(key, symbol, row),
    quote_kind: regular ? "last" : "last_close",
    price: finiteOrNull(row.price),
    price_basis: "as traded",
    price_time: row.time ?? null,
    session_date: sessionDate,
    market_state: regular ? "regular" : "closed",
    previous_close: finiteOrNull(row.prevClose),
    change: finiteOrNull(row.change),
    change_percent: finiteOrNull(row.changePct),
    day: {
      open: finiteOrNull(row.open),
      high: finiteOrNull(row.high),
      low: finiteOrNull(row.low),
      volume: finiteOrNull(row.volume),
    },
    range_52w: { low: finiteOrNull(row.low52w), high: finiteOrNull(row.high52w) },
    market_cap: finiteOrNull(row.marketCap),
  };
}
