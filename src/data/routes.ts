// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The one place that says which providers serve each capability, in order: Tauric first, then Yahoo
 * where Yahoo serves it (quotes and daily price history); prediction-market odds come from Polymarket.
 * A provider that is not configured, or does not implement the method asked, is skipped.
 */
import type { Capability } from "./capabilities.js";

export type ProviderName = "tauric" | "akshare" | "yahoo" | "polymarket";

export const ROUTES: { readonly [Name in Capability]: readonly ProviderName[] } = {
  quotes: ["tauric", "akshare", "yahoo"],
  priceHistory: ["tauric", "akshare", "yahoo"],
  statements: ["tauric", "akshare"],
  filings: ["tauric"],
  // The free multi-source news feed (CLS / Eastmoney / Wallstreetcn) comes first; Tauric's annotated
  // news stays behind it for requests the free feed cannot narrow (topic, event type, tone, impact).
  news: ["akshare", "tauric"],
  profiles: ["tauric", "akshare"],
  // A-share shareholder announcements and top circulating holders, dividends/splits and daily-bar
  // technical indicators come from the free AKShare gateway first; Tauric stays behind it for US listings.
  ownership: ["akshare", "tauric"],
  corporateActions: ["akshare", "tauric"],
  technicals: ["akshare", "tauric"],
  macroSeries: ["tauric"],
  instruments: ["tauric", "akshare"],
  syntheses: ["tauric"],
  crossSections: ["tauric"],
  markets: ["tauric"],
  predictionMarkets: ["polymarket"],
};
