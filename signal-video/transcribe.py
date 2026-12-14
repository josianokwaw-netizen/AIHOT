"""Signal 的视频转写：YouTube / B 站 / 抖音（或本地视频文件）→ 字幕稿 → 推到 AIHOT。

做法（2026-12-11 用户要求先把这套技术栈跑通）：
  1. 先拿现成字幕（yt-dlp：YouTube 自动字幕、B 站 CC 字幕）；
  2. 没有字幕就只下音频，用 faster-whisper 在本机显卡（RTX 3070）上转写口播；
  3. 按时间切成「开头 15 秒（钩子）/ 中段 / 结尾 20 秒」，再附逐句稿（带时间），方便拆结构；
  4. 存一份到 signal-video/runs/，再推到 AIHOT（/api/signal/video/items，用 .env 的 INGEST_TOKEN）。

用法（在 A:\\Projects\\aihot 下）：
  signal-video\\.venv\\Scripts\\python.exe signal-video\\transcribe.py <视频链接或本地文件> [更多…]
  加 --no-push 只转写不入库；加 --cookies cookies.txt 给需要登录的平台（B 站部分字幕、抖音）；
  加 --whisper 强制自己转写（不用平台字幕）。
抖音链接用 yt-dlp 常常要登录 cookie；拿不到时，先用 MediaCrawler 把视频下载到本地，再把文件路径传进来。
不点赞、不关注、不评论，只看和转写；节奏慢，一次几个视频。
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import time

for _s in (sys.stdout, sys.stderr):  # Windows 终端默认 GBK，中文和特殊字符会报错
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
RUNS = HERE / "runs"
AIHOT = "http://localhost:3000"
WHISPER_MODEL = os.environ.get("SIGNAL_WHISPER_MODEL", "large-v3-turbo")
SUB_LANGS = ["zh-Hans", "zh-CN", "zh", "zh-Hant", "ai-zh", "en", "en-US"]
HOOK_SEC, END_SEC = 15, 20
GAP_SECONDS = 20  # 两个视频之间停一会儿，别太快


def find_ffmpeg() -> str | None:
    for c in [os.environ.get("FFMPEG_DIR", "")] + glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\ffmpeg-*\bin")):
        if c and Path(c, "ffmpeg.exe").exists():
            return c
    return None


FFMPEG_DIR = find_ffmpeg()
if FFMPEG_DIR:
    os.environ["PATH"] = FFMPEG_DIR + os.pathsep + os.environ["PATH"]
# faster-whisper 在 Windows 上要找到 pip 装的 CUDA 库（cuBLAS、cuDNN）
for sub in ("cublas", "cudnn"):
    for d in glob.glob(str(HERE / ".venv" / "Lib" / "site-packages" / "nvidia" / sub / "bin")):
        os.environ["PATH"] = d + os.pathsep + os.environ["PATH"]
        if hasattr(os, "add_dll_directory"):
            os.add_dll_directory(d)


def env_token() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("INGEST_TOKEN="):
            return line.split("=", 1)[1].strip()
    raise SystemExit(".env 里没有 INGEST_TOKEN")


def push(items: list[dict]) -> dict:
    req = urllib.request.Request(f"{AIHOT}/api/signal/video/items", json.dumps({"items": items}).encode(),
                                 {"content-type": "application/json", "authorization": f"Bearer {env_token()}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def fmt(t: float) -> str:
    t = int(t)
    return f"{t // 3600}:{t % 3600 // 60:02d}:{t % 60:02d}" if t >= 3600 else f"{t // 60:02d}:{t % 60:02d}"


# ── 平台字幕 ──
def parse_vtt(text: str) -> list[dict]:
    segs, cur = [], None
    for line in text.splitlines():
        m = re.match(r"(\d+:)?(\d+):(\d+)[.,](\d+)\s+-->\s+(\d+:)?(\d+):(\d+)[.,](\d+)", line)
        if m:
            h = int((m.group(1) or "0:")[:-1]); s = h * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 1000
            h2 = int((m.group(5) or "0:")[:-1]); e = h2 * 3600 + int(m.group(6)) * 60 + int(m.group(7)) + int(m.group(8)) / 1000
            cur = {"start": s, "end": e, "text": ""}; segs.append(cur); continue
        if cur is not None and line.strip() and not line.startswith(("WEBVTT", "NOTE", "Kind:", "Language:")):
            t = re.sub(r"<[^>]+>", "", line).strip()
            if t and not cur["text"].endswith(t):
                cur["text"] = (cur["text"] + " " + t).strip()
    # YouTube 自动字幕会滚动重复：相邻重复的去掉
    out = []
    for s in segs:
        if not s["text"]:
            continue
        if out and (s["text"] == out[-1]["text"] or s["text"].startswith(out[-1]["text"])):
            out[-1]["text"], out[-1]["end"] = s["text"], s["end"]; continue
        if out and out[-1]["text"].endswith(s["text"]):
            continue
        out.append(s)
    return out


def parse_bili_json(text: str) -> list[dict]:
    data = json.loads(text)
    return [{"start": b["from"], "end": b["to"], "text": b["content"]} for b in data.get("body", [])]


def ydl_opts(work: Path, cookies: str | None) -> dict:
    o = {"quiet": True, "no_warnings": True, "outtmpl": str(work / "%(id)s.%(ext)s"), "noplaylist": True}
    if cookies:
        o["cookiefile"] = cookies
    if FFMPEG_DIR:
        o["ffmpeg_location"] = FFMPEG_DIR
    return o


def fetch_info_and_subs(url: str, work: Path, cookies: str | None) -> tuple[dict, list[dict] | None, str | None]:
    import yt_dlp
    opts = ydl_opts(work, cookies) | {"skip_download": True, "writesubtitles": True, "writeautomaticsub": True,
                                       "subtitleslangs": SUB_LANGS, "subtitlesformat": "vtt/json/best"}
    with yt_dlp.YoutubeDL(opts) as y:
        info = y.extract_info(url, download=True)
    files = sorted(glob.glob(str(work / f"{info['id']}.*.vtt")) + glob.glob(str(work / f"{info['id']}.*.json")))
    files = [f for f in files if not f.endswith(".info.json") and "danmaku" not in f]
    rank = lambda f: next((i for i, l in enumerate(SUB_LANGS) if f".{l}." in f), 99)
    for f in sorted(files, key=rank):
        text = Path(f).read_text(encoding="utf-8", errors="ignore")
        segs = parse_bili_json(text) if f.endswith(".json") else parse_vtt(text)
        if len(segs) >= 3:
            lang = Path(f).suffixes[-2].lstrip(".") if len(Path(f).suffixes) >= 2 else "?"
            return info, segs, f"平台字幕（{lang}）"
    return info, None, None


def download_audio(url: str, work: Path, cookies: str | None) -> Path:
    import yt_dlp
    opts = ydl_opts(work, cookies) | {"format": "bestaudio/best",
                                       "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "m4a"}]}
    with yt_dlp.YoutubeDL(opts) as y:
        info = y.extract_info(url, download=True)
    hits = glob.glob(str(work / f"{info['id']}.m4a")) or glob.glob(str(work / f"{info['id']}.*"))
    return Path(hits[0])


# ── 自己转写 ──
_model = None


def load_audio(path: Path):
    """用 ffmpeg 解成 16kHz 单声道（faster-whisper 自带的 PyAV 解码和新版 av 不兼容）。"""
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-nostdin", "-i", str(path), "-ac", "1", "-ar", "16000", "-f", "s16le", "-loglevel", "error", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0


def whisper(path: Path) -> tuple[list[dict], str]:
    global _model
    from faster_whisper import WhisperModel
    if _model is None:
        try:
            _model = (WhisperModel(WHISPER_MODEL, device="cuda", compute_type="int8_float16"), "显卡")
        except Exception as e:  # noqa: BLE001  显存不够（本地大模型占着）或没装好 CUDA：退回 CPU
            print(f"  显卡转写不可用（{str(e)[:80]}），改用 CPU，会慢一些")
            _model = (WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8"), "CPU")
    m, where = _model
    t = time.time()
    try:
        segs, info = m.transcribe(load_audio(path), vad_filter=True, beam_size=5, initial_prompt="以下是普通话的句子，使用简体中文标点。")
        out = [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segs]
    except RuntimeError as e:
        if where == "显卡":
            print(f"  显卡转写出错（{str(e)[:80]}），改用 CPU 重试")
            _model = (WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8"), "CPU")
            return whisper(path)
        raise
    return out, f"自动转写（faster-whisper {WHISPER_MODEL}，{where}，{info.language}，用时 {time.time() - t:.0f} 秒）"


# ── 拆结构 ──
def structure(segs: list[dict], duration: float | None) -> dict:
    dur = duration or (segs[-1]["end"] if segs else 0)
    hook = [s for s in segs if s["start"] < HOOK_SEC]
    end = [s for s in segs if s["start"] >= max(dur - END_SEC, HOOK_SEC)]
    mid = [s for s in segs if s not in hook and s not in end]
    j = lambda xs: "".join(x["text"] if re.search(r"[\u4e00-\u9fff]", x["text"]) else " " + x["text"] for x in xs).strip()
    chars = sum(len(s["text"]) for s in segs)
    return {"hook": j(hook), "middle": j(mid), "ending": j(end), "durationSec": round(dur),
            "chars": chars, "charsPerMinute": round(chars / (dur / 60)) if dur else None, "lines": len(segs)}


def body_text(meta: dict, segs: list[dict], st: dict, how: str) -> str:
    m = meta["metrics"]
    stat = " · ".join(f"{k} {v}" for k, v in (("播放", m.get("plays")), ("点赞", m.get("likes")), ("评论", m.get("comments"))) if v)
    head = [f"【视频】{meta['platformName']} · {meta['author'] or '未知作者'} · 时长 {fmt(st['durationSec'])}" + (f" · {stat}" if stat else ""),
            f"【字幕来源】{how}；共 {st['lines']} 句、{st['chars']} 字，语速约 {st['charsPerMinute'] or '?'} 字/分钟", "",
            f"【开头 0–{HOOK_SEC} 秒 · 钩子】", st["hook"] or "（这段没有说话）", "",
            "【中段】", st["middle"] or "（无）", "",
            f"【结尾 最后 {END_SEC} 秒 · 收尾 / 引导】", st["ending"] or "（无）", "",
            "【逐句稿】"]
    return "\n".join(head + [f"[{fmt(s['start'])}] {s['text']}" for s in segs])


PLATFORM = {"youtube": "YouTube", "bilibili": "B 站", "douyin": "抖音", "local": "本地视频", "other": "其他"}


def platform_of(info: dict) -> str:
    ex = (info.get("extractor_key") or info.get("extractor") or "").lower()
    return next((k for k in ("youtube", "bilibili", "douyin") if k in ex), "other")


# ── 登录 cookie：从 MediaCrawler 的专用 Chrome（端口 9222，signal-mc/chrome-profile）里读 ──
# 只读 B 站、抖音的 cookie，写到这次的工作目录，用完就删；不碰你日常用的 Chrome。
CDP_PORT = 9222
MC_PROFILE = ROOT / "signal-mc" / "chrome-profile"
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
COOKIE_DOMAINS = ("bilibili.com", "douyin.com", "youtube.com")


def cdp_up() -> bool:
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/version", timeout=2)
        return True
    except Exception:  # noqa: BLE001
        return False


def chrome_cookies(dest: Path) -> Path | None:
    import websocket
    if not cdp_up():
        subprocess.Popen([CHROME, f"--remote-debugging-port={CDP_PORT}", "--remote-debugging-address=127.0.0.1",
                          f"--user-data-dir={MC_PROFILE}", "--no-first-run", "--no-default-browser-check", "about:blank"])
        for _ in range(20):
            time.sleep(1)
            if cdp_up():
                break
        else:
            print("  专用 Chrome 没打开，不带 cookie 继续")
            return None
    ws_url = json.load(urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/version", timeout=5))["webSocketDebuggerUrl"]
    ws = websocket.create_connection(ws_url, timeout=10)
    ws.send(json.dumps({"id": 1, "method": "Storage.getCookies"}))
    cookies = json.loads(ws.recv()).get("result", {}).get("cookies", [])
    ws.close()
    keep = [c for c in cookies if any(c["domain"].lstrip(".").endswith(d) for d in COOKIE_DOMAINS)]
    if not keep:
        print("  专用 Chrome 里没有 B 站 / 抖音的登录 cookie（先在那个 Chrome 里登录）")
        return None
    lines = ["# Netscape HTTP Cookie File"]
    for c in keep:
        lines.append("\t".join([c["domain"], "TRUE" if c["domain"].startswith(".") else "FALSE", c.get("path", "/"),
                                  "TRUE" if c.get("secure") else "FALSE", str(int(c.get("expires", 0)) if c.get("expires", -1) > 0 else 0),
                                  c["name"], c["value"]]))
    dest.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return dest


SHORT_HOSTS = ("b23.tv", "bili2233.cn", "v.douyin.com")


def resolve(src: str) -> str:
    """分享短链（b23.tv、bili2233.cn、v.douyin.com）先换成正式地址，去掉分享参数。"""
    if not any(h in src for h in SHORT_HOSTS):
        return src
    req = urllib.request.Request(src, method="HEAD", headers={"user-agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        url = r.geturl()
    m = re.search(r"bilibili\.com/video/(BV\w+)", url)
    if m:
        return f"https://www.bilibili.com/video/{m.group(1)}"
    m = re.search(r"douyin\.com/(?:video|share/video)/(\d+)", url)
    return f"https://www.douyin.com/video/{m.group(1)}" if m else url


def one(src: str, args) -> dict | None:
    local = Path(src).exists()
    if not local:
        src = resolve(src)
    key = hashlib.sha1(src.encode()).hexdigest()[:10]
    work = RUNS / datetime.now().strftime("%Y%m%d-%H%M%S") / key
    work.mkdir(parents=True, exist_ok=True)
    print(f"→ {src}")
    tmp_cookie = None
    if not local and not args.cookies and args.chrome and any(h in src for h in ("bilibili.com", "douyin.com")):
        tmp_cookie = chrome_cookies(work / "cookies.txt")
        if tmp_cookie:
            args = argparse.Namespace(**{**vars(args), "cookies": str(tmp_cookie)})
    try:
        return _one(src, args, local, work)
    finally:
        if tmp_cookie and tmp_cookie.exists():
            tmp_cookie.unlink()  # cookie 用完就删


BILI_SUB_JS = """(async()=>{const b=%s;const v=(await fetch("https://api.bilibili.com/x/web-interface/view?bvid="+b,{credentials:"include"}).then(r=>r.json())).data;
const p=(await fetch(`https://api.bilibili.com/x/player/wbi/v2?bvid=${b}&cid=${v.cid}`,{credentials:"include"}).then(r=>r.json())).data;
const subs=(p.subtitle||{}).subtitles||[];const s=subs.find(x=>/zh/.test(x.lan))||subs[0];let body=[];
if(s){let u=s.subtitle_url;if(u.startsWith("//"))u="https:"+u;body=(await fetch(u).then(r=>r.json())).body}
return {id:b,title:v.title,uploader:v.owner.name,timestamp:v.pubdate,duration:v.duration,thumbnail:v.pic,desc:v.desc,
view_count:v.stat.view,like_count:v.stat.like,comment_count:v.stat.reply,lan:s&&s.lan,body,audio:await (async()=>{try{
const q=(await fetch(`https://api.bilibili.com/x/player/wbi/playurl?bvid=${b}&cid=${v.cid}&fnval=16`,{credentials:"include"}).then(r=>r.json())).data;
const a=q.dash.audio.sort((x,y)=>x.bandwidth-y.bandwidth)[0];return [a.baseUrl||a.base_url].concat(a.backupUrl||a.backup_url||[])}catch(e){return []}})()}})()"""


def bili_via_chrome(url: str):
    """B 站直接用 yt-dlp 会被风控（567）。改成在已登录的专用 Chrome 里打开视频页，读 B 站自带的（AI）字幕。"""
    import websocket
    m = re.search(r"(BV\w{10})", url)
    if not m or not cdp_up():
        return None
    bv = m.group(1)
    req = urllib.request.Request(f"http://127.0.0.1:{CDP_PORT}/json/new?about:blank", method="PUT")
    tab = json.load(urllib.request.urlopen(req, timeout=10))
    ws = websocket.create_connection(tab["webSocketDebuggerUrl"], timeout=120, suppress_origin=True)
    try:
        def call(i, method, **params):
            ws.send(json.dumps({"id": i, "method": method, "params": params}))
            while True:
                r = json.loads(ws.recv())
                if r.get("id") == i:
                    return r.get("result") or {}
        call(1, "Page.navigate", url=f"https://www.bilibili.com/video/{bv}/")
        time.sleep(8)
        r = call(2, "Runtime.evaluate", expression=BILI_SUB_JS % json.dumps(bv), awaitPromise=True, returnByValue=True)
        d = (r.get("result") or {}).get("value")
    finally:
        ws.close()
        urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/close/{tab['id']}", timeout=10)
    if not d:
        return None
    info = {k: d.get(k) for k in ("id", "title", "uploader", "timestamp", "duration", "thumbnail", "view_count", "like_count", "comment_count")}
    info |= {"webpage_url": f"https://www.bilibili.com/video/{bv}", "extractor_key": "BiliBili", "description": d.get("desc")}
    info["_audio_urls"] = d.get("audio") or []
    if not d.get("body"):
        print("  B 站这条没有平台字幕，改为下载音频自己转写")
        return info, None, None
    segs = [{"start": b["from"], "end": b["to"], "text": b["content"]} for b in d["body"]]
    return info, segs, f"平台字幕（{d.get('lan')}，经专用 Chrome 读取）"


def bili_audio(info: dict, work: Path) -> Path:
    """用专用 Chrome 拿到的音频地址下载（B 站要求带 Referer），只下最低码率的音轨。"""
    last = None
    for u in info.get("_audio_urls") or []:
        try:
            req = urllib.request.Request(u, headers={"Referer": "https://www.bilibili.com/", "Origin": "https://www.bilibili.com",
                                                     "Range": "bytes=0-", "Accept": "*/*", "Accept-Encoding": "identity",
                                                     "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"})
            dest = work / f"{info['id']}.m4a"
            with urllib.request.urlopen(req, timeout=120) as r:
                dest.write_bytes(r.read())
            return dest
        except Exception as e:  # noqa: BLE001
            last = e
            print(f"  音频服务器 {urllib.parse.urlsplit(u).netloc} 失败：{e}")
            time.sleep(3)
    raise RuntimeError(f"B 站音频下载失败：{last}")


def _one(src: str, args, local: bool, work: Path) -> dict | None:
    if local:
        info = {"id": Path(src).stem, "title": Path(src).stem, "webpage_url": Path(src).resolve().as_uri()}
        plat, segs, how = "local", None, None
    elif "bilibili.com" in src and args.chrome and (got := bili_via_chrome(src)):
        info, segs, how = got
        plat = "bilibili"
        if args.whisper:
            segs = None
    else:
        info, segs, how = fetch_info_and_subs(src, work, args.cookies)
        plat = platform_of(info)
        if args.whisper:
            segs = None
    if segs is None:
        audio = Path(src) if local else (bili_audio(info, work) if info.get("_audio_urls") else download_audio(src, work, args.cookies))
        print("  没有可用字幕，开始自己转写…")
        segs, how = whisper(audio)
    if not segs:
        print("  转写结果是空的（可能没有人声）")
        return None
    st = structure(segs, info.get("duration"))
    published = None
    if info.get("timestamp"):
        published = datetime.fromtimestamp(info["timestamp"], timezone.utc).isoformat()
    elif info.get("upload_date"):
        published = datetime.strptime(info["upload_date"], "%Y%m%d").replace(tzinfo=timezone.utc).isoformat()
    meta = {"id": f"{plat}:{info['id']}", "platform": plat, "platformName": PLATFORM[plat],
            "url": info.get("webpage_url") or src, "title": info.get("title") or info["id"],
            "author": info.get("uploader") or info.get("channel"), "publishedAt": published,
            "cover": info.get("thumbnail"),
            "metrics": {"plays": info.get("view_count"), "likes": info.get("like_count"), "comments": info.get("comment_count")}}
    body = body_text(meta, segs, st, how)
    (work / "transcript.txt").write_text(body, encoding="utf-8")
    (work / "meta.json").write_text(json.dumps({**meta, "structure": st, "transcriptSource": how}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"  {how}；{st['lines']} 句 / {st['chars']} 字；存在 {work / 'transcript.txt'}")
    print(f"  开头：{st['hook'][:60]}")
    return {**meta, "transcript": body, "durationSec": st["durationSec"], "transcriptSource": how,
            "structure": {k: st[k] for k in ("hook", "ending", "charsPerMinute", "chars", "lines")}}


def main() -> None:
    ap = argparse.ArgumentParser(description="视频 → 字幕稿 → AIHOT")
    ap.add_argument("sources", nargs="+", help="视频链接或本地视频 / 音频文件")
    ap.add_argument("--no-push", action="store_true", help="只转写，不推到 AIHOT")
    ap.add_argument("--cookies", help="cookies.txt（需要登录的平台用）")
    ap.add_argument("--whisper", action="store_true", help="不用平台字幕，强制自己转写")
    ap.add_argument("--no-chrome", dest="chrome", action="store_false", help="B 站 / 抖音不从专用 Chrome 读登录 cookie")
    args = ap.parse_args()
    items = []
    for i, s in enumerate(args.sources):
        if i:
            time.sleep(GAP_SECONDS)
        try:
            it = one(s, args)
            if it:
                items.append(it)
        except Exception as e:  # noqa: BLE001
            print(f"  失败：{str(e)[:300]}")
    if items and not args.no_push:
        print("入库：", push(items))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
