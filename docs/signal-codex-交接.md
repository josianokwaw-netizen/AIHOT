# Signal 交接给 Codex（2026-12-14）

Signal 是在 AIHOT 框架上改出来的个人信息入口：抓信源 → 模型打分 → 看板。用户不写代码，所有回复、按钮、文档用中文。
先读本文，再读根目录 `AGENTS.md`（框架规则）和 `modules/signal/README.md`。

---

## 1. 两个仓库

| 仓库 | 本机位置 | 远程 | 放什么 |
|---|---|---|---|
| AIHOT 改版（代码） | `A:\Projects\aihot` | `github.com/josianokwaw-netizen/AIHOT` | 后端、后台页面、Signal 模块、抓取脚本、signal-api |
| Signal（看板和规划） | `A:\Projects\signal` | `github.com/josianokwaw-netizen/signal` | 看板 `index.html`、`规划/`（决策记录、调研页、动效网站）、`信源看板/`、`Tools/MediaCrawler` |

两个仓库的 `main` 都是当前最新。提交时用：

```bash
git -c user.name=tenis -c user.email=tttenis69@gmail.com commit
```

---

## 2. 服务和端口（Docker，`A:\Projects\aihot` 下 `docker compose up -d`）

| 容器 | 地址 | 作用 |
|---|---|---|
| aihot-web-1 | http://localhost:3000 | 网站和后台（`/admin`，管理员密码在 `.env`，不要读出来、不要写进任何文件） |
| aihot-api-1 | 容器内 3001 | 后端接口 |
| aihot-worker-1 | — | 采集、打分、归组任务 |
| aihot-db-1 | 容器内 5432 | Postgres。查询：`docker exec aihot-db-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "..."'` |
| aihot-rsshub-1 | http://localhost:1200（只开本机） | RSSHub，容器网络里是 `http://rsshub:1200` |
| aihot-signal-api-1 | http://localhost:8790（只开本机） | Signal 只读接口 + 托管看板页面；文档 `/docs` |

Git Bash 里跑 `docker exec` / `docker cp` 带 `/tmp` 路径时，先 `export MSYS_NO_PATHCONV=1`。

---

## 3. 模型和 API Key：默认用小米 MiMo

- 密钥只放在 `A:\Projects\aihot\.env`，**不提交、不打印、不写进文档**。只引用变量名。
- 默认模型：`LLM_MODEL=mimo-v2.6-flash`，地址和密钥变量是 `XIAOMI_MIMO_BASE_URL`、`XIAOMI_MIMO_API_KEY`。具名模型在 `site/models.ts`：`mimo-v2.6-flash`（打分等）、`mimo-v2.6-flash-think`（打开思考，用于日报）。
- 当前各步骤（`.env` 里的 `*_MODEL`）：
  - 用 MiMo：`SCORE_MODEL`、`UNDERSTAND_MODEL`、`REPORT_MODEL`（think）
  - 用本机 Ollama（`local` = qwen3:8b，方案 B，2026-12-11 起）：`PREFILTER_MODEL`、`STRUCTURE_MODEL`、`SUMMARIZE_MODEL`、`GROUP_MODEL`、`GROUP_REVIEW_MODEL`、`WORDING_MODEL`、`FEEDBACK_MODEL`、`SIGNAL_FLASH_MODEL`、`DIGEST_MODEL`
  - 想全部回到 MiMo：把这些行改成 `mimo-v2.6-flash`，然后 `docker compose up -d api worker`。改之前问用户。
- `ANALYZE_CONCURRENCY=8`（分析并发，框架原来写死 6）。
- MiMo 的预算上限之前申请提高被拒过，**不要绕开预算熔断和回执**（`providers/receipts.ts`）。
- 其他备用：`DEEPSEEK_*`、`DASHSCOPE_*`（含 qwen3-vl-flash 看图）。

---

## 4. 专用 Chrome（可以直接用 CDP 调）

只用这两个专用 Chrome，不碰用户平时的浏览器。连接方式：`http://127.0.0.1:<端口>/json` 列标签页，拿 `webSocketDebuggerUrl` 用 CDP；或 Playwright `connect_over_cdp`。

| 端口 | 资料夹（登录态存在这里） | 用于 | 启动 |
|---|---|---|---|
| 9223 | `A:\Projects\aihot\signal-x\chrome-profile` | X | `python signal-x\x_collector.py --login`（没开时会自动带 `--remote-debugging-port=9223` 启动） |
| 9222 | `A:\Projects\aihot\signal-mc\chrome-profile` | 小红书、抖音、B 站、京东、MakerWorld 等；MediaCrawler 也连它 | `python signal-mc\mc_runner.py --login` |

