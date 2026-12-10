"""Signal 的 MediaCrawler 抓取程序：小红书、抖音、B 站、微博、知乎。

用法（在 A:\\Projects\\aihot 下）：
  python signal-mc\\mc_runner.py --once            把名单里每个关键词 / 博主抓一遍就退出
  python signal-mc\\mc_runner.py --once --only xhs  只跑小红书
  python signal-mc\\mc_runner.py --login           只打开专用 Chrome 到小红书，你慢慢扫码登录（不限时）
  python signal-mc\\mc_runner.py                   一直跑，每 3–5 小时一轮（夜里不跑）

要抓什么：后台「抓取名单」里平台选小红书 / 抖音 / B 站 / 微博 / 知乎，类型选「关键词」或「博主」。
第一次跑某个平台会弹出浏览器让你扫码登录（MediaCrawler 会记住登录状态，之后不用再扫）。
做法：调 MediaCrawler（A:\\Projects\\signal\\Tools\\MediaCrawler，仅限非商业用途）把结果存成 jsonl，
这里读出来整理成统一格式，推到 AIHOT（/api/signal/mc/items，用 .env 的 INGEST_TOKEN）。只看，不互动。
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

BJ = timezone(timedelta(hours=8))

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
MC_ROOT = Path(r"A:\Projects\signal\Tools\MediaCrawler")
MC_PY = MC_ROOT / ".venv" / "Scripts" / "python.exe"
AIHOT = "http://localhost:3000"
# ── 节奏：慢一点、像人在看（用户 2026-12-04 要求） ──
NOTES_PER_TARGET = 10           # 每个关键词 / 博主最多看 10 条
SLEEP_SEC = 8                   # MediaCrawler 内部每步停 8 秒（它默认 2 秒，太快）
GAP_SECONDS = (90, 180)         # 两个关键词之间随机停 1.5–3 分钟
ROUND_HOURS = (3, 5)            # 两轮之间隔 3–5 小时
NIGHT = range(1, 8)             # 北京时间 1–7 点不跑
TARGETS_PER_ROUND = 6           # 一轮最多跑 6 个关键词 / 博主，名单长就分几轮轮流
MC_NAME = {"xhs": "xhs", "douyin": "dy", "bilibili": "bili", "weibo": "wb", "zhihu": "zhihu"}
# MediaCrawler 连一个开着的专用 Chrome（端口 9222，和 X 的 9223 分开），登录状态存在 chrome-profile，不进 git。
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
CDP_PORT = 9222
PROFILE = HERE / "chrome-profile"


def cdp_up() -> bool:
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/version", timeout=2)
        return True
    except Exception:  # noqa: BLE001
        return False


def ensure_chrome() -> None:
    if cdp_up():
        return
    PROFILE.mkdir(exist_ok=True)
    subprocess.Popen([CHROME, f"--remote-debugging-port={CDP_PORT}", "--remote-debugging-address=127.0.0.1",
                      f"--user-data-dir={PROFILE}", "--no-first-run", "--no-default-browser-check", "about:blank"])
    for _ in range(30):
        time.sleep(1)
        if cdp_up():
            return
    raise RuntimeError("专用 Chrome 没启动起来")


def env_token() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("INGEST_TOKEN="):
            return line.split("=", 1)[1].strip()
    sys.exit(".env 里没有 INGEST_TOKEN")


TOKEN = env_token()


def api(path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(AIHOT + path, method="POST" if body is not None else "GET",
                                 data=json.dumps(body, ensure_ascii=False).encode() if body is not None else None,
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())


# ── 把各平台的 jsonl 整理成统一格式 ──
def num(v) -> float | None:
    """'1.2万' / '3,456' / 12 → 数字。"""
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).replace(",", "").strip()
    m = re.match(r"^([\d.]+)\s*([万wW亿]?)", s)
    if not m:
        return None
    n = float(m.group(1))
    return n * {"万": 1e4, "w": 1e4, "W": 1e4, "亿": 1e8}.get(m.group(2), 1)


def when(v) -> str | None:
    if v in (None, "", 0):
        return None
    try:
        t = float(v)
        if t > 1e12:
            t /= 1000
        return datetime.fromtimestamp(t, tz=timezone.utc).isoformat()
    except (TypeError, ValueError):
        pass
    s = str(v).strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%a %b %d %H:%M:%S %z %Y"):
        try:
            d = datetime.strptime(s, fmt)
            if d.tzinfo is None:  # 国内平台给的是北京时间
                d = d.replace(tzinfo=BJ)
            return d.isoformat()
        except ValueError:
            continue
    return None


def pick(d: dict, *keys):
    for k in keys:
        if d.get(k) not in (None, ""):
            return d[k]
    return None


def normalize(platform: str, d: dict) -> dict | None:
    pid = pick(d, "note_id", "aweme_id", "video_id", "content_id", "id")
    url = pick(d, "note_url", "aweme_url", "video_url", "content_url", "url")
    if not pid or not url or not str(url).startswith("http"):
        return None
    text = str(pick(d, "desc", "content", "content_text", "desc_text") or "")
    title = str(pick(d, "title") or "")
    imgs = d.get("image_list") or []
    if isinstance(imgs, str):
        imgs = [u for u in imgs.split(",") if u.startswith("http")]
    cover = pick(d, "video_cover_url", "cover_url")
    if cover and str(cover).startswith("http"):
        imgs = [cover, *imgs]
    tags = d.get("tag_list") or []
    if isinstance(tags, str):
        tags = [t for t in tags.split(",") if t]
    metrics = {}
    for k, name in (("liked_count", "likes"), ("comment_count", "comments"), ("comments_count", "comments"),
                    ("collected_count", "collects"), ("share_count", "shares"), ("shared_count", "shares"),
                    ("video_play_count", "plays"), ("voteup_count", "likes")):
        n = num(d.get(k))
        if n is not None:
            metrics[name] = n
    return {
        "id": str(pid)[:120],
        "url": str(url)[:2000],
        "title": title[:500],
        "text": text[:20000],
        "author": (str(pick(d, "nickname", "user_nickname", "author") or "")[:200]) or None,
        "publishedAt": when(pick(d, "time", "create_time", "created_time", "publish_time")),
        "images": [u[:2000] for u in imgs if isinstance(u, str) and u.startswith("http")][:20],
        "metrics": metrics,
        "tags": [str(t)[:80] for t in tags][:30],
        "keyword": pick(d, "source_keyword"),
    }


def run_target(t: dict) -> None:
    mc = MC_NAME[t["platform"]]
    out = HERE / "runs" / datetime.now().strftime("%Y%m%d-%H%M%S") / t["sourceId"]
    out.mkdir(parents=True, exist_ok=True)
    args = [str(MC_PY), str(HERE / "mc_entry.py"), "--platform", mc, "--lt", "qrcode",
            "--get_comment", "false", "--headless", "false", "--save_data_option", "jsonl",
            "--save_data_path", str(out), "--crawler_max_notes_count", str(NOTES_PER_TARGET), "--max_concurrency_num", "1"]
    if t["kind"] == "creator":
        args += ["--type", "creator", "--creator_id", t["value"]]
    else:
        args += ["--type", "search", "--keywords", t["value"]]
    env = {**os.environ, "MC_ROOT": str(MC_ROOT), "MC_SLEEP": str(SLEEP_SEC), "PYTHONIOENCODING": "utf-8"}
    ensure_chrome()
    print(f"{time.strftime('%H:%M:%S')} {t['platform']} {t['kind']} {t['value']}：开始（第一次会弹浏览器让你扫码）", flush=True)
    proc = subprocess.run(args, cwd=MC_ROOT, env=env, timeout=40 * 60, capture_output=True, text=True, encoding="utf-8", errors="replace")
    (out / "mediacrawler.log").write_text((proc.stdout or "") + "\n--- stderr ---\n" + (proc.stderr or ""), encoding="utf-8")
    items, seen = [], set()
    for f in out.rglob("*contents*.jsonl"):
        for line in f.read_text(encoding="utf-8").splitlines():
            try:
                it = normalize(t["platform"], json.loads(line))
            except json.JSONDecodeError:
                continue
            if it and it["id"] not in seen:
                seen.add(it["id"])
                items.append(it)
    if not items:
        err = f"MediaCrawler 没拿到内容（退出码 {proc.returncode}），日志：{out / 'mediacrawler.log'}"
        print("  " + err, flush=True)
        api("/api/signal/mc/failure", {"sourceId": t["sourceId"], "error": err[:300]})
        return
    res = api("/api/signal/mc/items", {"targetId": t["targetId"], "sourceId": t["sourceId"], "platform": t["platform"],
                                       "label": t["label"], "items": items})
    print(f"  拿到 {len(items)} 条，新入库 {res.get('created', 0)} 条", flush=True)


def one_round(only: str | None, offset: int) -> int:
    targets = [t for t in api("/api/signal/mc/targets")["targets"] if not only or t["platform"] == only]
    if not targets:
        print("抓取名单里还没有小红书 / 抖音 / B 站 / 微博 / 知乎的关键词或博主。", flush=True)
        return offset
    batch = (targets[offset:] + targets[:offset])[:TARGETS_PER_ROUND]
    for i, t in enumerate(batch):
        try:
            run_target(t)
        except Exception as e:  # noqa: BLE001
            print(f"  出错：{e}", flush=True)
            try:
                api("/api/signal/mc/failure", {"sourceId": t["sourceId"], "error": str(e)[:300]})
            except Exception:  # noqa: BLE001
                pass
        if i < len(batch) - 1:
            time.sleep(random.uniform(*GAP_SECONDS))
    return (offset + len(batch)) % len(targets)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--only", choices=list(MC_NAME))
    ap.add_argument("--login", action="store_true")
    a = ap.parse_args()
    if a.login:
        ensure_chrome()
        subprocess.Popen([CHROME, f"--user-data-dir={PROFILE}", "https://www.rednote.com/"])
        print("专用 Chrome 已打开小红书。登录好后直接关掉这个提示即可，登录状态会保存在 signal-mc/chrome-profile。")
        return
    if not MC_PY.exists():
        sys.exit(f"找不到 MediaCrawler 的 Python：{MC_PY}")
    offset = 0
    while True:
        bj_hour = (datetime.now(timezone.utc).hour + 8) % 24
        if a.once or bj_hour not in NIGHT:
            offset = one_round(a.only, offset)
        if a.once:
            return
        time.sleep(random.uniform(*ROUND_HOURS) * 3600)


if __name__ == "__main__":
    main()
