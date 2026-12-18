#!/usr/bin/env python3
"""工作人員本機執行：下載 59 張待遷移新聞圖、壓縮、放到 repo 路徑。

用法（在 Gisneyland.github.io repo 根目錄或任意目錄）：
  pip install pillow requests
  python3 download_news_images.py <image-migration-inventory.csv> <repo根目錄>
產出：<repo>/assets/images/news/<年份>/<檔名>，並印成功/失敗清單。
之後以一般 git add/commit/push 開 PR（不要直接推 main）。
"""
import csv
import io
import sys
from pathlib import Path

import requests
from PIL import Image

MAX_W = 1200
JPEG_Q = 82


def process(data: bytes, dest: Path) -> tuple[int, int]:
    before = len(data)
    img = Image.open(io.BytesIO(data))
    img.load()
    fmt = (img.format or "").upper()
    if img.width > MAX_W:
        img = img.resize((MAX_W, round(img.height * MAX_W / img.width)), Image.LANCZOS)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "PNG" and before <= 400_000:
        img.save(dest, "PNG", optimize=True)  # 地圖/文字圖小檔保 PNG 可讀性
    elif dest.suffix.lower() == ".png":
        img.convert("RGBA").save(dest, "PNG", optimize=True)
    else:
        img.convert("RGB").save(dest, "JPEG", quality=JPEG_Q, optimize=True, progressive=True)
    return before, dest.stat().st_size


def main() -> int:
    csv_path, repo = Path(sys.argv[1]), Path(sys.argv[2])
    rows = [r for r in csv.DictReader(open(csv_path, encoding="utf-8-sig"))
            if r["status"] == "待遷移"]
    ok, fail, tb, ta = 0, [], 0, 0
    for r in rows:
        dest = repo / "assets/images" / r["suggested_new_path"]
        try:
            resp = requests.get(r["old_url"], timeout=30)
            resp.raise_for_status()
            b, a = process(resp.content, dest)
            tb += b; ta += a; ok += 1
            print(f"OK {dest.relative_to(repo)} {b}->{a}")
        except Exception as e:  # 破圖/逾時記錄後人工處理
            fail.append((r["old_url"], r["suggested_new_path"], str(e)))
            print(f"FAIL {r['suggested_new_path']}: {e}")
    print(f"\n成功 {ok}/{len(rows)}，總大小 {tb} -> {ta} bytes")
    for f in fail:
        print("失敗:", f)
    return 0 if not fail else 1


if __name__ == "__main__":
    raise SystemExit(main())