手动启动（端口没开时）：

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9223 --remote-debugging-address=127.0.0.1 --user-data-dir="A:\Projects\aihot\signal-x\chrome-profile" --no-first-run
```

（9222 同理，换端口和资料夹。）

### 已登录的登录态（2026-12-14 核对）

登录态就是上面两个资料夹本身，连上 CDP 就能用。**不导出 cookie、不复制 token、不把它们写进任何文件或仓库**；资料夹已在 `.gitignore` 里。

| Chrome | 平台 | 账号 | 状态 |
|---|---|---|---|
| 9223 | X | @JosianoK17906（Tenis） | 已登录，今天读过「历史 → 书签」 |
| 9222 | 小红书 | 用户的小红书号 | 已登录（搜索和主页能看，右上角是「我」） |
| 9222 | 抖音 | — | 搜索能用，登录状态没单独核对 |
| 9222 | B 站 | — | 搜索和主页不需要登录，登录状态没核对 |

需要重新登录时：打开登录页，**让用户自己扫码或输入**，账号密码和验证码不经手。

### 用的时候守住

- 慢：页面之间随机隔 25–60 秒，滚动之间 3–6 秒；不要并发开很多页面。用户原话：「注意搜索速率不要太高 不要过快 不要被认为人机以及 agent 代搜」。
- 只看：不点赞、不关注、不发帖、不取消收藏、不点「清除所有书签」之类的按钮。
- 9222 同一时间只跑一件事。小红书抓取和抖音搜索同时用 9222 时，小红书会超时（12-14 发生过）。
- 页面在后台窗口时 Chrome 会冻结它（`document.visibilityState` 是 hidden，evaluate 会超时）。先发 `Page.setWebLifecycleState {state:"active"}`、`Emulation.setFocusEmulationEnabled {enabled:true}`、`Page.bringToFront`。
- X 新版把书签放在 `https://x.com/i/history`（「历史」页「书签」标签），`/i/bookmarks` 会跳过去。

---

## 5. 后端改动（`A:\Projects\aihot`）

都在 Signal 模块里，尽量不改框架：

- `modules/signal/`（模块，登记在 `site/modules/`）
  - `targets.ts` + `pages/targets.tsx`：**抓取名单** `/admin/signal/targets`，表 `signal_crawl_targets`（platform、kind、value、label、note、tags、enabled、source_id、extra）。
  - `x.ts`：X 抓取入库 `POST /api/signal/x/tweets`。
  - `mc.ts`：MediaCrawler 入库 `POST /api/signal/mc/items`；信源 id 规则 `mc-<平台>-[u-]<key>`。
  - `video.ts`：视频转写入库 `POST /api/signal/video/items`（12-14 新增）。
  - `flash.ts` + `pages/alerts.tsx`：快讯快评与提醒（`signal_alerts`、`signal_flash_scores`）。
  - `stream.ts` + `pages/stream.tsx`：**信源汇总**（各工具入库和处理进度；新增「视频转写」一类）。
  - `settings.ts` + `pages/dashboard.tsx`：**看板设置**（看板只读，设置都在后台改）。
  - 迁移：`modules/signal/migrations/0185`–`0189`。
  - 入库接口都用 `.env` 的 `INGEST_TOKEN`（Bearer），不要打印它。
- 打分规则 v2：`industry/prompts/*.md`、`industry/selection.ts`、`industry/taxonomy.ts`（预筛放行 AI + 关注公司 + 宏观财经；新增宏观、公告、评级；SEC 公告不打分直接进「投资 / 财经」）。
- 框架里少量改动：`apps/web/app/routes/admin/layout.tsx`（侧栏「扩展」分组）、`admin/sources.tsx`、`packages/backend/src/admin/sources.ts`、`packages/backend/src/jobs/content.ts`（`ANALYZE_CONCURRENCY`）。
- `signal-api/`：FastAPI 只读接口 `/api/items`（全部内容带推荐理由、全文、作者、配图、互动数、类别）、`/api/settings`，并托管看板。12-14 改了去重逻辑（同一事件、同一主题只留一条）。

---

## 6. 前端改动

