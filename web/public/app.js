/* TradingAgents 研究台 — browser console (zero dependencies). */

(() => {
  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  const $ = (sel, root = document) => root.querySelector(sel);

  function h(tag, props, ...kids) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "html") node.innerHTML = v;
        else if (k === "text") node.textContent = v;
        else if (k.startsWith("on") && typeof v === "function")
          node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const c of kids.flat(Infinity)) {
      if (c === null || c === undefined || c === false || c === "") continue;
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    const pad = (n) => String(n).padStart(2, "0");
    const base = `${sameYear ? "" : `${d.getFullYear()}-`}${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return base;
  }

  function fmtClock(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function fmtDuration(ms) {
    if (ms === null || ms === undefined) return "";
    if (ms < 1000) return `${Math.round(ms)} 毫秒`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)} 秒`;
    const m = Math.floor(s / 60);
    return `${m} 分 ${Math.round(s - m * 60)} 秒`;
  }

  function fmtNum(n) {
    return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("en-US") : "";
  }

  function truncate(text, n) {
    const s = String(text || "");
    return s.length > n ? `${s.slice(0, n)}…` : s;
  }

  // ---------------------------------------------------------------------------
  // API
  // ---------------------------------------------------------------------------

  let onUnauthorized = () => {};

  async function api(path, opts = {}) {
    const init = {
      ...opts,
      headers: {
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(opts.headers || {}),
      },
    };
    const res = await fetch(path, init);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text };
    }
    if (res.status === 401) {
      onUnauthorized();
      throw Object.assign(new Error("需要访问口令"), { status: 401 });
    }
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || `请求失败（HTTP ${res.status}）`;
      throw Object.assign(new Error(msg), { status: res.status, data });
    }
    return data;
  }

  // ---------------------------------------------------------------------------
  // Markdown (compact, safe renderer)
  // ---------------------------------------------------------------------------

  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  }

  function safeUrl(url) {
    const u = String(url || "").trim();
    if (/^(https?:|mailto:)/i.test(u)) return u;
    if (u.startsWith("#")) return u;
    return "#";
  }

  function inlineMd(text) {
    let s = escapeHtml(text);
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_m, c) => {
      codes.push(c);
      return `\u0000${codes.length - 1}\u0000`;
    });
    // images -> links
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, url) => {
      const safe = safeUrl(url);
      return `<a href="${safe}"${/^https?:/i.test(safe) ? ' target="_blank" rel="noopener noreferrer"' : ""}>${alt || safe}</a>`;
    });
    // links
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label, url) => {
      const safe = safeUrl(url);
      const ext = /^https?:/i.test(safe) ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${safe}"${ext}>${label}</a>`;
    });
    // autolinks (not already inside an attribute)
    s = s.replace(
      /(^|[\s(])(https?:\/\/[^\s<)"']+)/g,
      (_m, pre, url) =>
        `${pre}<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${url}</a>`,
    );
    // emphasis
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    // restore code
    // biome-ignore lint/suspicious/noControlCharactersInRegex: sentinel markers around code spans
    s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${codes[Number(i)]}</code>`);
    return s;
  }

  function splitTableRow(line) {
    let t = line.trim();
    if (t.startsWith("|")) t = t.slice(1);
    if (t.endsWith("|")) t = t.slice(0, -1);
    return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  }

  function renderMarkdown(src) {
    const lines = String(src || "")
      .replace(/\r\n?/g, "\n")
      .split("\n");
    const html = [];
    let i = 0;
    let para = [];
    const flushPara = () => {
      if (para.length) {
        html.push(`<p>${para.map(inlineMd).join("<br>")}</p>`);
        para = [];
      }
    };

    while (i < lines.length) {
      const line = lines[i];

      // fenced code
      const fence = line.match(/^\s*(```+|~~~+)\s*([\w+-]*)\s*$/);
      if (fence) {
        flushPara();
        const marker = fence[1][0].repeat(3);
        const buf = [];
        i++;
        while (i < lines.length && !new RegExp(`^\\s*${marker}\\s*$`).test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        i++;
        html.push(`<pre class="md-code"><code>${escapeHtml(buf.join("\n"))}</code></pre>`);
        continue;
      }

      if (/^\s*$/.test(line)) {
        flushPara();
        i++;
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        flushPara();
        const lvl = heading[1].length;
        html.push(`<h${lvl}>${inlineMd(heading[2].trim())}</h${lvl}>`);
        i++;
        continue;
      }

      if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
        flushPara();
        html.push("<hr>");
        i++;
        continue;
      }

      if (/^\s*>/.test(line)) {
        flushPara();
        const buf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        html.push(`<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`);
        continue;
      }

      // table
      if (
        line.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])
      ) {
        flushPara();
        const head = splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const thead = `<thead><tr>${head.map((c) => `<th>${inlineMd(c)}</th>`).join("")}</tr></thead>`;
        const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join("")}</tr>`).join("")}</tbody>`;
        html.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
        continue;
      }

      // list
      const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (li) {
        flushPara();
        const ordered = /\d/.test(li[2]);
        const tag = ordered ? "ol" : "ul";
        const baseIndent = li[1].length;
        const items = [];
        while (i < lines.length) {
          const l = lines[i];
          const m = l.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (m && m[1].length === baseIndent && /\d/.test(m[2]) === ordered) {
            items.push({ text: [m[3]], nested: [] });
            i++;
            continue;
          }
          if (/^\s*$/.test(l)) break;
          if (m && m[1].length > baseIndent && items.length) {
            const indent = m[1].length;
            const buf = [];
            while (i < lines.length) {
              const l2 = lines[i];
              if (/^\s*$/.test(l2)) break;
              const m2 = l2.match(/^(\s*)\S/);
              if (m2 && m2[1].length >= indent) {
                buf.push(l2);
                i++;
                continue;
              }
              break;
            }
            if (buf.length) items[items.length - 1].nested.push(renderMarkdown(buf.join("\n")));
            continue;
          }
          if (items.length && !m && !/^\s*(#{1,6}\s|>|```)/.test(l)) {
            items[items.length - 1].text.push(l.trim());
            i++;
            continue;
          }
          break;
        }
        html.push(
          `<${tag} class="md-list">${items
            .map((it) => `<li>${it.text.map(inlineMd).join("<br>")}${it.nested.join("")}</li>`)
            .join("")}</${tag}>`,
        );
        continue;
      }

      para.push(line);
      i++;
    }
    flushPara();
    return html.join("\n");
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
      const a = Number(from.slice(1));
      const b = Number(to.slice(1));
      const step = a <= b ? 1 : -1;
      const ids = [from];
      for (let n = a + step; n !== b; n += step) if (exists(`e${n}`)) ids.push(`e${n}`);
      if (b !== a) ids.push(to);
      return ids;
    });
  }

  function numberedPieces(text, sources, linkFor) {
    const numbers = new Map((sources || []).map((s) => [s.id, s.n]));
    let out = "";
    let last = 0;
    for (const m of String(text || "").matchAll(GROUP)) {
      const whole = m[0];
      const group = m[1];
      const start = m.index ?? 0;
      out += String(text).slice(last, start);
      last = start + whole.length;
      const known = [
        ...new Set(
          idsOf(group, (id) => numbers.has(id))
            .map((id) => numbers.get(id))
            .filter((n) => n !== undefined),
        ),
      ];
      const space = whole.startsWith("[") ? "" : whole[0];
      if (!known.length) continue; // drop unknown citation (and the space before it)
      out += linkFor ? `${space}${linkFor(known)}` : `${space}[${known.join(", ")}]`;
    }
    out += String(text || "").slice(last);
    return out;
  }

  function numberCitationsMd(text, sources, turnId) {
    return numberedPieces(text, sources, (known) => {
      const nums = known.join(", ");
      const label = known.length === 1 ? `${known[0]}` : nums;
      return `[${label}](#src-${turnId}-${known[0]})`;
    });
  }

  function numberCitationsPlain(text, sources) {
    return numberedPieces(text, sources, (known) => `[${known.join(", ")}]`);
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const state = {
    config: null,
    conversations: [],
    conv: null,
    views: new Map(), // turnId -> TurnView { id, el, open: Map, raf }
    streams: new Map(), // runId -> EventSource
    sending: false,
    stopping: false,
    authRequired: false,
  };

  let stickToBottom = true;
  const dom = {};

  const KIND_LABEL = { data: "数据", compute: "计算", agent: "子 Agent", control: "控制" };
  const MEMORY_KIND = { note: "笔记", decision: "决策", lesson: "经验" };

  const SUGGESTIONS = [
    "全面分析一下 NVDA 当前的基本面、估值和主要风险",
    "对比 AAPL 和 MSFT 最近一年的表现，哪个更值得长期持有？",
    "从宏观视角评估当前美股市场面临的主要风险",
    "帮我构建一个分散配置的长期投资组合，并说明理由",
  ];

  // ---------------------------------------------------------------------------
  // Toast
  // ---------------------------------------------------------------------------

  let toastTimer = 0;
  function toast(msg, kind = "") {
    if (!dom.toast) return;
    dom.toast.textContent = msg;
    dom.toast.className = `toast ${kind}`.trim();
    dom.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.hidden = true;
    }, 3200);
  }

  // ---------------------------------------------------------------------------
  // Theme
  // ---------------------------------------------------------------------------

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("ta-theme", theme);
    } catch {}
    if (dom.btnTheme) dom.btnTheme.textContent = theme === "dark" ? "浅色" : "深色";
  }

  function initTheme() {
    let saved = "";
    try {
      saved = localStorage.getItem("ta-theme") || "";
    } catch {}
    const preferDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(saved || (preferDark ? "dark" : "light"));
  }

  // ---------------------------------------------------------------------------
  // Login overlay
  // ---------------------------------------------------------------------------

  function showLogin() {
    if (!dom.login) return;
    dom.login.hidden = false;
    dom.loginError.hidden = true;
    setTimeout(() => dom.loginToken && dom.loginToken.focus(), 30);
  }

  function hideLogin() {
    if (dom.login) dom.login.hidden = true;
  }

  async function submitLogin(ev) {
    ev.preventDefault();
    const token = dom.loginToken.value;
    if (!token) return;
    try {
      await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      }).then(async (res) => {
        if (!res.ok) throw new Error("口令不正确");
      });
      dom.loginToken.value = "";
      hideLogin();
      await boot();
    } catch (err) {
      dom.loginError.textContent = err.message || "登录失败";
      dom.loginError.hidden = false;
    }
  }

  async function logout() {
    try {
      await fetch("/api/logout", { method: "POST" });
    } catch {}
    showLogin();
  }

  // ---------------------------------------------------------------------------
  // Sidebar / config
  // ---------------------------------------------------------------------------

  function renderConfig() {
    const c = state.config;
    if (!c || !dom.sideConfig) return;
    const anyModelKey = Boolean(c.hasDeepSeekKey || c.hasModelApiKey || c.hasTauricKey);
    dom.sideConfig.replaceChildren(
      h("div", { class: "config-line" }, "模型：", h("b", null, c.model || "默认")),
      h(
        "div",
        { class: `config-line${anyModelKey ? "" : " config-warn"}` },
        "模型 Key：",
        h("b", null, anyModelKey ? "已配置" : "未配置"),
      ),
      h(
        "div",
        { class: `config-line${c.hasTauricKey ? "" : " config-warn"}` },
        "Tauric Key：",
        h("b", null, c.hasTauricKey ? "已配置" : "未配置"),
      ),
      h(
        "div",
        { class: `config-line${c.akshareGatewayURL || c.hasTauricKey ? "" : " config-warn"}` },
        "AKShare 网关：",
        h("b", null, c.akshareGatewayURL ? "已接入（A股行情/日线）" : c.hasTauricKey ? "未接入" : "未配置"),
      ),
      h("div", { class: "config-line" }, "版本：", h("b", null, c.version || "—")),
    );
    if (dom.btnLogout) dom.btnLogout.hidden = !c.authRequired;
  }

  function renderConvList() {
    if (!dom.convList) return;
    const items = state.conversations || [];
    if (!items.length) {
      dom.convList.replaceChildren(
        h("div", { class: "conv-meta", style: "padding: 6px 8px" }, "还没有对话记录"),
      );
      return;
    }
    dom.convList.replaceChildren(
      ...items.map((c) => {
        const active = state.conv && state.conv.id === c.id;
        const row = h(
          "div",
          { class: `conv-item${active ? " active" : ""}`, role: "button", tabindex: "0", "data-id": c.id },
          h(
            "div",
            { class: "conv-item-main" },
            h("div", { class: "conv-title-text", title: c.title }, c.title || "新对话"),
            h(
              "div",
              { class: "conv-meta" },
              c.active ? h("span", { class: "live-dot", title: "正在运行" }) : null,
              h("span", null, `${c.turnCount} 轮`),
              h("span", null, fmtTime(c.updatedAt)),
            ),
          ),
          h(
            "button",
            {
              class: "conv-del",
              type: "button",
              title: "删除对话",
              "aria-label": "删除对话",
              onclick: (e) => {
                e.stopPropagation();
                deleteConversation(c);
              },
            },
            "×",
          ),
        );
        row.addEventListener("click", () => openConversation(c.id));
        row.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openConversation(c.id);
          }
        });
        return row;
      }),
    );
  }

  async function refreshConversations() {
    try {
      const data = await api("/api/conversations");
      state.conversations = data.items || [];
      renderConvList();
    } catch (err) {
      if (err.status !== 401) console.warn("refresh conversations failed", err);
    }
  }

  // ---------------------------------------------------------------------------
  // Conversation management
  // ---------------------------------------------------------------------------

  function getTurnView(turn) {
    let v = state.views.get(turn.id);
    if (!v) {
      v = { id: turn.id, el: null, open: new Map(), raf: 0 };
      state.views.set(turn.id, v);
    }
    return v;
  }

  function closeAllStreams() {
    for (const es of state.streams.values()) {
      try {
        es.close();
      } catch {}
    }
    state.streams.clear();
  }

  function currentRunId() {
    return state.conv && state.conv.activeRunId ? state.conv.activeRunId : null;
  }

  async function openConversation(id) {
    if (state.sending) return;
    try {
      closeAllStreams();
      const conv = await api(`/api/conversations/${encodeURIComponent(id)}`);
      state.conv = conv;
      state.views = new Map();
      renderConversation();
      renderConvList();
      renderSuggestions();
      updateComposer();
      if (conv.activeRunId) {
        const turn =
          conv.turns.find((t) => t.runId === conv.activeRunId) || conv.turns[conv.turns.length - 1];
        if (turn) attachStream(conv.activeRunId, turn);
      }
      if (location.hash !== `#conv=${encodeURIComponent(conv.id)}`) {
        history.replaceState(null, "", `#conv=${encodeURIComponent(conv.id)}`);
      }
      scrollToBottom();
      stickToBottom = true;
    } catch (err) {
      if (err.status !== 401) toast(err.message, "error");
    }
  }

  async function refreshCurrentConversation(silent = true) {
    if (!state.conv) return;
    const id = state.conv.id;
    try {
      const conv = await api(`/api/conversations/${encodeURIComponent(id)}`);
      if (!state.conv || state.conv.id !== id) return;
      state.conv = conv;
      renderConversation();
      renderSuggestions();
      updateComposer();
      if (conv.activeRunId) {
        const turn =
          conv.turns.find((t) => t.runId === conv.activeRunId) || conv.turns[conv.turns.length - 1];
        if (turn) attachStream(conv.activeRunId, turn);
      }
    } catch (err) {
      if (!silent && err.status !== 401) toast(err.message, "error");
    }
  }

  async function deleteConversation(summary) {
    if (
      !window.confirm(
        `确定删除对话「${truncate(summary.title || "新对话", 30)}」吗？\n服务端保存的对话记录和 TradingAgents 会话都会被删除。`,
      )
    )
      return;
    try {
      await api(`/api/conversations/${encodeURIComponent(summary.id)}`, { method: "DELETE" });
      if (state.conv && state.conv.id === summary.id) {
        closeAllStreams();
        state.conv = null;
        state.views = new Map();
        history.replaceState(null, "", location.pathname);
        renderConversation();
        renderSuggestions();
        updateComposer();
      }
      await refreshConversations();
      toast("已删除对话", "ok");
    } catch (err) {
      if (err.status !== 401) toast(err.message, "error");
    }
  }

  function newChat() {
    if (state.sending) return;
    closeAllStreams();
    state.conv = null;
    state.views = new Map();
    history.replaceState(null, "", location.pathname);
    renderConversation();
    renderSuggestions();
    renderConvList();
    updateComposer();
    if (dom.input) dom.input.focus();
  }

  async function renameCurrent(title) {
    if (!state.conv || !title || title === state.conv.title) return;
    try {
      await api(`/api/conversations/${encodeURIComponent(state.conv.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      state.conv.title = title;
      renderHeader();
      await refreshConversations();
    } catch (err) {
      if (err.status !== 401) toast(err.message, "error");
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering: header / empty / suggestions / composer
  // ---------------------------------------------------------------------------

  function renderHeader() {
    const conv = state.conv;
    const title = conv ? conv.title || "新对话" : "TradingAgents 研究台";
    dom.convTitle.textContent = title;
    if (dom.convTitle.dataset.editing === "1") return;
    const bits = [];
    if (conv) {
      const turns = conv.turns || [];
      bits.push(`${turns.length} 轮对话`);
      const session = conv.sessionId || (turns.find((t) => t.sessionId) || {}).sessionId;
      if (session) bits.push(`会话 ${String(session).slice(0, 12)}`);
      if (conv.model) bits.push(`模型 ${conv.model}`);
      if (conv.updatedAt) bits.push(`更新于 ${fmtTime(conv.updatedAt)}`);
    } else {
      bits.push("实时研究控制台 · 每次提问都会把研究计划、子 Agent 与工具调用过程展示在这里");
    }
    dom.convSub.textContent = bits.join(" · ");
  }

  function renderSuggestions() {
    if (!dom.suggestions) return;
    const turns = state.conv && state.conv.turns ? state.conv.turns : [];
    const show = turns.length === 0;
    dom.suggestions.hidden = !show;
    if (!show) {
      dom.suggestions.replaceChildren();
      return;
    }
    dom.suggestions.replaceChildren(
      ...SUGGESTIONS.map((s) =>
        h(
          "button",
          {
            class: "suggestion-chip",
            type: "button",
            onclick: () => {
              dom.input.value = s;
              autoGrow();
              updateComposer();
              dom.input.focus();
            },
          },
          s,
        ),
      ),
    );
  }

  function updateComposer() {
    if (!dom.btnSend) return;
    const active = Boolean(currentRunId());
    const hasText = dom.input && dom.input.value.trim().length > 0;
    dom.btnSend.disabled = state.sending || active || !hasText;
    dom.btnSend.hidden = active;
    dom.btnStop.hidden = !active;
    dom.btnStop.disabled = state.stopping;
    dom.btnStop.textContent = state.stopping ? "停止中…" : "停止";
    dom.composerStatus.textContent = active ? "研究进行中，可随时停止" : state.sending ? "正在提交…" : "";
    dom.streamBadge.hidden = !active;
    if (active) {
      dom.streamBadge.className = "stream-badge ok";
      dom.streamBadge.textContent = "● 实时运行中";
    }
  }

  function autoGrow() {
    if (!dom.input) return;
    dom.input.style.height = "auto";
    dom.input.style.height = `${Math.min(dom.input.scrollHeight, 200)}px`;
  }

  function scrollToBottom() {
    dom.chatScroll.scrollTop = dom.chatScroll.scrollHeight;
  }

  // ---------------------------------------------------------------------------
  // Deriving turn process state from events
  // ---------------------------------------------------------------------------

  function deriveTurn(turn) {
    const d = {
      plan: [],
      notices: [],
      runs: new Map(),
      order: [],
      byCall: new Map(),
      toolByCall: new Map(),
      mainIds: [],
      usage: null,
    };

    const ensureRun = (id, env) => {
      if (!id) return null;
      let r = d.runs.get(id);
      if (!r) {
        r = {
          id,
          parent: (env && env.parent) || null,
          agent: "",
          label: "",
          tier: "",
          model: "",
          call: null,
          isMain: false,
          status: "running",
          error: null,
          report: "",
          cap: null,
          timeline: [],
          current: null,
          steps: 0,
          startedAt: (env && env.ts) || null,
          endedAt: null,
        };
        d.runs.set(id, r);
        d.order.push(id);
      } else if (env && env.parent && !r.parent) {
        r.parent = env.parent;
      }
      return r;
    };

    const cur = (r) => {
      if (!r.current) r.current = { id: r.steps, text: "", reasoning: "" };
      return r.current;
    };

    for (const env of turn.events || []) {
      const ev = env.event || {};
      const type = ev.type || "";
      const rid = env.run || null;

      switch (type) {
        case "plan.updated":
          d.plan = (ev.steps || []).map((s) => ({ text: s.text || "", status: s.status || "pending" }));
          break;
        case "notice":
          d.notices.push({
            level: ev.level === "error" ? "error" : ev.level === "warn" ? "warn" : "info",
            text: `${ev.retry ? `（第 ${ev.retry.attempt}/${ev.retry.of} 次重试）` : ""}${ev.text || ""}`,
          });
          break;
        case "compaction.started":
          d.notices.push({ level: "info", text: `正在压缩早期对话（涉及 ${ev.turns} 轮）…` });
          break;
        case "compaction.completed":
          d.notices.push({
            level: "info",
            text: `已压缩早期对话：总结 ${ev.turns} 轮${ev.kept ? `，保留最近 ${ev.kept} 轮原文` : ""}${ev.tokensBefore ? `（压缩前约 ${fmtNum(ev.tokensBefore)} tokens）` : ""}`,
          });
          break;
        case "compaction.failed":
          d.notices.push({
            level: "warn",
            text: `压缩早期对话失败：${(ev.error && ev.error.message) || ""}`,
          });
          break;
        case "memory.recalled":
          if (ev.entries > 0) d.notices.push({ level: "info", text: `已召回 ${ev.entries} 条历史记忆` });
          break;
        case "memory.written":
          d.notices.push({ level: "info", text: `已写入${MEMORY_KIND[ev.kind] || ev.kind}记忆` });
          break;
        case "question.asked":
          d.notices.push({
            level: "warn",
            text: `Agent 想向您提问：${(ev.questions || []).map((q) => `${q.header ? `[${q.header}] ` : ""}${q.question}`).join("；")}`,
          });
          break;
        case "usage.updated":
          if (ev.usage) d.usage = ev.usage;
          break;
        case "agent.started": {
          const r = ensureRun(rid, env);
          if (!r) break;
          r.agent = ev.agent || r.agent;
          r.label = ev.label || r.label || "";
          r.tier = ev.tier || r.tier;
          r.model = ev.model || r.model;
          if (ev.call) {
            r.call = ev.call;
            d.byCall.set(ev.call, r);
          } else if (!env.parent) {
            r.isMain = true;
          }
          if (!r.startedAt) r.startedAt = env.ts || null;
          break;
        }
        case "agent.completed": {
          const r = ensureRun(rid, env);
          if (!r) break;
          r.status = "completed";
          r.report = ev.report || "";
          r.endedAt = env.ts || null;
          r.current = null;
          break;
        }
        case "agent.capped": {
          const r = ensureRun(rid, env);
          if (!r) break;
          r.status = "capped";
          r.cap = ev.cap || "steps";
          r.report = ev.report || "";
          r.endedAt = env.ts || null;
          r.current = null;
          break;
        }
        case "agent.failed": {
          const r = ensureRun(rid, env);
          if (!r) break;
          r.status = ev.error && ev.error.kind === "cancelled" ? "cancelled" : "failed";
          r.error = ev.error || null;
          r.endedAt = env.ts || null;
          r.current = null;
          break;
        }
        case "model.reasoning.delta": {
          const r = ensureRun(rid, env);
          if (r) cur(r).reasoning += ev.text || "";
          break;
        }
        case "model.text.delta": {
          const r = ensureRun(rid, env);
          if (r) cur(r).text += ev.text || "";
          break;
        }
        case "model.step.completed": {
          const r = ensureRun(rid, env);
          if (!r) break;
          const c = r.current || { id: r.steps, text: "", reasoning: "" };
          r.timeline.push({
            type: "step",
            id: c.id,
            text: c.text,
            reasoning: c.reasoning,
            finish: ev.finish || "",
            usage: ev.usage || null,
          });
          r.steps += 1;
          r.current = null;
          break;
        }
        case "tool.called": {
          const r = ensureRun(rid, env);
          if (!r) break;
          const item = {
            type: "tool",
            call: ev.call,
            name: ev.name || "",
            args: ev.args,
            label: ev.label || ev.name || "",
            kind: ev.kind || "",
            status: "running",
            ts: env.ts || null,
            summary: "",
            chars: null,
            source: "",
            evidence: "",
            asOf: "",
            preview: null,
            error: null,
          };
          r.timeline.push(item);
          if (ev.call) d.toolByCall.set(ev.call, item);
          break;
        }
        case "tool.completed": {
          const item = ev.call ? d.toolByCall.get(ev.call) : null;
          if (!item) break;
          item.status = "completed";
          item.summary = ev.summary || "";
          item.chars = typeof ev.chars === "number" ? ev.chars : null;
          item.source = ev.source || "";
          item.evidence = ev.evidence || "";
          item.asOf = ev.asOf || "";
          item.preview = ev.preview || null;
          break;
        }
        case "tool.failed": {
          const item = ev.call ? d.toolByCall.get(ev.call) : null;
          if (!item) break;
          item.status = "failed";
          item.error = ev.error || null;
          break;
        }
        default:
          break;
      }
    }

    d.mainIds = d.order.filter((id) => d.runs.get(id).isMain);
    if (!d.mainIds.length && d.order.length) d.mainIds = [d.order[0]];
    return d;
  }

  function isCappedTurn(turn, d) {
    if (turn.capped) return true;
    return d.mainIds.some((id) => d.runs.get(id).status === "capped");
  }

  // ---------------------------------------------------------------------------
  // Rendering: details blocks
  // ---------------------------------------------------------------------------

  function detailsBlock(v, key, summaryNode, contentNodes, opts = {}) {
    const isOpen = v.open.has(key) ? v.open.get(key) : Boolean(opts.open);
    const d = h("details", { class: opts.cls || "" }, h("summary", null, summaryNode));
    if (isOpen) d.open = true;
    d.addEventListener("toggle", () => {
      try {
        v.open.set(key, d.open);
      } catch {}
    });
    for (const c of [].concat(contentNodes)) if (c !== null && c !== undefined && c !== false) d.append(c);
    return d;
  }

  // ---------------------------------------------------------------------------
  // Rendering: run cards
  // ---------------------------------------------------------------------------

  function previewTable(preview) {
    const right = Array.isArray(preview.right) ? preview.right : [];
    const wrap = h(
      "div",
      { class: "preview-wrap" },
      h(
        "table",
        { class: "preview" },
        h(
          "tbody",
          null,
          ...(preview.rows || []).map((row) =>
            h(
              "tr",
              null,
              ...row.map((cell, i) => h("td", { class: right.includes(i) ? "num" : null }, String(cell))),
            ),
          ),
        ),
      ),
    );
    if (preview.more) wrap.append(h("div", { class: "preview-more" }, `还有 ${preview.more} 行未显示`));
    return wrap;
  }

  function toolRow(item, v, d) {
    const row = h("div", { class: "tool-row" });
    const isAgentTool = item.kind === "agent" || item.name === "run_agent";
    const kindLabel = isAgentTool ? KIND_LABEL.agent : KIND_LABEL[item.kind] || item.kind;
    const stateText = item.status === "running" ? "调用中…" : item.status === "completed" ? "完成" : "失败";
    row.append(
      h(
        "div",
        { class: "tool-head" },
        kindLabel
          ? h("span", { class: `tool-kind ${item.kind ? `kind-${item.kind}` : ""}` }, kindLabel)
          : null,
        h("span", { class: "tool-label", title: item.label || item.name }, item.label || item.name),
        h("span", { class: "tool-name" }, item.name),
        h(
          "span",
          {
            class: `tool-state${item.status === "completed" ? " ok" : item.status === "failed" ? " bad" : ""}`,
          },
          item.status === "running" ? h("span", { class: "spinner" }) : null,
          stateText,
        ),
      ),
    );

    if (item.summary && !(item.preview && item.preview.replacesSummary)) {
      row.append(h("div", { class: "tool-summary" }, item.summary));
    }

    const meta = [];
    if (item.source) meta.push(`来源 ${item.source}`);
    if (item.asOf) meta.push(`数据截至 ${item.asOf}`);
    if (item.evidence) meta.push(`证据 ${item.evidence}`);
    if (item.chars !== null && meta.length) meta.push(`${fmtNum(item.chars)} 字符`);
    if (meta.length) row.append(h("div", { class: "meta-line" }, meta.join(" · ")));

    if (item.status === "failed" && item.error) {
      row.append(
        h(
          "div",
          { class: "tool-error" },
          `${item.error.kind ? `[${item.error.kind}] ` : ""}${item.error.message || "调用失败"}${item.error.hint ? ` — ${item.error.hint}` : ""}`,
        ),
      );
    }

    if (item.preview && Array.isArray(item.preview.rows) && item.preview.rows.length) {
      row.append(previewTable(item.preview));
    }

    if (item.args !== undefined && item.args !== null) {
      let argsText;
      try {
        argsText = typeof item.args === "string" ? item.args : JSON.stringify(item.args, null, 2);
      } catch {
        argsText = String(item.args);
      }
      row.append(
        detailsBlock(
          v,
          `${item.call || item.name}:args`,
          `调用参数 · ${truncate(item.label || item.name, 40)}`,
          h("pre", { class: "args-json" }, argsText),
        ),
      );
    }

    return row;
  }

  function stepBlock(step, r, turn, v, isLive) {
    const wrap = h("div", { class: "step-block" });
    const reasoning = step.reasoning || "";
    const text = step.text || "";
    const isMain = r.isMain;

    let showText = Boolean(text.trim());
    if (showText && isMain && turn.answer) {
      const a = String(turn.answer).trim();
      const t = text.trim();
      if (a === t || a.startsWith(t)) showText = false;
    }

    if (reasoning.trim()) {
      wrap.append(
        detailsBlock(
          v,
          `${r.id}:reason:${step.id}`,
          isLive ? "思考中…" : `思考过程 · ${fmtNum(reasoning.length)} 字`,
          h("div", { class: "reasoning-text" }, reasoning),
          { cls: "reason-details", open: Boolean(isLive) },
        ),
      );
    }

    if (showText) wrap.append(h("div", { class: "stream-text" }, text));

    if (!isLive && step.finish && step.finish !== "stop" && step.finish !== "end_turn") {
      wrap.append(h("div", { class: "meta-line" }, `本步结束原因：${step.finish}`));
    }

    if (!wrap.childNodes.length) return null;
    return wrap;
  }

  function buildRunCard(r, turn, d, v, nested, parentTool) {
    const card = h("div", { class: `agent-card${nested ? " nested" : ""}` });
    const isMain = !nested;
    const label = isMain ? "主 Agent" : r.label || r.agent || "子 Agent";

    let statusText;
    if (r.status === "running") statusText = r.current ? "生成中…" : "运行中…";
    else if (r.status === "completed") statusText = "已完成";
    else if (r.status === "capped") statusText = `达到上限（${CAP_LABEL[r.cap] || r.cap}）`;
    else if (r.status === "cancelled") statusText = "已停止";
    else statusText = "失败";

    const head = h(
      "div",
      { class: "agent-head" },
      h("span", { class: "agent-badge" }, isMain ? "MAIN" : r.agent || "AGENT"),
      h("span", { class: "agent-label" }, label),
      r.tier
        ? h("span", { class: "run-tier" }, r.tier === "deep" ? "深度" : r.tier === "quick" ? "快速" : r.tier)
        : null,
      r.model ? h("span", { class: "run-model" }, r.model) : null,
      h(
        "span",
        {
          class: `agent-status${r.status === "completed" ? " ok" : r.status === "failed" || r.status === "cancelled" ? " bad" : ""}`,
        },
        r.status === "running" ? h("span", { class: "spinner" }) : null,
        statusText,
      ),
    );
    card.append(head);

    // Sub-agent task brief
    if (!isMain) {
      const brief =
        parentTool && parentTool.args && typeof parentTool.args === "object"
          ? parentTool.args.brief
          : undefined;
      if (brief) {
        card.append(
          detailsBlock(v, `${r.id}:brief`, "任务简报", h("div", { class: "stream-text" }, String(brief))),
        );
      }
      const evidence =
        parentTool && parentTool.args && typeof parentTool.args === "object"
          ? parentTool.args.evidence
          : undefined;
      if (Array.isArray(evidence) && evidence.length) {
        card.append(h("div", { class: "meta-line" }, `传入证据：${evidence.join("、")}`));
      }
    }

    const renderedSubs = new Set();

    for (const item of r.timeline) {
      if (item.type === "step") {
        const b = stepBlock(item, r, turn, v, false);
        if (b) card.append(b);
      } else if (item.type === "tool") {
        if (item.kind === "agent" || item.name === "run_agent") {
          const sub = item.call ? d.byCall.get(item.call) : null;
          if (sub && !renderedSubs.has(sub.id)) {
            renderedSubs.add(sub.id);
            card.append(buildRunCard(sub, turn, d, v, true, item));
            continue;
          }
        }
        card.append(toolRow(item, v, d));
      }
    }

    // Sub-agents that were not tied to a visible run_agent call
    for (const id of d.order) {
      const sub = d.runs.get(id);
      if (sub.parent === r.id && !renderedSubs.has(sub.id)) {
        renderedSubs.add(sub.id);
        const pt = sub.call ? d.toolByCall.get(sub.call) : null;
        card.append(buildRunCard(sub, turn, d, v, true, pt));
      }
    }

    // Live step
    if (r.current && (r.current.text || r.current.reasoning)) {
      card.append(h("div", { class: "live-line" }, h("span", { class: "spinner" }), "模型正在输出…"));
      const b = stepBlock(
        { id: r.current.id, text: r.current.text, reasoning: r.current.reasoning, finish: "" },
        r,
        turn,
        v,
        true,
      );
      if (b) card.append(b);
    } else if (r.status === "running") {
      const runningTool = [...r.timeline].reverse().find((t) => t.type === "tool" && t.status === "running");
      card.append(
        h(
          "div",
          { class: "live-line" },
          h("span", { class: "spinner" }),
          runningTool ? `正在执行：${runningTool.label || runningTool.name}` : "等待模型响应…",
        ),
      );
    }

    // Sub-agent report
    if (!isMain && r.report) {
      card.append(
        detailsBlock(
          v,
          `${r.id}:report`,
          `查看${label}报告 · ${fmtNum(r.report.length)} 字`,
          h("div", { class: "markdown", html: renderMarkdown(r.report) }),
        ),
      );
    }

    // Sub-agent error
    if (!isMain && r.error) {
      card.append(
        h(
          "div",
          { class: "tool-error" },
          `${r.error.kind ? `[${r.error.kind}] ` : ""}${r.error.message || "子 Agent 运行失败"}${r.error.hint ? ` — ${r.error.hint}` : ""}`,
        ),
      );
    }

    return card;
  }

  const CAP_LABEL = { steps: "步数", subagents: "子 Agent 数量", tokens: "token 数", time: "时间" };

  function buildProcess(turn, v, d) {
    const proc = h("div", { class: "process-panel" });

    if (d.plan.length) {
      const done = d.plan.filter((s) => s.status === "done").length;
      proc.append(
        h(
          "div",
          { class: "section" },
          h(
            "div",
            { class: "sec-title" },
            "研究计划",
            h("span", { class: "count" }, `${done}/${d.plan.length}`),
          ),
          h(
            "ol",
            { class: "plan-list" },
            ...d.plan.map((s, idx) =>
              h(
                "li",
                { class: `plan-step ${s.status}`, key: `step-${idx}` },
                h("span", { class: "step-ico" }),
                h("span", null, s.text),
              ),
            ),
          ),
        ),
      );
    }

    if (d.notices.length) {
      proc.append(
        h(
          "div",
          { class: "notices" },
          ...d.notices.map((n) => h("div", { class: `notice ${n.level}` }, n.text)),
        ),
      );
    }

    if (d.mainIds.length) {
      for (const id of d.mainIds) {
        const r = d.runs.get(id);
        if (r) proc.append(buildRunCard(r, turn, d, v, false, null));
      }
    } else if (turn.status === "running") {
      proc.append(
        h("div", { class: "live-line" }, h("span", { class: "spinner" }), "正在启动 TradingAgents…"),
      );
    }

    return proc;
  }

  // ---------------------------------------------------------------------------
  // Rendering: turn card
  // ---------------------------------------------------------------------------

  function errorTitle(error) {
    const kind = (error && error.kind) || "";
    if (kind === "auth") return "模型鉴权失败";
    if (kind === "rate_limited") return "模型请求被限流";
    if (kind === "context") return "上下文超出模型限制";
    if (kind === "provider") return "模型服务返回错误";
    if (kind === "refused") return "请求被模型拒绝";
    if (kind === "content_filter") return "输出被内容审核拦截";
    if (kind === "cancelled") return "已取消";
    if (kind.startsWith("data_")) return "数据源错误";
    return "运行失败";
  }

  function statusChip(turn, d) {
    let cls = "running";
    let text = "研究中";
    let icon = h("span", { class: "spinner" });
    if (turn.status === "completed") {
      if (isCappedTurn(turn, d)) {
        cls = "cancelled";
        text = "已达上限";
      } else {
        cls = "completed";
        text = "已完成";
      }
      icon = null;
    } else if (turn.status === "failed") {
      cls = "failed";
      text = "失败";
      icon = null;
    } else if (turn.status === "cancelled") {
      cls = "cancelled";
      text = "已停止";
      icon = null;
    }
    return h("span", { class: `status-chip ${cls}` }, icon, text);
  }

  function buildAnswerCard(turn, d) {
    const sources = Array.isArray(turn.sources) ? turn.sources : [];
    const card = h("div", { class: "answer-card" });
    const copyBtn = h(
      "button",
      {
        class: "btn btn-ghost btn-small",
        type: "button",
        title: "复制回答文本",
        onclick: async () => {
          const plain = numberCitationsPlain(turn.answer || "", sources);
          try {
            await navigator.clipboard.writeText(plain);
            toast("已复制回答", "ok");
          } catch {
            toast("复制失败，请手动选择文本复制", "error");
          }
        },
      },
      "复制",
    );

    card.append(
      h(
        "div",
        { class: "answer-head" },
        h("span", { class: "answer-title" }, isCappedTurn(turn, d) ? "最终回答（达到上限）" : "最终回答"),
        copyBtn,
      ),
    );

    const md = numberCitationsMd(turn.answer || "", sources, turn.id);
    card.append(h("div", { class: "markdown", html: renderMarkdown(md) }));

    if (Array.isArray(turn.missingCitations) && turn.missingCitations.length) {
      card.append(
        h(
          "div",
          { class: "missing-citations" },
          `回答引用了不存在的来源：${turn.missingCitations.join("、")}（已从正文中省略）`,
        ),
      );
    }

    if (sources.length) {
      card.append(
        h(
          "div",
          { class: "sources" },
          h("div", { class: "sources-title" }, `引用来源（${sources.length}）`),
          h(
            "ul",
            { class: "source-list" },
            ...sources.map((s) =>
              h(
                "li",
                { id: `src-${turn.id}-${s.n}` },
                h("span", { class: "src-n" }, `[${s.n}]`),
                h("code", null, s.tool || "source"),
                " ",
                s.tool === "run_agent" ? `${s.source} report` : s.label || "",
                h("span", { class: "src-meta" }, `· ${s.source || ""}${s.asOf ? ` · 截至 ${s.asOf}` : ""}`),
              ),
            ),
          ),
        ),
      );
    }

    const bits = [];
    if (turn.durationMs) bits.push(`用时 ${fmtDuration(turn.durationMs)}`);
    if (turn.usage) {
      bits.push(`输入 ${fmtNum(turn.usage.inputTokens)} tokens`);
      bits.push(`输出 ${fmtNum(turn.usage.outputTokens)} tokens`);
      if (turn.usage.reasoningTokens) bits.push(`推理 ${fmtNum(turn.usage.reasoningTokens)} tokens`);
      if (turn.usage.cacheReadTokens) bits.push(`缓存命中 ${fmtNum(turn.usage.cacheReadTokens)} tokens`);
    }
    if (bits.length) card.append(h("div", { class: "answer-meta" }, ...bits.map((b) => h("span", null, b))));

    return card;
  }

  function buildTurn(turn, v) {
    const d = deriveTurn(turn);
    const root = h("section", { class: "turn", "data-turn": turn.id });

    // --- question row ---
    const metaBits = [h("span", null, fmtTime(turn.askedAt))];
    if (turn.durationMs) metaBits.push(h("span", null, `用时 ${fmtDuration(turn.durationMs)}`));
    if (turn.usage) {
      metaBits.push(
        h(
          "span",
          null,
          `输入 ${fmtNum(turn.usage.inputTokens)} / 输出 ${fmtNum(turn.usage.outputTokens)} tokens`,
        ),
      );
    }
    if (Array.isArray(turn.sources) && turn.sources.length)
      metaBits.push(h("span", null, `${turn.sources.length} 个来源`));

    root.append(
      h(
        "div",
        { class: "question-row" },
        h("div", { class: "avatar" }, "你"),
        h(
          "div",
          { class: "question-body" },
          h("div", { class: "question-text" }, turn.question || ""),
          h("div", { class: "question-meta" }, statusChip(turn, d), ...metaBits),
        ),
      ),
    );

    // --- process ---
    const hasProcess = d.plan.length || d.notices.length || d.order.length || turn.status === "running";
    if (hasProcess) root.append(buildProcess(turn, v, d));

    // --- terminal states ---
    if (turn.status === "failed") {
      const err = turn.error || {};
      root.append(
        h(
          "div",
          { class: "error-card" },
          h("strong", null, errorTitle(err)),
          h("div", null, err.message || "TradingAgents 运行失败，未返回结果。"),
          err.hint ? h("div", { class: "error-hint" }, `提示：${err.hint}`) : null,
        ),
      );
    } else if (turn.status === "cancelled") {
      root.append(h("div", { class: "cancelled-card" }, "本次研究已停止，未生成最终回答。"));
    } else if (turn.answer && turn.answer.trim()) {
      root.append(buildAnswerCard(turn, d));
    }

    // --- footer: raw events ---
    const events = turn.events || [];
    const logs = turn.logs || [];
    if (events.length || logs.length) {
      const footer = h("div", { class: "turn-footer" });
      const shown = events.slice(-400);
      const rawText =
        shown.map((e) => JSON.stringify(e)).join("\n") +
        (logs.length ? `\n--- 进程日志 ---\n${logs.slice(-100).join("\n")}` : "");
      footer.append(
        detailsBlock(
          v,
          `${turn.id}:raw`,
          `原始事件流 · ${events.length} 条${events.length > 400 ? "（仅显示最近 400 条）" : ""}${logs.length ? ` · 日志 ${logs.length} 行` : ""}`,
          h("pre", { class: "raw-log" }, rawText),
          { cls: "raw", open: false },
        ),
      );
      root.append(footer);
    }

    return root;
  }

  function scheduleRenderTurn(v, turn) {
    if (v.raf) return;
    v.raf = requestAnimationFrame(() => {
      v.raf = 0;
      try {
        const root = buildTurn(turn, v);
        if (v.el && v.el.parentNode) v.el.replaceWith(root);
        else dom.turns.append(root);
        v.el = root;
        renderHeader();
      } catch (err) {
        console.error("render turn failed", err);
      }
      if (stickToBottom) scrollToBottom();
    });
  }

  function renderConversation() {
    const conv = state.conv;
    const turns = conv && Array.isArray(conv.turns) ? conv.turns : [];
    dom.turns.replaceChildren();
    const keep = new Set();
    for (const turn of turns) {
      const v = getTurnView(turn);
      keep.add(turn.id);
      try {
        const root = buildTurn(turn, v);
        v.el = root;
        dom.turns.append(root);
      } catch (err) {
        console.error("render turn failed", err);
      }
    }
    for (const id of [...state.views.keys()]) if (!keep.has(id)) state.views.delete(id);

    dom.emptyState.hidden = turns.length > 0;
    dom.btnExport.disabled = !conv || !turns.length;
    dom.btnPrint.disabled = !conv || !turns.length;

    // empty-state notice
    if (turns.length === 0) {
      const c = state.config;
      const missing = [];
      if (c && !c.hasDeepSeekKey && !c.hasModelApiKey && !c.hasTauricKey) {
        missing.push("未检测到可用的模型凭据（DEEPSEEK_API_KEY）。请确认集群 Secret 已配置并重启 Pod");
      } else if (c && !c.hasTauricKey) {
        missing.push(
          c.akshareGatewayURL
            ? "已接入 AKShare 网关（A股行情/日线可用）；未设置 TAURIC_API_KEY，财报、新闻、宏观等 Tauric 专属数据不可用"
            : "未检测到 TAURIC_API_KEY，且未配置 TRADINGAGENTS_AKSHARE_GATEWAY_URL，行情/日线仅美股可用",
        );
      }
      dom.emptyNotice.hidden = missing.length === 0;
      dom.emptyNotice.textContent = missing.join("；");
    }

    renderHeader();
  }

  // ---------------------------------------------------------------------------
  // Streaming
  // ---------------------------------------------------------------------------

  function applyEndState(turn, payload) {
    if (!payload) return;
    if (payload.status) turn.status = payload.status;
    if (payload.error) turn.error = payload.error;
    if (payload.capped) turn.capped = true;
  }

  function attachStream(runId, turn) {
    if (!runId || !turn || state.streams.has(runId)) return;
    let es;
    try {
      es = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream`);
    } catch (err) {
      console.warn("EventSource failed", err);
      return;
    }
    state.streams.set(runId, es);
    const v = getTurnView(turn);
    let errCount = 0;

    es.addEventListener("envelope", (e) => {
      errCount = 0;
      let env;
      try {
        env = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!turn.events) turn.events = [];
      const events = turn.events;
      const lastSeq = events.length ? events[events.length - 1].seq : -1;
      if (typeof env.seq === "number" && typeof lastSeq === "number" && env.seq <= lastSeq) return; // replay dedupe
      events.push(env);
      const ev = env.event || {};
      if (ev.type === "turn.completed") {
        turn.status = "completed";
        turn.answer = ev.answer || "";
        turn.sources = Array.isArray(ev.sources) ? ev.sources : [];
        if (Array.isArray(ev.missingCitations) && ev.missingCitations.length)
          turn.missingCitations = ev.missingCitations;
        if (ev.usage) turn.usage = ev.usage;
        if (typeof ev.durationMs === "number") turn.durationMs = ev.durationMs;
      } else if (ev.type === "turn.failed") {
        turn.status = "failed";
        turn.error = ev.error || { kind: "internal", message: "运行失败" };
      } else if (ev.type === "turn.cancelled") {
        turn.status = "cancelled";
      } else if (ev.type === "usage.updated") {
        if (ev.usage) turn.usage = ev.usage;
      }
      scheduleRenderTurn(v, turn);
    });

    es.addEventListener("log", (e) => {
      try {
        const d = JSON.parse(e.data);
        if (!turn.logs) turn.logs = [];
        turn.logs.push(d.text);
        scheduleRenderTurn(v, turn);
      } catch {}
    });

    es.addEventListener("end", (e) => {
      let payload = null;
      try {
        payload = JSON.parse(e.data);
      } catch {}
      applyEndState(turn, payload);
      try {
        es.close();
      } catch {}
      state.streams.delete(runId);
      if (state.conv && state.conv.activeRunId === runId) state.conv.activeRunId = null;
      state.stopping = false;
      updateComposer();
      scheduleRenderTurn(v, turn);
      // Pull the canonical, saved state (compacted events, final usage, sources).
      refreshCurrentConversation(true).then(() => {
        refreshConversations();
        updateComposer();
      });
    });

    es.onerror = () => {
      errCount += 1;
      if (es.readyState === EventSource.CLOSED || errCount >= 4) {
        try {
          es.close();
        } catch {}
        state.streams.delete(runId);
        if (state.conv && state.conv.activeRunId === runId) {
          state.conv.activeRunId = null;
          state.stopping = false;
          updateComposer();
        }
        refreshCurrentConversation(true).then(() => updateComposer());
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Sending / stopping
  // ---------------------------------------------------------------------------

  async function sendMessage() {
    const question = (dom.input.value || "").trim();
    if (!question || state.sending) return;
    const conv = state.conv;
    if (conv && conv.activeRunId) {
      toast("当前对话仍在研究，请等待完成或先停止。", "error");
      return;
    }
    state.sending = true;
    updateComposer();
    try {
      if (!state.conv) {
        const summary = await api("/api/conversations", { method: "POST" });
        state.conv = { ...summary, turns: [], sessionId: null };
        history.replaceState(null, "", `#conv=${encodeURIComponent(state.conv.id)}`);
        renderConvList();
      }
      const res = await api(`/api/conversations/${encodeURIComponent(state.conv.id)}/messages`, {
        method: "POST",
        body: JSON.stringify({ question }),
      });
      dom.input.value = "";
      autoGrow();
      const turn = {
        id: res.turnId,
        question,
        askedAt: (res.turn && res.turn.askedAt) || new Date().toISOString(),
        status: "running",
        events: [],
        runId: res.runId,
      };
      state.conv.turns.push(turn);
      state.conv.activeRunId = res.runId;
      stickToBottom = true;
      renderConversation();
      renderSuggestions();
      scrollToBottom();
      attachStream(res.runId, turn);
      refreshConversations();
    } catch (err) {
      if (err.status !== 401) toast(err.message || "发送失败", "error");
    } finally {
      state.sending = false;
      updateComposer();
      if (dom.input) dom.input.focus();
    }
  }

  async function stopRun() {
    const runId = currentRunId();
    if (!runId || state.stopping) return;
    state.stopping = true;
    updateComposer();
    try {
      await api(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
      toast("已请求停止", "ok");
    } catch (err) {
      state.stopping = false;
      updateComposer();
      if (err.status !== 401) toast(err.message, "error");
    }
  }

  // ---------------------------------------------------------------------------
  // Title rename (inline)
  // ---------------------------------------------------------------------------

  function startRename() {
    if (!state.conv || dom.convTitle.dataset.editing === "1") return;
    const original = state.conv.title || "";
    dom.convTitle.dataset.editing = "1";
    const input = document.createElement("input");
    input.value = original;
    input.maxLength = 120;
    input.style.cssText =
      "font:inherit;font-weight:650;width:100%;padding:2px 6px;border:1px solid var(--accent);border-radius:6px;background:var(--panel);color:var(--text);";
    dom.convTitle.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      delete dom.convTitle.dataset.editing;
      const val = input.value.trim();
      input.replaceWith(dom.convTitle);
      if (commit && val) renameCurrent(val);
      else renderHeader();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  }

  // ---------------------------------------------------------------------------
  // Boot & wiring
  // ---------------------------------------------------------------------------

  function cacheDom() {
    dom.chatScroll = $("#chat-scroll");
    dom.turns = $("#turns");
    dom.emptyState = $("#empty-state");
    dom.emptyNotice = $("#empty-notice");
    dom.convList = $("#conv-list");
    dom.convTitle = $("#conv-title");
    dom.convSub = $("#conv-sub");
    dom.sideConfig = $("#side-config");
    dom.suggestions = $("#suggestions");
    dom.input = $("#input");
    dom.btnSend = $("#btn-send");
    dom.btnStop = $("#btn-stop");
    dom.btnExport = $("#btn-export");
    dom.btnPrint = $("#btn-print");
    dom.btnTheme = $("#btn-theme");
    dom.btnRefresh = $("#btn-refresh");
    dom.btnLogout = $("#btn-logout");
    dom.btnNew = $("#new-chat");
    dom.streamBadge = $("#stream-badge");
    dom.composerStatus = $("#composer-status");
    dom.login = $("#login");
    dom.loginForm = $("#login-form");
    dom.loginToken = $("#login-token");
    dom.loginError = $("#login-error");
    dom.toast = $("#toast");
  }

  function wireEvents() {
    dom.btnNew.addEventListener("click", newChat);
    dom.btnSend.addEventListener("click", sendMessage);
    dom.btnStop.addEventListener("click", stopRun);
    dom.input.addEventListener("input", () => {
      autoGrow();
      updateComposer();
    });
    dom.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!dom.btnSend.disabled) sendMessage();
      }
    });
    dom.btnTheme.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      applyTheme(cur === "dark" ? "light" : "dark");
    });
    dom.btnExport.addEventListener("click", () => {
      if (!state.conv) return;
      window.location.href = `/api/conversations/${encodeURIComponent(state.conv.id)}/export?format=md`;
    });
    dom.btnPrint.addEventListener("click", () => window.print());
    if (dom.btnRefresh) {
      dom.btnRefresh.addEventListener("click", async () => {
        await refreshConversations();
        await refreshCurrentConversation(false);
        toast("已刷新", "ok");
      });
    }
    dom.btnLogout.addEventListener("click", logout);
    dom.convTitle.addEventListener("dblclick", startRename);

    dom.chatScroll.addEventListener(
      "scroll",
      () => {
        const s = dom.chatScroll;
        stickToBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 140;
      },
      { passive: true },
    );

    dom.loginForm.addEventListener("submit", submitLogin);

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        dom.input.focus();
      }
    });
  }

  async function boot() {
    try {
      const config = await api("/api/config");
      state.config = config;
      hideLogin();
      renderConfig();
      await refreshConversations();

      const hashMatch = location.hash.match(/^#conv=([^&]+)$/);
      const initialId = hashMatch
        ? decodeURIComponent(hashMatch[1])
        : state.conversations[0] && state.conversations[0].id;
      if (initialId && state.conversations.some((c) => c.id === initialId)) {
        await openConversation(initialId);
      } else {
        state.conv = null;
        renderConversation();
        renderSuggestions();
        updateComposer();
      }
      updateComposer();
    } catch (err) {
      if (err.status !== 401) {
        console.error("boot failed", err);
        toast(err.message || "加载失败", "error");
      }
    }
  }

  function init() {
    cacheDom();
    initTheme();
    onUnauthorized = () => {
      state.authRequired = true;
      showLogin();
    };
    wireEvents();
    renderConversation();
    renderSuggestions();
    updateComposer();
    boot();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
