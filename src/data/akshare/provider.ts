// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * AKShare as a provider: A-share (Shanghai / Shenzhen / Beijing) quotes, daily price history and
 * instrument search. The data comes from the akshare-gateway service (public endpoints of Tencent
 * Finance, no token), addressed by AKSHARE_GATEWAY_URL; without one this provider is not added.
 *
 * The gateway serves only A-share instruments. Any other key is `unsupported`, so the chain passes
 * it to Yahoo as before. Prices are quoted as traded; daily bars are front-adjusted (qfq) by the
 * source, so `price_basis` is split_dividend_adjusted. The session under way is not a daily bar yet:
 * bars on the current day are left out until the market closes (15:00 Asia/Shanghai).
 */

import { addDays, errorText } from "../../contracts/index.js";
import { REQUEST_MS } from "../../contracts/limits.js";
import type {
  Call,
  DailyBar,
  DailyBars,
  DataProvider,
  Instrument,
  InstrumentMatch,
  Quote,
  QuoteBatch,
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
              serves: ["quotes", "priceHistory", "news"],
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
