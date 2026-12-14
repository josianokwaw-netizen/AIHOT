"""Signal 只读接口（决策记录第 13 节）。

只读：数据库连接设成只读事务，写不进任何东西。只在本机 127.0.0.1:8790 开放，不要口令。
看盘台和以后的 Agent 从这里读：快讯和快评分数、提醒、热点、日报、信源状态。
热点和日报直接转 AIHOT 自带的公开接口 /api/v1，快讯、提醒、信源状态查数据库。
"""
import os
from datetime import datetime

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

DB = os.environ["DATABASE_URL"]
AIHOT = os.environ.get("AIHOT_API", "http://api:3001")
ORIGINS = [o for o in os.environ.get("ALLOW_ORIGINS", "").split(",") if o]

pool = ConnectionPool(DB, min_size=1, max_size=4, kwargs={"options": "-c default_transaction_read_only=on", "row_factory": dict_row}, open=False)
app = FastAPI(title="Signal 只读接口", version="0.1", description="只读。快讯、提醒、热点、日报、信源状态。")
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET"], allow_headers=["*"])


@app.on_event("startup")
def _open():
    pool.open()


def q(sql: str, *args):
    with pool.connection() as c:
        return c.execute(sql, args).fetchall()


@app.get("/api/health", summary="服务和数据库是否正常")
def health():
    row = q("SELECT now() AS db_time")[0]
    return {"ok": True, "db_time": row["db_time"]}


@app.get("/api/flash", summary="最近的快讯和快评分数（新的在前）")
def flash(limit: int = Query(100, ge=1, le=500), since: datetime | None = None, min_score: int | None = Query(None, ge=0, le=100)):
    return {"items": q("""
      SELECT a.id, a.source_id, s.name AS source_name, a.title, left(coalesce(nullif(a.body_text, ''), a.excerpt, ''), 600) AS text, a.url,
             coalesce(a.published_at, a.discovered_at) AS at, f.score, f.level, f.title AS short_title, f.reason, f.tickers,
             al.id AS alert_id, al.read_at
      FROM articles a JOIN sources s ON s.id = a.source_id
      LEFT JOIN signal_flash_scores f ON f.article_id = a.id
      LEFT JOIN signal_alerts al ON al.article_id = a.id AND al.kind = 'flash'
      WHERE 'signal-flash' = ANY(s.uses)
        AND (%s::timestamptz IS NULL OR a.discovered_at > %s::timestamptz)
        AND (%s::int IS NULL OR f.score >= %s::int)
      ORDER BY coalesce(a.published_at, a.discovered_at) DESC LIMIT %s""", since, since, min_score, min_score, limit)}


@app.get("/api/alerts", summary="提醒层（新的在前）")
def alerts(limit: int = Query(100, ge=1, le=500), level: str | None = None, unread: bool = False):
    rows = q("""SELECT id, kind, level, title, body, url, source_id, article_id, score, payload, created_at, read_at FROM signal_alerts
      WHERE (%s::text IS NULL OR level = %s) AND (NOT %s OR read_at IS NULL) ORDER BY created_at DESC LIMIT %s""", level, level, unread, limit)
    counts = q("""SELECT count(*) FILTER (WHERE read_at IS NULL)::int AS unread, count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS today
      FROM signal_alerts""")[0]
    return {"items": rows, "counts": counts}


@app.get("/api/sources", summary="信源状态")
def sources():
    rows = q("""SELECT id, name, kind, tier, participation_mode, enabled, health, fail_count, last_fetch_at, last_ok_at, left(last_error, 200) AS last_error,
      (SELECT count(*) FROM articles a WHERE a.source_id = s.id AND a.discovered_at > now() - interval '24 hours')::int AS new_24h
      FROM sources s ORDER BY enabled DESC, fail_count DESC, name""")
    summary = {"total": len(rows), "enabled": sum(r["enabled"] for r in rows), "failing": sum(1 for r in rows if r["enabled"] and r["fail_count"] > 0)}
    return {"summary": summary, "items": rows}


async def aihot(path: str, params: dict | None = None):
    async with httpx.AsyncClient(base_url=AIHOT, timeout=15) as c:
        r = await c.get(path, params=params)
    if r.status_code >= 400:
        raise HTTPException(r.status_code, r.text[:300])
    return r.json()


@app.get("/api/hot", summary="热点（转 AIHOT /api/v1/hot-topics）")
async def hot():
    return await aihot("/api/v1/hot-topics")


