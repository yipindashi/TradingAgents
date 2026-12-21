#!/usr/bin/env node

// TradingAgents Web UI server.
// Wraps `tradingagents --prompt=... --json` as a streaming research console.
// Zero npm dependencies: Node 22+ built-ins only.

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import { promises as fs, mkdirSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");

const PORT = Number(process.env.PORT || process.env.WEB_PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const BIN = process.env.TRADINGAGENTS_BIN || "tradingagents";
const HOME = process.env.TRADINGAGENTS_HOME || path.join(os.homedir(), ".tauric", "tradingagents");
const DATA_DIR = process.env.WEB_DATA_DIR || path.join(HOME, "web");
const CONV_DIR = path.join(DATA_DIR, "conversations");
const WEB_TOKEN = process.env.WEB_TOKEN || "";
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_RUNS || 3);
const KEEP_RUNS_MS = 15 * 60 * 1000;

mkdirSync(CONV_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

function sendJson(res, code, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("请求体过大"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("JSON 解析失败"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    let val = part.slice(idx + 1).trim();
    try {
      val = decodeURIComponent(val);
    } catch {}
    out[key] = val;
  }
  return out;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Citations (ported from src/contracts/citations.ts)
// ---------------------------------------------------------------------------

const ITEM = String.raw`e[1-9]\d*(?:\s*[-\u2013\u2014]\s*e[1-9]\d*)?`;
const GROUP = new RegExp(String.raw`\[\s*(${ITEM}(?:\s*[,;]\s*${ITEM})*)\s*\]`, "g");

function idsOf(group, exists) {
  return group.split(/[,;]/).flatMap((item) => {
    const [from, to] = item.split(/[-\u2013\u2014]/).map((end) => end.trim());
    if (!from) return [];
    if (!to) return [from];
    const [a, b] = [Number(from.slice(1)), Number(to.slice(1))];
    const step = a <= b ? 1 : -1;
    const ids = [from];
    for (let n = a + step; n !== b; n += step) if (exists(`e${n}`)) ids.push(`e${n}`);
    if (b !== a) ids.push(to);
    return ids;
  });
}

function numberCitations(text, sources) {
  const numbers = new Map((sources || []).map((source) => [source.id, source.n]));
  return String(text || "").replace(new RegExp(String.raw`\s?${GROUP.source}`, "g"), (whole, group) => {
    const known = [
      ...new Set(
        idsOf(group, (id) => numbers.has(id))
          .map((id) => numbers.get(id))
          .filter((n) => n !== undefined),
      ),
    ];
    const space = whole.startsWith("[") ? "" : whole[0];
    return known.length ? `${space}[${known.join(", ")}]` : "";
  });
}

function sourceLine(source) {
  if (source.tool === "run_agent") return `[${source.n}] ${source.source} report`;
  const about = [source.source, ...(source.asOf ? [`as of ${source.asOf}`] : [])].join(", ");
  return `[${source.n}] ${source.tool}${source.label ? ` ${source.label}` : ""} (${about})`;
}

// ---------------------------------------------------------------------------
// Conversation storage
// ---------------------------------------------------------------------------

const convs = new Map(); // id -> conversation
const saveTimers = new Map();
const saveChains = new Map();
const runs = new Map(); // runId -> run
const activeByConv = new Map(); // convId -> runId

function makeTitle(question) {
  const clean = String(question || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "新对话";
  return clean.length > 42 ? `${clean.slice(0, 42)}…` : clean;
}

async function saveNow(conv) {
  conv.updatedAt = nowIso();
  const prev = saveChains.get(conv.id) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(CONV_DIR, { recursive: true });
      const tmp = path.join(CONV_DIR, `.${conv.id}.${process.pid}.tmp`);
      await fs.writeFile(tmp, JSON.stringify(conv));
      await fs.rename(tmp, path.join(CONV_DIR, `${conv.id}.json`));
    });
  saveChains.set(conv.id, next);
  return next;
}

function scheduleSave(conv, delay = 500) {
  const prev = saveTimers.get(conv.id);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    saveTimers.delete(conv.id);
    saveNow(conv).catch((err) => console.error("save conversation failed:", err));
  }, delay);
  if (typeof timer.unref === "function") timer.unref();
  saveTimers.set(conv.id, timer);
}

function validId(id) {
  return /^[A-Za-z0-9_-]{1,80}$/.test(id);
}

async function getConversation(id) {
  if (!validId(id)) return null;
  if (convs.has(id)) return convs.get(id);
  let raw;
  try {
    raw = await fs.readFile(path.join(CONV_DIR, `${id}.json`), "utf8");
  } catch {
    return null;
  }
  let conv;
  try {
    conv = JSON.parse(raw);
  } catch {
    return null;
  }
  conv.id = conv.id || id;
  conv.title = conv.title || "新对话";
  conv.turns = Array.isArray(conv.turns) ? conv.turns : [];
  conv.createdAt = conv.createdAt || nowIso();
  conv.updatedAt = conv.updatedAt || conv.createdAt;
  // A turn still marked running after a server restart can no longer be attached to.
  if (!activeByConv.has(conv.id)) {
    for (const turn of conv.turns) {
      if (turn.status === "running") {
        turn.status = "failed";
        turn.error = { kind: "internal", message: "服务重启，运行已中断。请重新提问。" };
        delete turn.runId;
      }
      turn.events = Array.isArray(turn.events) ? turn.events : [];
    }
  }
  convs.set(conv.id, conv);
  return conv;
}

function summaryOf(conv) {
  return {
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    turnCount: conv.turns.length,
    model: conv.model || "",
    active: activeByConv.has(conv.id),
  };
}

async function listConversations() {
  let files = [];
  try {
    files = await fs.readdir(CONV_DIR);
  } catch {}
  const out = [];
  for (const f of files) {
    if (!f.endsWith(".json") || f.startsWith(".")) continue;
    const conv = await getConversation(f.slice(0, -5));
    if (conv) out.push(summaryOf(conv));
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return out;
}

function compactEvents(events) {
  const out = [];
  for (const env of events || []) {
    const type = env?.event?.type;
    if ((type === "model.text.delta" || type === "model.reasoning.delta") && env.event.text) {
      const last = out[out.length - 1];
      if (last && last.event.type === type && last.run === env.run && last.turn === env.turn) {
        last.event = { ...last.event, text: last.event.text + env.event.text };
        continue;
      }
      out.push({ ...env, event: { ...env.event } });
      continue;
    }
    out.push(env);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Runs: spawn `tradingagents --prompt=... --json`
// ---------------------------------------------------------------------------

function sseSend(res, id, event, data) {
  try {
    res.write(
      `${id !== null && id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
    );
  } catch {}
}

function broadcastEnvelope(run, idx, env) {
  for (const res of run.subs) sseSend(res, idx, "envelope", env);
}

function broadcastLog(run, text) {
  run.logs.push(text);
  if (run.logs.length > 300) run.logs.shift();
  for (const res of run.subs) sseSend(res, null, "log", { text });
}

function handleEnvelope(run, conv, turn, env) {
  const idx = run.events.length;
  run.events.push(env);
  turn.events.push(env);
  const ev = env.event || {};
  const type = ev.type || "unknown";
  if (env.session && conv.sessionId !== env.session) conv.sessionId = env.session;
  let structural = true;
  switch (type) {
    case "session.started":
      conv.model = ev.model || conv.model;
      conv.version = ev.version || conv.version;
      break;
    case "turn.completed":
      turn.status = "completed";
      turn.answer = ev.answer ?? "";
      turn.sources = Array.isArray(ev.sources) ? ev.sources : [];
      if (Array.isArray(ev.missingCitations) && ev.missingCitations.length)
        turn.missingCitations = ev.missingCitations;
      turn.usage = ev.usage || turn.usage || null;
      turn.durationMs = typeof ev.durationMs === "number" ? ev.durationMs : turn.durationMs;
      break;
    case "turn.cancelled":
      turn.status = "cancelled";
      break;
    case "turn.failed":
      turn.status = "failed";
      turn.error = ev.error || { kind: "internal", message: "运行失败" };
      break;
    case "model.text.delta":
    case "model.reasoning.delta":
      structural = false;
      break;
    default:
      break;
  }
  broadcastEnvelope(run, idx, env);
  if (structural) scheduleSave(conv, 600);
}

function finishRun(run, conv, turn, code, signal) {
  if (run.done) return;
  run.done = true;
  run.exitCode = code ?? -1;
  if (!turn.status || turn.status === "running") {
    if (run.cancelRequested || code === 130 || signal === "SIGTERM" || signal === "SIGINT") {
      turn.status = "cancelled";
    } else if (code === 0) {
      turn.status = "completed";
    } else {
      const tail = run.logs.slice(-6).join("\n").trim();
      turn.status = "failed";
      turn.error = {
        kind: "internal",
        message: tail || `tradingagents 进程退出（退出码 ${code}${signal ? `，信号 ${signal}` : ""}）`,
      };
    }
  }
  if (code === 3) turn.capped = true;
  turn.finishedAt = nowIso();
  turn.events = compactEvents(turn.events);
  run.status = turn.status;
  run.endPayload = {
    status: turn.status,
    exitCode: code ?? -1,
    signal: signal || null,
    error: turn.error || null,
    capped: Boolean(turn.capped),
  };
  activeByConv.delete(conv.id);
  saveNow(conv).catch((err) => console.error("save conversation failed:", err));
  for (const res of run.subs) {
    sseSend(res, null, "end", run.endPayload);
    try {
      res.end();
    } catch {}
  }
  run.subs.clear();
  const timer = setTimeout(() => {
    if (runs.get(run.runId)?.done) runs.delete(run.runId);
  }, KEEP_RUNS_MS);
  if (typeof timer.unref === "function") timer.unref();
}

function startRun(conv, question) {
  const turn = {
    id: uid(),
    question,
    askedAt: nowIso(),
    status: "running",
    events: [],
  };
  conv.turns.push(turn);
  if (!conv.title || conv.title === "新对话") conv.title = makeTitle(question);
  const runId = uid();
  const args = [`--prompt=${question}`, "--json"];
  if (conv.sessionId) args.push(`--resume=${conv.sessionId}`);

  let child;
  try {
    child = spawn(BIN, args, {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    turn.status = "failed";
    turn.error = { kind: "internal", message: `无法启动 tradingagents：${err.message}` };
    scheduleSave(conv, 0);
    const run = { runId, events: [], logs: [], subs: new Set(), done: true, status: "failed" };
    return { runId, turn, run };
  }

  const run = {
    runId,
    convId: conv.id,
    turnId: turn.id,
    child,
    events: [],
    logs: [],
    subs: new Set(),
    done: false,
    status: "running",
    exitCode: null,
    startedAt: nowIso(),
    cancelRequested: false,
  };
  runs.set(runId, run);
  activeByConv.set(conv.id, runId);
  turn.runId = runId;
  scheduleSave(conv, 0);

  let stdoutBuf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk;
    for (;;) {
      const idx = stdoutBuf.indexOf("\n");
      if (idx < 0) break;
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let env;
      try {
        env = JSON.parse(line);
      } catch {
        broadcastLog(run, line);
        continue;
      }
      if (!env || typeof env !== "object" || !env.event || typeof env.event.type !== "string") {
        broadcastLog(run, line);
        continue;
      }
      handleEnvelope(run, conv, turn, env);
    }
  });

  let stderrBuf = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk;
    for (;;) {
      const idx = stderrBuf.indexOf("\n");
      if (idx < 0) break;
      const line = stderrBuf.slice(0, idx).trimEnd();
      stderrBuf = stderrBuf.slice(idx + 1);
      if (line.trim()) broadcastLog(run, line);
    }
  });

  child.on("error", (err) => {
    if (run.done) return;
    turn.status = "failed";
    turn.error = { kind: "internal", message: `无法启动 tradingagents：${err.message}` };
    finishRun(run, conv, turn, -1, null);
  });
  child.on("close", (code, signal) => {
    if (stderrBuf.trim()) broadcastLog(run, stderrBuf.trim());
    if (stdoutBuf.trim()) broadcastLog(run, stdoutBuf.trim());
    finishRun(run, conv, turn, code, signal);
  });

  return { runId, turn, run };
}

function activeRunCount() {
  let n = 0;
  for (const id of activeByConv.values()) {
    const run = runs.get(id);
    if (run && !run.done) n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// Markdown export
// ---------------------------------------------------------------------------

function summarizeAgentsAndTools(turn) {
  const runsById = new Map();
  const plan = [];
  let latestPlan = null;
  for (const env of turn.events || []) {
    const ev = env.event || {};
    const rid = env.run || "";
    if (rid && !runsById.has(rid)) {
      runsById.set(rid, {
        id: rid,
        label: "",
        agent: "",
        tier: "",
        status: "running",
        callId: null,
        tools: [],
      });
    }
    const r = rid ? runsById.get(rid) : null;
    switch (ev.type) {
      case "agent.started":
        if (r) {
          r.label = ev.label || ev.agent || rid;
          r.agent = ev.agent || "";
          r.tier = ev.tier || "";
          r.callId = ev.call || null;
        }
        break;
      case "agent.completed":
        if (r) r.status = "completed";
        break;
      case "agent.failed":
        if (r) r.status = "failed";
        break;
      case "agent.capped":
        if (r) r.status = "capped";
        break;
      case "plan.updated":
        latestPlan = ev.steps || [];
        break;
      case "tool.called":
        if (r)
          r.tools.push({
            call: ev.call,
            label: ev.label || ev.name,
            kind: ev.kind || "",
            status: "running",
            summary: "",
          });
        break;
      case "tool.completed":
        if (r) {
          const t = r.tools.find((x) => x.call === ev.call);
          if (t) {
            t.status = "completed";
            t.summary = ev.summary || "";
          }
        }
        break;
      case "tool.failed":
        if (r) {
          const t = r.tools.find((x) => x.call === ev.call);
          if (t) {
            t.status = "failed";
            t.summary = ev.error?.message || "失败";
          }
        }
        break;
    }
  }
  if (latestPlan) plan.push(...latestPlan.map((s) => ({ text: s.text, status: s.status })));
  const agents = [];
  const tools = [];
  for (const r of runsById.values()) {
    if (r.callId) agents.push({ label: r.label, tier: r.tier, status: r.status });
    for (const t of r.tools) {
      if (t.kind === "agent") continue;
      tools.push({ label: t.label, kind: t.kind, status: t.status, summary: t.summary });
    }
  }
  return { plan, agents, tools };
}

function exportMarkdown(conv) {
  const out = [];
  out.push(`# TradingAgents 研究记录：${conv.title || "未命名"}`, "");
  out.push(`- 会话 ID：${conv.id}`);
  out.push(`- 创建时间：${conv.createdAt}`);
  if (conv.model) out.push(`- 模型：${conv.model}`);
  out.push(`- 对话轮数：${conv.turns.length}`, "");
  for (let i = 0; i < conv.turns.length; i++) {
    const turn = conv.turns[i];
    out.push("---", "", `## ${i + 1}. ${turn.question}`, "");
    const meta = [`提问时间：${turn.askedAt}`, `状态：${turn.status}`];
    if (turn.durationMs) meta.push(`用时：${(turn.durationMs / 1000).toFixed(1)} 秒`);
    if (turn.usage) meta.push(`输入 ${turn.usage.inputTokens} / 输出 ${turn.usage.outputTokens} tokens`);
    out.push(`> ${meta.join(" · ")}`, "");
    const { plan, agents, tools } = summarizeAgentsAndTools(turn);
    if (plan.length) {
      out.push("### 研究计划", "");
      for (const step of plan) out.push(`- [${step.status === "done" ? "x" : " "}] ${step.text}`);
      out.push("");
    }
    if (agents.length) {
      out.push("### 子 Agent", "");
      for (const a of agents) out.push(`- ${a.label}${a.tier ? `（${a.tier}）` : ""}：${a.status}`);
      out.push("");
    }
    if (tools.length) {
      out.push("<details><summary>工具调用记录</summary>", "");
      for (const t of tools)
        out.push(`- \`${t.label}\`（${t.kind || "tool"}，${t.status}）${t.summary ? `：${t.summary}` : ""}`);
      out.push("", "</details>", "");
    }
    if (turn.answer) {
      out.push("### 回答", "", numberCitations(turn.answer, turn.sources || []), "");
    }
    if (Array.isArray(turn.sources) && turn.sources.length) {
      out.push("### 来源", "");
      for (const s of turn.sources) out.push(sourceLine(s));
      out.push("");
    }
    if (turn.error?.message) out.push("### 错误", "", turn.error.message, "");
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

let versionCache;
function getBinaryVersion() {
  if (versionCache !== undefined) return Promise.resolve(versionCache);
  return new Promise((resolve) => {
    execFile(BIN, ["--version"], { timeout: 5000 }, (err, stdout) => {
      versionCache = err ? "" : String(stdout || "").trim();
      resolve(versionCache);
    });
  });
}

function isAuthed(req, url) {
  if (!WEB_TOKEN) return true;
  const cookie = parseCookies(req.headers.cookie || "");
  const candidates = [
    cookie.ta_auth,
    req.headers["x-auth-token"],
    String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""),
    url.searchParams.get("token"),
  ];
  return candidates.some((v) => v && safeEqual(v, WEB_TOKEN));
}

function handleStream(req, res, run) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  let start = 0;
  const lastId = req.headers["last-event-id"];
  if (lastId !== undefined && /^\d+$/.test(String(lastId))) start = Number(lastId) + 1;
  for (let i = Math.max(0, start); i < run.events.length; i++) sseSend(res, i, "envelope", run.events[i]);
  if (run.done) {
    sseSend(res, null, "end", run.endPayload || { status: run.status, exitCode: run.exitCode });
    res.end();
    return;
  }
  run.subs.add(res);
  const heartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {}
  }, 15000);
  if (typeof heartbeat.unref === "function") heartbeat.unref();
  const cleanup = () => {
    clearInterval(heartbeat);
    run.subs.delete(res);
  };
  req.on("close", cleanup);
  req.on("error", cleanup);
}

const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const p = url.pathname;
    const method = req.method || "GET";

    if (p === "/api/health") return sendJson(res, 200, { ok: true });

    if (method === "GET" && STATIC_FILES[p]) {
      const [file, type] = STATIC_FILES[p];
      try {
        const data = await fs.readFile(path.join(PUBLIC_DIR, file));
        res.writeHead(200, {
          "Content-Type": type,
          "Cache-Control": "no-cache",
        });
        return res.end(data);
      } catch {
        return sendJson(res, 404, { error: "not_found" });
      }
    }

    if (p === "/api/login" && method === "POST") {
      let body;
      try {
        body = await readJson(req);
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.message });
      }
      if (!WEB_TOKEN) return sendJson(res, 200, { ok: true });
      if (!safeEqual(String(body.token || ""), WEB_TOKEN))
        return sendJson(res, 401, { error: "invalid_token" });
      return sendJson(
        res,
        200,
        { ok: true },
        {
          "Set-Cookie": `ta_auth=${encodeURIComponent(WEB_TOKEN)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
        },
      );
    }

    if (p === "/api/logout" && method === "POST") {
      return sendJson(
        res,
        200,
        { ok: true },
        {
          "Set-Cookie": "ta_auth=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
        },
      );
    }

    if (p.startsWith("/api/")) {
      if (!isAuthed(req, url))
        return sendJson(res, 401, { error: "unauthorized", authRequired: Boolean(WEB_TOKEN) });

      if (p === "/api/config" && method === "GET") {
        return sendJson(res, 200, {
          version: await getBinaryVersion(),
          model: process.env.TRADINGAGENTS_MODEL || "",
          hasDeepSeekKey: Boolean(process.env.DEEPSEEK_API_KEY),
          hasModelApiKey: Boolean(process.env.TRADINGAGENTS_MODEL_API_KEY),
          hasTauricKey: Boolean(process.env.TAURIC_API_KEY),
          akshareGatewayURL: process.env.TRADINGAGENTS_AKSHARE_GATEWAY_URL || "",
          authRequired: Boolean(WEB_TOKEN),
          maxConcurrent: MAX_CONCURRENT,
          activeRuns: activeRunCount(),
        });
      }

      if (p === "/api/conversations" && method === "GET") {
        return sendJson(res, 200, { items: await listConversations() });
      }

      if (p === "/api/conversations" && method === "POST") {
        const now = nowIso();
        const conv = {
          id: uid(),
          title: "新对话",
          createdAt: now,
          updatedAt: now,
          sessionId: null,
          turns: [],
        };
        convs.set(conv.id, conv);
        await saveNow(conv);
        return sendJson(res, 201, summaryOf(conv));
      }

      let m = p.match(/^\/api\/conversations\/([^/]+)$/);
      if (m) {
        const conv = await getConversation(decodeURIComponent(m[1]));
        if (!conv) return sendJson(res, 404, { error: "对话不存在" });
        if (method === "GET") {
          return sendJson(res, 200, {
            ...conv,
            activeRunId: activeByConv.get(conv.id) || null,
            active: activeByConv.has(conv.id),
          });
        }
        if (method === "PATCH") {
          let body;
          try {
            body = await readJson(req);
          } catch (err) {
            return sendJson(res, err.status || 400, { error: err.message });
          }
          const title = String(body.title || "").trim();
          if (!title) return sendJson(res, 400, { error: "标题不能为空" });
          conv.title = title.slice(0, 120);
          await saveNow(conv);
          return sendJson(res, 200, summaryOf(conv));
        }
        if (method === "DELETE") {
          if (activeByConv.has(conv.id))
            return sendJson(res, 409, { error: "该对话正在运行，请先停止后再删除。" });
          if (saveTimers.has(conv.id)) {
            clearTimeout(saveTimers.get(conv.id));
            saveTimers.delete(conv.id);
          }
          convs.delete(conv.id);
          try {
            await fs.unlink(path.join(CONV_DIR, `${conv.id}.json`));
          } catch {}
          if (conv.sessionId) {
            try {
              const cleaner = spawn(BIN, ["sessions", "delete", conv.sessionId, "--yes"], {
                env: process.env,
                stdio: "ignore",
              });
              cleaner.on("error", () => {});
            } catch {}
          }
          return sendJson(res, 200, { ok: true });
        }
      }

      m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/);
      if (m && method === "POST") {
        const conv = await getConversation(decodeURIComponent(m[1]));
        if (!conv) return sendJson(res, 404, { error: "对话不存在" });
        if (activeByConv.has(conv.id))
          return sendJson(res, 409, { error: "该对话已有问题正在研究，请等待完成或先停止。" });
        if (activeRunCount() >= MAX_CONCURRENT) {
          return sendJson(res, 429, {
            error: `当前同时运行的研究任务已达上限（${MAX_CONCURRENT}），请稍后再试。`,
          });
        }
        let body;
        try {
          body = await readJson(req);
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message });
        }
        const question = String(body.question || "").trim();
        if (!question) return sendJson(res, 400, { error: "问题不能为空" });
        if (question.length > 20000) return sendJson(res, 400, { error: "问题过长（上限 20000 字符）" });
        const { runId, turn } = startRun(conv, question);
        return sendJson(res, 202, {
          runId,
          turnId: turn.id,
          turn: { id: turn.id, question: turn.question, askedAt: turn.askedAt, status: turn.status },
        });
      }

      m = p.match(/^\/api\/conversations\/([^/]+)\/export$/);
      if (m && method === "GET") {
        const conv = await getConversation(decodeURIComponent(m[1]));
        if (!conv) return sendJson(res, 404, { error: "对话不存在" });
        const format = url.searchParams.get("format") || "md";
        if (format === "json") {
          const data = JSON.stringify(conv, null, 2);
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="tradingagents-${conv.id}.json"`,
          });
          return res.end(data);
        }
        const data = exportMarkdown(conv);
        res.writeHead(200, {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": `attachment; filename="tradingagents-${conv.id}.md"`,
        });
        return res.end(data);
      }

      m = p.match(/^\/api\/runs\/([^/]+)\/stream$/);
      if (m && method === "GET") {
        const run = runs.get(decodeURIComponent(m[1]));
        if (!run) return sendJson(res, 404, { error: "运行不存在或已结束，请刷新对话查看结果。" });
        return handleStream(req, res, run);
      }

      m = p.match(/^\/api\/runs\/([^/]+)\/cancel$/);
      if (m && method === "POST") {
        const run = runs.get(decodeURIComponent(m[1]));
        if (!run) return sendJson(res, 404, { error: "运行不存在或已结束" });
        if (run.done) return sendJson(res, 200, { ok: true, alreadyDone: true });
        run.cancelRequested = true;
        try {
          run.child.kill("SIGTERM");
        } catch {}
        const force = setTimeout(() => {
          try {
            run.child.kill("SIGKILL");
          } catch {}
        }, 8000);
        if (typeof force.unref === "function") force.unref();
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: "not_found" });
    }

    return sendJson(res, 404, { error: "not_found" });
  } catch (err) {
    console.error("request failed:", err);
    if (!res.headersSent) return sendJson(res, 500, { error: String(err?.message || err) });
    try {
      res.end();
    } catch {}
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60000;
server.keepAliveTimeout = 65000;

server.listen(PORT, HOST, () => {
  console.log(`TradingAgents Web UI listening on http://${HOST}:${PORT}`);
  console.log(`  binary: ${BIN}`);
  console.log(`  home:   ${HOME}`);
  console.log(`  auth:   ${WEB_TOKEN ? "token required" : "open"}`);
});

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    for (const timer of saveTimers.values()) clearTimeout(timer);
    const pending = [...convs.values()].map((c) => saveNow(c).catch(() => {}));
    Promise.allSettled(pending).finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
