# TradingAgents 研究台（Web 控制台）

`web/` 是 TradingAgents 的浏览器控制台：把 `tradingagents --prompt=... --json` 的逐行 JSON 事件流包装成可交互的网页，零 npm 依赖（只需 Node 22+ 与 `tradingagents` 可执行文件）。

## 功能

- **对话式研究**：输入自然语言问题，服务端以 `--json` 事件流模式运行 CLI；同一对话内的后续提问会用 `--resume <sessionId>` 接续上下文。
- **实时过程**：研究计划（`plan.updated`）、子 Agent 状态（`agent.*`）、工具调用与结果预览（`tool.*`）、模型思考与正文流（`model.reasoning.delta` / `model.text.delta`）、用量统计（`usage.updated`）通过 SSE 实时渲染。
- **引用来源**：回答中的 `[n]` 编号可点击，展开对应来源（工具、数据快照、子 Agent 报告）。
- **历史记录**：对话保存在服务端数据目录（`/data/web/conversations`，容器内），刷新页面或重启浏览器后可继续；支持重命名、删除、导出 Markdown、打印/PDF。
- **取消运行**：运行中可随时停止（向 CLI 发送 SIGTERM，退出码 130）。
- **访问口令（可选）**：设置 `WEB_TOKEN` 后需登录（Cookie 或 `x-auth-token` 头）。
- **主题**：浅色 / 深色切换；移动端自适应。

## 运行

```bash
# 本机：需要已安装 tradingagents（或设置 TRADINGAGENTS_BIN）
node web/server.mjs
# 打开 http://127.0.0.1:3000

# 容器内（镜像默认命令）
node /app/web/server.mjs
```

## 环境变量

| 变量                                                                  | 默认值                    | 说明                                                                      |
| --------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------- |
| `WEB_PORT` / `PORT`                                                   | `3000`                    | 监听端口                                                                  |
| `HOST`                                                                | `0.0.0.0`                 | 监听地址                                                                  |
| `TRADINGAGENTS_BIN`                                                   | `tradingagents`           | CLI 可执行文件路径                                                        |
| `TRADINGAGENTS_HOME`                                                  | `~/.tauric/tradingagents` | CLI 会话存储目录；网页对话记录存于其下 `web/`                             |
| `WEB_DATA_DIR`                                                        | `$TRADINGAGENTS_HOME/web` | 网页对话记录目录                                                          |
| `WEB_TOKEN`                                                           | 空（不鉴权）              | 访问口令；登录后发放 HttpOnly Cookie                                      |
| `MAX_CONCURRENT_RUNS`                                                 | `3`                       | 同时运行的研究任务上限                                                    |
| `DEEPSEEK_API_KEY` / `TAURIC_API_KEY` / `TRADINGAGENTS_MODEL_API_KEY` | —                         | 透传给 CLI 的模型与数据源密钥（`/api/config` 只返回是否已配置，不返回值） |

## HTTP 接口

| 方法                 | 路径                                      | 说明                                                               |
| -------------------- | ----------------------------------------- | ------------------------------------------------------------------ |
| GET                  | `/api/health`                             | 健康检查 `{"ok":true}`                                             |
| POST                 | `/api/login` / `/api/logout`              | 口令登录 / 退出（启用 `WEB_TOKEN` 时）                             |
| GET                  | `/api/config`                             | 版本、是否启用口令、并发上限、密钥是否已配置                       |
| GET / POST           | `/api/conversations`                      | 列出 / 新建对话                                                    |
| GET / PATCH / DELETE | `/api/conversations/:id`                  | 读取（含事件）/ 重命名 / 删除                                      |
| POST                 | `/api/conversations/:id/messages`         | 发送提问，启动一次运行 `{runId, turnId}`                           |
| GET                  | `/api/conversations/:id/export?format=md` | 导出 Markdown                                                      |
| GET                  | `/api/runs/:runId/stream`                 | SSE：`envelope`（CLI 事件）、`log`（stderr 行）、`end`（最终状态） |
| POST                 | `/api/runs/:runId/cancel`                 | 停止运行                                                           |

## 目录

```
web/
├── server.mjs          # HTTP/SSE 服务端（Node 22+ 内置模块）
└── public/
    ├── index.html      # 页面骨架
    ├── styles.css      # 主题与布局
    └── app.js          # 前端渲染：事件聚合、Markdown、引用、导出
```
