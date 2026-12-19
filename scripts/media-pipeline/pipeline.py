#!/usr/bin/env python3
"""Gisneyland 媒體管線：Supabase bucket 公開媒體 → 圖檔/文檔 repo（世代制）。

設計：media-pipeline-design.md §13/§14、issue #94。設定步驟見 docs/media-pipeline-setup.md。

流程（冪等，任一步失敗下一輪續跑）：
  1. 向 Edge Function media-pipeline 要待轉清單（只含被 DB 引用的公開媒體；
     無 MEDIA_PIPELINE_SECRET / 函式 URL 時自動 dry-run，只輸出容量，不動任何東西）。
  2. 下載原檔（public URL）→ 去 EXIF、縮寬 ≤1600、必要時轉 WebP q80（圖）；
     影片永遠不進 repo（只報告，提醒走 YouTube/Odysee 嵌入流程）。
  3. 內容定址寫入 active 世代 repo：images|audio/YYYY/MM/<sha256 前 16 碼>.<ext>
     （文檔：downloads/YYYY/MM/<hash>.pdf）。同內容同路徑，重跑不重複。
  4. commit + push（--push，跨 repo token 由 workflow 的 checkout 憑證提供），
     輪詢 Pages 新 URL 回 200 且大小相符後，才請 Edge Function 把 DB 內
     bucket URL 改寫成邏輯路徑 media://<kind>/<generation>/<path>。
  5. 改寫滿寬限期（預設 7 天）且 DB 已無引用者，請 Edge Function 刪 bucket 原檔。

容量：每輪輸出各 active 世代工作樹總量；≥warn_mb 警告、≥rollover_mb 停止寫入該世代。
個資紅線：只處理 Edge Function 回傳的 site-editor-media 被引用檔；其他 bucket 永遠不碰。
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
AUDIO_EXTS = {".mp3", ".ogg", ".wav"}
VIDEO_EXTS = {".mp4", ".webm", ".mov"}
DOC_EXTS = {".pdf"}
MAX_WIDTH = 1600
WEBP_THRESHOLD_BYTES = 400 * 1024
GIF_KEEP_MAX_BYTES = 2 * 1024 * 1024
MAX_ATTEMPTS = 5


# ---------- registry（_data/media_repos.yml，結構固定，stdlib 解析） ----------

def _coerce(value: str):
    value = value.strip().strip("'\"")
    return int(value) if value.isdigit() else value


def parse_registry(text: str) -> dict:
    registry: dict[str, list[dict]] = {}
    section = None
    entry = None
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if not line.startswith((" ", "\t", "-")) and stripped.endswith(":"):
            section = stripped[:-1]
            registry[section] = []
            entry = None
            continue
        if section is None:
            continue
        if stripped.startswith("- "):
            entry = {}
            registry[section].append(entry)
            stripped = stripped[2:].strip()
            if not stripped:
                continue
        if entry is not None and ":" in stripped:
            key, _, value = stripped.partition(":")
            entry[key.strip()] = _coerce(value)
    return registry


def all_entries(registry: dict) -> list[dict]:
    return [e for entries in registry.values() for e in entries]


def active_entry(registry: dict, kind: str) -> dict | None:
    for entry in all_entries(registry):
        if entry.get("kind") == kind and entry.get("status") == "active":
            return entry
    return None


def logical_path(kind: str, generation: int, repo_path: str) -> str:
    return f"media://{kind}/{generation}/{repo_path}"


def classify(bucket_path: str, mime: str = "") -> str | None:
    """回傳 image/document/skip-video/None(不支援)。音訊歸 image 世代 repo 的 audio/。"""
    ext = Path(bucket_path).suffix.lower()
    if ext in VIDEO_EXTS or mime.startswith("video/"):
        return "skip-video"
    if ext in DOC_EXTS or mime == "application/pdf":
        return "document"
    if ext in IMAGE_EXTS or ext in AUDIO_EXTS or mime.startswith(("image/", "audio/")):
        return "image"
    return None


def target_dir(bucket_path: str, mime: str, created_at: str = "") -> str:
    ext = Path(bucket_path).suffix.lower()
    kind = classify(bucket_path, mime)
    if kind == "document":
        folder = "downloads"
    elif ext in AUDIO_EXTS or mime.startswith("audio/"):
        folder = "audio"
    else:
        folder = "images"
    when = _parse_time(created_at) or datetime.now(timezone.utc)
    return f"{folder}/{when:%Y}/{when:%m}"


def _parse_time(value: str) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


# ---------- 檔案處理 ----------

def process_image(data: bytes, ext: str) -> tuple[bytes, str]:
    """去 EXIF、縮寬、必要時轉 WebP；回傳 (bytes, ext)。取處理後與原檔較小者
    （但原檔含 EXIF 時不回退原檔：隱私優先，寧可稍大）。"""
    if ext == ".gif":
        if len(data) > GIF_KEEP_MAX_BYTES:
            raise ValueError("GIF 超過 2MB，不自動轉檔，留 bucket 人工決定")
        return data, ext
    try:
        from PIL import Image, ImageOps
    except ImportError as exc:
        raise RuntimeError("缺少 Pillow（pip install Pillow），無法處理圖片") from exc
    with Image.open(io.BytesIO(data)) as image:
        image = ImageOps.exif_transpose(image)
        has_exif = bool(image.getexif())
        if image.width > MAX_WIDTH:
            height = round(image.height * MAX_WIDTH / image.width)
            image = image.resize((MAX_WIDTH, height), Image.LANCZOS)
        resized = image.width != Image.open(io.BytesIO(data)).width
        to_webp = ext in {".png", ".jpg", ".jpeg"} and (len(data) > WEBP_THRESHOLD_BYTES or resized)
        out = io.BytesIO()
        if to_webp:
            if image.mode not in ("RGB", "RGBA"):
                image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
            image.save(out, "WEBP", quality=80)  # 不傳 exif → metadata 全剝除
            processed, out_ext = out.getvalue(), ".webp"
        elif ext in {".jpg", ".jpeg"}:
            image.convert("RGB").save(out, "JPEG", quality=85)
            processed, out_ext = out.getvalue(), ".jpg"
        elif ext == ".png":
            image.save(out, "PNG", optimize=True)
            processed, out_ext = out.getvalue(), ".png"
        elif ext == ".webp":
            image.save(out, "WEBP", quality=80)
            processed, out_ext = out.getvalue(), ".webp"
        else:
            return data, ext
    if not has_exif and not resized and len(data) <= len(processed) and out_ext == ext:
        return data, ext
    return processed, out_ext


def process_asset(data: bytes, bucket_path: str, mime: str = "") -> tuple[bytes, str]:
    ext = Path(bucket_path).suffix.lower()
    if ext in IMAGE_EXTS or mime.startswith("image/"):
        return process_image(data, ext or ".jpg")
    # 音訊/文檔原樣（WAV 轉碼需 ffmpeg，第一期不自動轉，報告提醒）。
    return data, ext


def content_path(data: bytes, folder: str, ext: str) -> tuple[str, str]:
    digest = hashlib.sha256(data).hexdigest()
    return f"{folder}/{digest[:16]}{ext}", digest


def dir_size_mb(path: Path) -> float:
    if not path.exists():
        return 0.0
    total = 0
    for file in path.rglob("*"):
        if file.is_file() and ".git" not in file.parts:
            total += file.stat().st_size
    return total / (1024 * 1024)


# ---------- Edge Function / HTTP ----------

class EdgeClient:
    def __init__(self, url: str, secret: str):
        self.url = url
        self.secret = secret

    def call(self, action: str, payload: dict | None = None) -> dict:
        body = json.dumps({"action": action, **(payload or {})}).encode()
        request = urllib.request.Request(
            self.url, data=body, method="POST",
            headers={"Content-Type": "application/json",
                     "x-media-pipeline-secret": self.secret})
        with urllib.request.urlopen(request, timeout=120) as response:
            return json.loads(response.read().decode())


def download(url: str, retries: int = 3) -> bytes:
    last_error = None
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError) as exc:
            last_error = exc
            if attempt + 1 < retries:
                time.sleep(2 ** attempt)
    raise RuntimeError(f"下載失敗 {url}: {last_error}")


def wait_deployed(url: str, expected_size: int, timeout: int, interval: int = 20) -> bool:
    deadline = time.monotonic() + timeout
    while True:
        try:
            request = urllib.request.Request(url, method="GET")
            with urllib.request.urlopen(request, timeout=30) as response:
                body = response.read()
                if response.status == 200 and len(body) == expected_size:
                    return True
        except (urllib.error.URLError, TimeoutError):
            pass
        if time.monotonic() >= deadline:
            return False
        time.sleep(interval)


# ---------- git（active 世代 repo 工作樹） ----------

def git(repo_dir: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(repo_dir), *args],
                          capture_output=True, text=True, check=check)


def commit_and_push(repo_dir: Path, message: str) -> bool:
    """有變更才 commit；push 遇 race 以 pull --rebase 重試 3 次。回傳是否有新 commit。"""
    git(repo_dir, "add", "-A")
    if git(repo_dir, "diff", "--cached", "--quiet", check=False).returncode == 0:
        return False
    git(repo_dir, "-c", "user.name=media-pipeline[bot]",
        "-c", "user.email=media-pipeline@users.noreply.github.com",
        "commit", "-m", message)
    for attempt in range(3):
        if git(repo_dir, "push", check=False).returncode == 0:
            return True
        git(repo_dir, "pull", "--rebase", check=False)
    raise RuntimeError(f"push {repo_dir} 失敗（重試 3 次）")


# ---------- 主流程 ----------

def run(args: argparse.Namespace) -> int:
    registry = parse_registry(Path(args.registry).read_text(encoding="utf-8"))
    report: dict = {"dry_run": args.dry_run, "pending": 0, "transferred": [],
                    "skipped": [], "failed": [], "deleted": [], "capacity": []}
    repo_dirs = {"image": Path(args.media_repo_dir) if args.media_repo_dir else None,
                 "document": Path(args.documents_repo_dir) if args.documents_repo_dir else None}
    frozen: set[str] = set()
    for kind, repo_dir in repo_dirs.items():
        entry = active_entry(registry, kind)
        if not entry:
            report["failed"].append(f"registry 無 {kind} active 世代")
            continue
        size_mb = dir_size_mb(repo_dir) if repo_dir else 0.0
        report["capacity"].append({
            "kind": kind, "generation": entry["generation"], "repo": entry["repo"],
            "size_mb": round(size_mb, 1), "warn_mb": entry["warn_mb"],
            "rollover_mb": entry["rollover_mb"]})
        if size_mb >= float(entry["rollover_mb"]):
            frozen.add(kind)
            report["failed"].append(
                f"{entry['repo']} 已達 {size_mb:.0f}MB ≥ rollover {entry['rollover_mb']}MB，"
                "停止寫入，請依 §14.5 啟動新世代")
        elif size_mb >= float(entry["warn_mb"]):
            report["skipped"].append(
                f"警告：{entry['repo']} {size_mb:.0f}MB ≥ warn {entry['warn_mb']}MB，啟動新世代流程")

    function_url = args.function_url or os.environ.get("MEDIA_PIPELINE_FUNCTION_URL", "")
    if not function_url and os.environ.get("SUPABASE_URL"):
        function_url = os.environ["SUPABASE_URL"].rstrip("/") + "/functions/v1/media-pipeline"
    secret = os.environ.get("MEDIA_PIPELINE_SECRET", "")
    if not function_url or not secret:
        # 無 secrets：dry-run（明確輸出原因，不假裝成功轉移）。
        report["dry_run"] = True
        report["skipped"].append(
            "未設定 MEDIA_PIPELINE_SECRET / 函式 URL，僅 dry-run 輸出容量；"
            "設定方式見 docs/media-pipeline-setup.md")
        emit(report, args)
        return 0

    edge = EdgeClient(function_url, secret)
    listing = edge.call("list-pending", {"limit": args.limit, "claim": not args.dry_run})
    assets = listing.get("assets", [])
    report["pending"] = len(assets)
    report["orphans_over_90d"] = listing.get("orphans_over_90d", [])
    if args.dry_run:
        report["skipped"].extend(
            f"dry-run 待轉：{a['bucket_path']}（{a.get('size', '?')} bytes）" for a in assets)
        emit(report, args)
        return 0

    rewrites: list[dict] = []
    touched: set[str] = set()
    for asset in assets[: args.limit]:
        bucket_path = asset["bucket_path"]
        try:
            if int(asset.get("attempts") or 0) >= MAX_ATTEMPTS:
                report["failed"].append(f"{bucket_path} attempts 已達 {MAX_ATTEMPTS}，人工處理")
                continue
            kind = classify(bucket_path, asset.get("mime", ""))
            if kind == "skip-video":
                report["skipped"].append(f"{bucket_path} 為影片，不進 repo，請走 YouTube/Odysee 嵌入")
                continue
            if kind is None:
                report["skipped"].append(f"{bucket_path} 類型不支援，留 bucket")
                continue
            if kind in frozen:
                report["skipped"].append(f"{bucket_path} 所屬世代已凍結（容量上限）")
                continue
            entry = active_entry(registry, kind)
            repo_dir = repo_dirs[kind]
            if entry is None or repo_dir is None or not repo_dir.exists():
                raise RuntimeError(f"{kind} active 世代 repo 工作樹未提供（--{kind}-repo-dir）")
            # 去重靠內容定址：同內容同路徑，檔案已存在且 hash 相符即跳過寫入（見下）。
            data = download(asset["public_url"])
            processed, ext = process_asset(data, bucket_path, asset.get("mime", ""))
            folder = target_dir(bucket_path, asset.get("mime", ""), asset.get("created_at", ""))
            repo_path, digest = content_path(processed, folder, ext)
            destination = repo_dir / repo_path
            if destination.exists() and hashlib.sha256(destination.read_bytes()).hexdigest() == digest:
                pass  # 冪等：已存在且內容相符
            else:
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(processed)
                touched.add(kind)
            rewrites.append({
                **rewrite_payload(asset, logical_path(kind, entry["generation"], repo_path),
                                  digest, entry, repo_path, len(processed)),
                "_verify_url": f"{entry['base_url'].rstrip('/')}/{repo_path}",
                "_verify_size": len(processed), "_kind": kind})
        except Exception as exc:  # 單檔隔離，不擋其他檔
            report["failed"].append(f"{bucket_path}: {exc}")

    if args.push:
        for kind in sorted(touched):
            commit_and_push(repo_dirs[kind],
                            f"media-pipeline: 新增 {kind} 媒體（內容定址，issue #94）")
    verified: list[dict] = []
    for rewrite in rewrites:
        verify_url = rewrite.pop("_verify_url", None)
        verify_size = rewrite.pop("_verify_size", 0)
        rewrite.pop("_kind", None)
        if verify_url and args.push and not args.skip_verify:
            if not wait_deployed(verify_url, verify_size, args.verify_timeout):
                report["failed"].append(
                    f"{rewrite['bucket_path']} Pages 部署驗證逾時，本輪不改 DB，下一輪續跑")
                continue
        verified.append(rewrite)
    if verified:
        result = edge.call("rewrite-urls", {"rewrites": verified})
        report["transferred"] = result.get("rewritten", [])
        report["failed"].extend(result.get("warnings", []))

    deletable = listing.get("deletable", [])
    if deletable:
        result = edge.call("delete-objects",
                           {"bucket_paths": [d["bucket_path"] for d in deletable],
                            "grace_days": args.grace_days})
        report["deleted"] = result.get("deleted", [])
        report["failed"].extend(result.get("refused", []))

    emit(report, args)
    return 1 if report["failed"] else 0


def rewrite_payload(asset: dict, logical: str, digest: str, entry: dict,
                    repo_path: str, size_after: int) -> dict:
    return {"bucket_path": asset["bucket_path"], "old_url": asset["public_url"],
            "logical_path": logical, "sha256": digest, "repo": entry["repo"],
            "generation": entry["generation"], "repo_path": repo_path,
            "size_before": asset.get("size"), "size_after": size_after or None,
            "mime": asset.get("mime", "")}


def emit(report: dict, args: argparse.Namespace) -> None:
    lines = ["## 媒體管線報告", "",
             f"- dry_run：{report['dry_run']}　待轉：{report['pending']}　"
             f"已轉：{len(report['transferred'])}　刪 bucket：{len(report['deleted'])}　"
             f"失敗：{len(report['failed'])}"]
    for cap in report["capacity"]:
        pct = cap["size_mb"] / 1024 * 100
        lines.append(f"- 容量 {cap['repo']}（第 {cap['generation']} 代）："
                     f"{cap['size_mb']}MB（{pct:.1f}% / 1GB，warn {cap['warn_mb']}、"
                     f"rollover {cap['rollover_mb']}）")
    for title, key in [("已轉移", "transferred"), ("已刪 bucket 原檔", "deleted"),
                       ("略過/警告", "skipped"), ("失敗", "failed")]:
        if report[key]:
            lines += ["", f"### {title}"] + [f"- {item}" for item in report[key]]
    if report.get("orphans_over_90d"):
        lines += ["", "### 孤兒檔（未引用 >90 天，只報告不自動刪）"] + \
                 [f"- {item}" for item in report["orphans_over_90d"]]
    text = "\n".join(lines) + "\n"
    print(text)
    summary = args.summary or os.environ.get("GITHUB_STEP_SUMMARY", "")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(text)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--registry", default="_data/media_repos.yml")
    parser.add_argument("--media-repo-dir", default=os.environ.get("MEDIA_REPO_DIR", ""))
    parser.add_argument("--documents-repo-dir", default=os.environ.get("DOCUMENTS_REPO_DIR", ""))
    parser.add_argument("--function-url", default="")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--limit", type=int, default=50)
    parser.add_argument("--grace-days", type=int, default=7)
    parser.add_argument("--push", action="store_true", help="commit+push 到世代 repo（workflow 用）")
    parser.add_argument("--skip-verify", action="store_true", help="略過 Pages 部署驗證（僅測試）")
    parser.add_argument("--verify-timeout", type=int, default=900)
    parser.add_argument("--summary", default="")
    return run(parser.parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