- **看板**：`A:\Projects\signal\index.html`，由 signal-api 只读挂载，打开 http://localhost:8790 。改完刷新浏览器即可，不用重建容器。v6：时间线日报、看板只读。
- **后台新页面**（http://localhost:3000/admin 侧栏「扩展」）：抓取名单、信源汇总、提醒与反馈、看板设置。
- **规划页**：`A:\Projects\signal\规划\`。用户喜欢 HTML 选择页（可勾选、有复制按钮、悬停预览），给建议但让他自己选。
  - `规划/动效网站/`：动效选项馆（index、tutorial、demo、design-order、pages/）。
  - `规划/调研/`：各类调研页；`x书签全集.html` 是 X 书签 711 条，可搜索分类。
- 做带动效的网页有现成的 Claude skill：`C:\Users\tenis\.claude\skills\animated-webpage\`（`SKILL.md` + `template.html`），Codex 也可以照着它的流程做。

---

## 7. MediaCrawler 接入

- 位置：`A:\Projects\signal\Tools\MediaCrawler`（自带 `.venv`），仅限非商业用途。
- 封装：`signal-mc/mc_runner.py`（入口 `mc_entry.py`），从 `signal_crawl_targets` 读平台为 xhs / douyin / bilibili / weibo / zhihu 且 enabled 的行。
  - 关键词：`--type search`；博主：`--type creator --creator_id <value>`（抖音博主的 value 是 sec_user_id，`MS4wLjAB…`）。
  - 结果 jsonl 存 `signal-mc/runs/`（已忽略），整理后推 `/api/signal/mc/items`。
- 用法：`python signal-mc\mc_runner.py --once [--only xhs]`；常驻模式每 3–5 小时一轮，北京时间 1–7 点不跑。
- 节奏写死在脚本顶部：每个目标最多 10 条、每步停 8 秒、目标之间 1.5–3 分钟。
- 现状：小红书已跑通（关键词「英伟达」）。12-14 新加 11 个**抖音博主**（标签「抖音对标」），全部 `enabled=false`，等用户决定开哪几个。

---

## 8. RSSHub 修改

- `docker-compose.override.yml` 加了 `rsshub` 和 `signal-api` 两个服务（不改原 compose，方便合上游）。
- RSSHub：`CACHE_TYPE=memory`、`CACHE_EXPIRE=120`；X 备用路由读 `.env` 的 `TWITTER_AUTH_TOKEN`（空着就不启用；这个值用户自己填，不要碰）。
- `.env` 里 `PRIVATE_FEED_HOSTS=rsshub`，AIHOT 才能读容器内地址。
- AIHOT 抓订阅超时 20 秒（`packages/backend/src/lib/http-fetch.ts`）。
- 12-14 信源调整（改在数据库 `sources` 表，不在代码里）：
  - `rsshub-bloomberg` 改用彭博官方 RSS `https://feeds.bloomberg.com/markets/news.rss`，改名「Bloomberg 彭博（官方 RSS）」。原因：RSSHub 逐篇抓正文被 403，常超时。
  - `rss-mit-tech-review-ai` 失败：technologyreview.com 在当前代理节点下 TLS 握手失败。要用户在 Clash 换节点，**不要改代理设置**。
  - `rsshub-eastmoney-strategy` 偶发超时，会自己恢复。
- X 抓取主力不是 RSSHub，是 `signal-x/x_collector.py`（9223 Chrome，读 X 网页自己请求的数据），`python signal-x\x_collector.py --once`。

---

## 9. 其他工具

- 视频转写：只能用这一种调用方式
  `A:/Projects/aihot/signal-video/.venv/Scripts/python.exe A:/Projects/aihot/signal-video/transcribe.py ...`
- 临时脚本放系统临时目录，不放进仓库。

---

## 10. 红线

- 不提交 `.env`、`.data/`、`chrome-profile/`、cookie 文件；不读、不打印 `ADMIN_PASSWORD`、`INGEST_TOKEN`、`TWITTER_AUTH_TOKEN` 和各家 API Key。
- 不用 AIHOT 的名字和 Logo。
- 不下单、不付款；不给个性化投资建议。
- 只看公开可见的内容，不绕过登录，不批量爬取；找不到就写「未找到」，不猜。
- 不改用户的代理 / Clash 设置。
- 提交和推送只在用户要求时做。
- 用户的工作方式：直说，别铺垫；每个计划要有 2 小时内能做完的第一步和完成标准；规划页做多了要提醒他先做出东西。

---

## 11. 待办（12-14）

- 抖音 11 个博主要不要开启抓取（问用户挑哪几个）。
- X 博主对应的 B 站 / 小红书账号已核对出 12 个（对标表在 12-14 的会话里），要不要写进抓取名单（先暂停）。
- MIT Technology Review 等用户换代理节点后再测。
- 各步骤是否全部切回 MiMo（见第 3 节）。