@app.get("/api/daily", summary="日报（转 AIHOT /api/v1/dailies/latest 或指定日期）")
async def daily(date: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$")):
    return await aihot(f"/api/v1/dailies/{date}" if date else "/api/v1/dailies/latest")


# ── 全部内容（index.html 的日报 / 分类页 / 详情用）。2026-12-09 用户选：在 signal-api 加 /api/items，带全部字段 ──
# 类别：AIHOT 打分给的 6 类 + Signal 加的 6 类。Signal 加的先按信源标签和标题关键词算（规则），打分打开后再细化。
AIHOT_CAT = {"ai-models": "模型", "ai-products": "产品", "industry": "行业", "paper": "论文", "tip": "教程", "opinion": "观点"}
CATS = ["模型", "投资 / 财经", "产品", "快讯", "行业", "自媒体选题", "教程", "工具", "论文", "X 动态", "观点", "政策 / 地缘"]
FIN_TAGS = {"财经", "关注公司", "公告", "持仓", "SEC", "研报"}
TOOL_RE = __import__("re").compile(r"工具|插件|客户端|开源|GitHub|App\b|浏览器扩展|SDK|CLI", __import__("re").I)
POLICY_RE = __import__("re").compile(r"关税|制裁|出口管制|监管|政策|地缘|冲突|战争|外交|选举|禁令|tariff|sanction|export control", __import__("re").I)
TOOL_SQL = """CASE WHEN 'signal:video' = ANY(s.tags) THEN 'video' WHEN 'signal:mediacrawler' = ANY(s.tags) THEN 'mediacrawler' WHEN 'signal:x-cdp' = ANY(s.tags) OR 'X' = ANY(s.tags) THEN 'x'
  WHEN s.kind = 'rss' AND s.config->>'feedUrl' ILIKE '%%rsshub%%' THEN 'rsshub' WHEN s.kind = 'rss' THEN 'rss'
  WHEN s.kind = 'json_list' THEN 'json' WHEN s.kind = 'mp_account' THEN 'mp' ELSE 'other' END"""
PUBLIC_AIHOT = os.environ.get("AIHOT_PUBLIC", "http://localhost:3000")


# 「打过分」= 最新一次分析有分数且没被拦下。模型关着时 AIHOT 也会把文章标成 analyzed（但没有分数），
# 或者重试几次后标成 failed（Model calls are disabled），这两种都算「待打分」。
_PEND = "(a.processing_state = 'new' OR (a.processing_state = 'failed' AND a.processing_error LIKE 'Model calls are disabled%%'))"
SCORED = "(a.processing_state = 'analyzed' AND an.score IS NOT NULL)"
PENDING_OR_SCORED = f"(a.processing_state = 'analyzed' OR {_PEND})"
_LAST = "(SELECT score FROM analyses x WHERE x.article_id = a.id ORDER BY x.id DESC LIMIT 1)"
SCORED_PLAIN = f"(a.processing_state = 'analyzed' AND {_LAST} IS NOT NULL)"
PENDING_PLAIN = PENDING_OR_SCORED


def _cats(r: dict) -> list[str]:
    if "SEC" in (r["source_tags"] or []):
        return ["投资 / 财经"]
    if "signal:video" in (r["source_tags"] or []):
        return ["自媒体选题"]
    out, tags, title = [], set(r["source_tags"] or []), r["title_zh"] or r["title"] or ""
    if r["category"] in AIHOT_CAT:
        out.append(AIHOT_CAT[r["category"]])
    if "快讯" in tags:
        out.append("快讯")
    if tags & FIN_TAGS:
        out.append("投资 / 财经")
    if r["tool"] == "x":
        out.append("X 动态")
    if r["tool"] == "mediacrawler":
        out.append("自媒体选题")
    if TOOL_RE.search(title) and (r["category"] in (None, "ai-products", "tip") or r["tool"] != "rss"):
        out.append("工具")
    if POLICY_RE.search(title):
        out.append("政策 / 地缘")
    return out or ["行业"]


def _cat_sql(cat: str) -> tuple[str, list]:
    """类别在数据库里怎么筛（和 _cats 的规则一致）。"""
    rev = {v: k for k, v in AIHOT_CAT.items()}
    title = "coalesce(an.title_zh, a.title)"
    if cat in rev:
        return "an.category = %s", [rev[cat]]
    if cat == "快讯":
        return "'快讯' = ANY(s.tags)", []
    if cat == "投资 / 财经":
        return "s.tags && %s::text[]", [sorted(FIN_TAGS)]
    if cat == "X 动态":
        return f"({TOOL_SQL}) = 'x'", []
    if cat == "自媒体选题":
        return f"({TOOL_SQL}) IN ('mediacrawler', 'video')", []
    if cat == "工具":
        return f"{title} ~* %s", [TOOL_RE.pattern]
    if cat == "政策 / 地缘":
        return f"{title} ~* %s", [POLICY_RE.pattern]
    raise HTTPException(400, f"没有这个类别：{cat}")


def _metrics(raw: dict | None) -> dict:
    raw = raw or {}
    if isinstance(raw.get("metrics"), dict):
        return raw["metrics"]
    m = {k2: raw[k] for k, k2 in (("views", "views"), ("favorite", "likes"), ("retweet", "shares"), ("reply", "comments")) if isinstance(raw.get(k), (int, float))}
    return m


ITEM_SQL = f"""SELECT a.id, a.title, a.url, a.author, a.published_at, a.discovered_at, a.processing_state AS state,
  left(coalesce(nullif(a.excerpt, ''), a.body_text, ''), 400) AS excerpt, (coalesce(a.body_text, '') <> '') AS has_body,
  a.media, a.raw, s.id AS source_id, s.name AS source_name, s.tags AS source_tags, {TOOL_SQL} AS tool,
  an.category, an.tags, an.score::float AS score, an.selected, an.title_zh, an.summary_zh, an.reason_zh, an.subjects,
  (SELECT story_id FROM publications p WHERE p.article_id = a.id) AS story_id
  FROM articles a JOIN sources s ON s.id = a.source_id
  LEFT JOIN LATERAL (SELECT category, tags, score, selected, title_zh, summary_zh, reason_zh, subjects FROM analyses
    WHERE article_id = a.id ORDER BY id DESC LIMIT 1) an ON true"""


SEC_CIK = __import__("re").compile(r"\s*\(CIK \d+\)\s*$")


def _sec_title(r: dict) -> str:
    """SEC 公告标题原来是「公司 (代码) (CIK …)」，改成「公司 (代码)：8-K 重大事件」。"""
    form = __import__("re").sub(r"^SEC\s*|（.*?）", "", r["source_name"] or "").strip()
    return f"{SEC_CIK.sub('', r['title'] or '')}：{form}"


def _shape(r: dict) -> dict:
    sec = "SEC" in (r["source_tags"] or [])
    if sec:
        r = {**r, "title_zh": _sec_title(r)}
    imgs = [m.get("poster") or m.get("url") for m in (r["media"] or []) if isinstance(m, dict) and (m.get("poster") or m.get("url"))][:3]
    return {
        "id": r["id"], "title": r["title_zh"] or r["title"], "originalTitle": r["title"],
        "summary": r["summary_zh"] or r["excerpt"] or "", "reason": r["reason_zh"] or "",
        "url": r["url"], "aihotUrl": f"{PUBLIC_AIHOT}/items/{r['id']}", "hasBody": r["has_body"],
        "source": {"id": r["source_id"], "name": r["source_name"], "tags": r["source_tags"]}, "tool": r["tool"],
        "author": r["author"], "publishedAt": r["published_at"], "discoveredAt": r["discovered_at"],
        "state": "notice" if sec else "video" if "signal:video" in (r["source_tags"] or []) else "scored" if (r["state"] == "analyzed" and r["score"] is not None) else "pending", "score": r["score"], "selected": r["selected"],
        "aihotCategory": r["category"], "categories": _cats(r), "tags": r["tags"] or [],
        "images": imgs, "metrics": _metrics(r["raw"]),
    }


@app.get("/api/items", summary="全部内容：类别、工具、状态、搜索；带推荐理由、作者、配图、互动数")
def items(category: str | None = None, tool: str | None = None, q_: str | None = Query(None, alias="q", max_length=100),
          scored: bool = True, before: datetime | None = None, hours: int = Query(168, ge=1, le=24 * 60),
          limit: int = Query(60, ge=1, le=200), sort: str = Query("time", pattern="^(time|score)$"),
          offset: int = Query(0, ge=0, le=5000), selected: bool = False):
    """sort=time 按入库时间倒序（翻页用 before）；sort=score 按分数从高到低（翻页用 offset，没分的 SEC 公告排最后）。
    scored=true 只给打过分且通过的（analyzed）；false 时也给待处理的（new），预筛跳过 / 拦下 / 出错的永远不给。"""
    where, args = ["a.discovered_at > now() - make_interval(hours => %s)"], [hours]
    # SEC 公告不打分，直接进「投资 / 财经」（用户 2026-12-10）
    where.append(f"(('SEC' = ANY(s.tags) OR 'signal:video' = ANY(s.tags)) OR ({SCORED if scored else PENDING_OR_SCORED} AND s.participation_mode <> 'isolated'))")
    if before:
        where.append("a.discovered_at < %s"); args.append(before)
    if selected:  # 日报顶部「精选」：AIHOT 判为入选的
        where.append("an.selected IS TRUE")
    if tool:
        where.append(f"({TOOL_SQL}) = %s"); args.append(tool)
    if q_ and len(q_.strip()) >= 2:
        where.append("(a.title ILIKE %s OR an.title_zh ILIKE %s OR a.excerpt ILIKE %s)"); args += [f"%{q_.strip()}%"] * 3
    if category:
        cond, cargs = _cat_sql(category)
        where.append(cond); args += cargs
    if selected:
        # 精选：同一事件（AIHOT 的 story）只留分最高的一条；同一家公司最多一条，免得一屏都是同一件事
        rows, seen = [], set()
        for r in q(f"{ITEM_SQL} WHERE {' AND '.join(where)} ORDER BY an.score DESC NULLS LAST, a.discovered_at DESC LIMIT %s", *args, limit * 8):
            keys = {f"story:{r['story_id'] or r['id']}"} | {f"subj:{x}" for x in (r["subjects"] or [])}
            if not keys & seen:
                seen |= keys; rows.append(r)
        rows = rows[:limit]
    elif sort == "score":
        rows = q(f"{ITEM_SQL} WHERE {' AND '.join(where)} ORDER BY an.score DESC NULLS LAST, a.discovered_at DESC LIMIT %s OFFSET %s", *args, limit, offset)
    else:
        rows = q(f"{ITEM_SQL} WHERE {' AND '.join(where)} ORDER BY a.discovered_at DESC LIMIT %s", *args, limit)
    out = [_shape(r) for r in rows]
    counts = q(f"""SELECT {TOOL_SQL} AS tool, count(*)::int AS n FROM articles a JOIN sources s ON s.id = a.source_id
      WHERE a.discovered_at > now() - make_interval(hours => %s)
      AND ('SEC' = ANY(s.tags) OR 'signal:video' = ANY(s.tags) OR ({SCORED_PLAIN if scored else PENDING_PLAIN} AND s.participation_mode <> 'isolated')) GROUP BY 1""", hours)
    return {"categories": CATS, "tools": {c["tool"]: c["n"] for c in counts}, "items": out,
            "next": (out[-1]["discoveredAt"] if sort == "time" else offset + limit) if len(out) == limit else None}


@app.get("/api/items/{item_id}", summary="单条内容，带全文")
def item(item_id: str):
    rows = q(f"{ITEM_SQL} WHERE a.id = %s", item_id)
    if not rows:
        raise HTTPException(404, "没有这条")
    body = q("SELECT left(coalesce(nullif(body_text, ''), excerpt, ''), 30000) AS body FROM articles WHERE id = %s", item_id)[0]["body"]
    return {**_shape(rows[0]), "body": body}


# ── 看板设置（控制台「看板设置」页写，这里只读）。表还没建或没保存过时给默认值 ──
DEFAULT_SETTINGS = {
    "overview": [{"key": k, "on": k != "cats"} for k in ["today", "flash", "hot", "alerts", "rising", "ind", "src", "cats"]],
    "keywords": ["英伟达", "小米"], "showPending": False,
    "motion": {"flashGap": 3, "indSpeed": 40, "srcSpeed": 30, "hoverPause": True},
}


@app.get("/api/settings", summary="看板设置（只读；在控制台 /admin/signal/dashboard 改）")
def settings():
    try:
        rows = q("SELECT value, updated_at FROM signal_settings WHERE key = 'dashboard'")
    except Exception:  # noqa: BLE001  表还没建
        rows = []
    v = {**DEFAULT_SETTINGS, **(rows[0]["value"] if rows else {})}
    v["motion"] = {**DEFAULT_SETTINGS["motion"], **v.get("motion", {})}
    return {"settings": v, "updatedAt": rows[0]["updated_at"] if rows else None}


# ── 托管看板页面：打开 http://localhost:8790 就是 index.html（文件挂载自 A:\Projects\signal\index.html，改了刷新即生效） ──
from fastapi.responses import FileResponse  # noqa: E402

WEB_INDEX = os.environ.get("WEB_INDEX", "/app/web/index.html")


@app.get("/", include_in_schema=False)
def home():
    if not os.path.exists(WEB_INDEX):
        raise HTTPException(404, "没找到 index.html，检查 docker-compose.override.yml 里的挂载")
    return FileResponse(WEB_INDEX, media_type="text/html", headers={"Cache-Control": "no-store"})
