#!/usr/bin/env python3
"""
Local OCR engine for Sir Code's computer-use connector.

Runs RapidOCR (PP-OCRv6 ONNX models) on a PNG screenshot and returns text with
positions, markdown (headings / lists / tables), per-item styles and a compact
list of clickable UI items -- so the agent can read the screen WITHOUT sending
an image to the model (token savings) and click things by their text.

Usage:
    python ocr.py --image shot.png [--region x,y,w,h] [--offset x,y]
                  [--fast] [--format markdown|text|json|ui]
                  [--min-conf 0.5] [--max-items 400] [--out result.json]

Output: JSON (UTF-8) on stdout, or to --out. Never prints anything else on stdout.
"""
import argparse
import json
import math
import os
import sys
import time

# ----------------------------------------------------------------------------
# config
# ----------------------------------------------------------------------------
MODELS_DIR = os.environ.get("OCR_MODELS_DIR", r"C:\models\ocr")
DET_SMALL = "PP-OCRv6_det_small.onnx"
REC_SMALL = "PP-OCRv6_rec_small.onnx"
DET_TINY = "PP-OCRv6_det_tiny.onnx"
REC_TINY = "PP-OCRv6_rec_tiny.onnx"

LANG_HINTS = {
    "pl": "ąćęłńóśźżĄĆĘŁŃÓŚŹŻ",
    "de": "äöüßÄÖÜ",
    "fr": "àâçéèêëîïôùûüÿœÀÂÇÉÈÊËÎÏÔÙÛÜŸŒ",
    "es": "áéíñóúü¡¿ÁÉÍÑÓÚÜ",
    "cs": "áčďéěíňóřšťúůýžÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ",
    "ru": "абвгдеёжзийклмнопрстуфхцчшщъыьэюяАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ",
}


def add_torch_cuda_path():
    """onnxruntime-gpu needs CUDA 12 runtime DLLs; torch cu128 ships them."""
    try:
        import torch
        lib = os.path.join(os.path.dirname(torch.__file__), "lib")
        if os.path.isdir(lib):
            os.environ["PATH"] = lib + os.pathsep + os.environ.get("PATH", "")
    except Exception:
        pass


def build_engine(fast=False, cuda=False, text_score=0.35, box_thresh=0.4):
    from rapidocr_onnxruntime import RapidOCR
    det = os.path.join(MODELS_DIR, DET_TINY if fast else DET_SMALL)
    rec = os.path.join(MODELS_DIR, REC_TINY if fast else REC_SMALL)
    if not os.path.exists(det):
        det = os.path.join(MODELS_DIR, DET_SMALL)
    if not os.path.exists(rec):
        rec = os.path.join(MODELS_DIR, REC_SMALL)
    return RapidOCR(
        det_model_path=det,
        rec_model_path=rec,
        det_use_cuda=cuda,
        rec_use_cuda=cuda,
        use_angle_cls=False,    # screenshots are upright; the angle pass is pure cost
        det_limit_side_len=4000,  # keep full 2560x1440 screenshots sharp
        det_limit_type="max",
        text_score=text_score,
        det_box_thresh=box_thresh,
        det_thresh=max(0.2, box_thresh - 0.15),
        print_verbose=False,
    )


# ----------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------
def median(xs):
    xs = sorted(xs)
    if not xs:
        return 0.0
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2.0


def box_rect(box):
    xs = [p[0] for p in box]
    ys = [p[1] for p in box]
    return min(xs), min(ys), max(xs), max(ys)


def detect_lang(text):
    for lang, chars in LANG_HINTS.items():
        if any(c in chars for c in text):
            return lang
    if any("\u4e00" <= c <= "\u9fff" for c in text):
        return "zh"
    return "latin"


def style_of(img_gray, rect, ink_med, h_med):
    """Rough bold/italic estimate from the pixels of one text box (heuristic)."""
    try:
        import numpy as np
        x0, y0, x1, y1 = [int(v) for v in rect]
        x0 = max(0, x0); y0 = max(0, y0)
        crop = img_gray[y0:y1, x0:x1]
        if crop.size < 60:
            return {}
        h, w = crop.shape
        dark = crop < 140
        ink = float(dark.mean())
        # bold: noticeably heavier ink than typical text of a similar height
        bold = ink > max(ink_med * 1.35, 0.22) and h <= h_med * 1.35
        # italic: ink centroid shears to the right towards the bottom
        italic = False
        if w > 16 and h > 12:
            top = dark[: max(1, h // 4), :]
            bot = dark[max(1, h - h // 4):, :]
            def cx(mask):
                idx = np.argwhere(mask)
                return float(idx[:, 1].mean()) if len(idx) else None
            cxt, cxb = cx(top), cx(bot)
            if cxt is not None and cxb is not None:
                slant = (cxb - cxt) / max(1.0, float(h))
                italic = slant > 0.22
        out = {}
        if bold:
            out["bold"] = True
        if italic:
            out["italic"] = True
        return out
    except Exception:
        return {}


def cluster_columns(items, tol):
    """Cluster item x-centres into columns (returns sorted column centres)."""
    centres = [(it["cx"], it) for it in sorted(items, key=lambda i: i["cx"])]
    cols = []
    for cx, it in centres:
        for c in cols:
            if abs(c["x"] - cx) <= tol:
                c["xs"].append(cx)
                c["x"] = sum(c["xs"]) / len(c["xs"])
                c["items"].append(it)
                break
        else:
            cols.append({"x": cx, "xs": [cx], "items": [it]})
    return sorted(cols, key=lambda c: c["x"])


def detect_tables(rows, med_h):
    """Find runs of consecutive rows that share >=2 aligned columns -> markdown."""
    tables = []
    i = 0
    while i < len(rows):
        run = []
        j = i
        while j < len(rows):
            row = rows[j]
            if len(row["items"]) < 2:
                break
            tol = max(18.0, med_h * 1.4)
            cols = cluster_columns(row["items"], tol)
            if len(cols) < 2:
                break
            if run:
                prev = cluster_columns(run[-1]["items"], tol)
                shared = sum(1 for c in cols if any(abs(c["x"] - p["x"]) <= tol for p in prev))
                if shared < 2:
                    break
            run.append(row)
            j += 1
        if len(run) >= 2:
            tables.append(run)
            i = j
        else:
            i += 1

    out = []
    for run in tables:
        tol = max(18.0, med_h * 1.4)
        all_items = [it for row in run for it in row["items"]]
        cols = cluster_columns(all_items, tol)
        if len(cols) < 2:
            continue
        lines_md = []
        for r_i, row in enumerate(run):
            cells = [""] * len(cols)
            for it in row["items"]:
                best = min(range(len(cols)), key=lambda k: abs(cols[k]["x"] - it["cx"]))
                cells[best] = (cells[best] + " " + it["text"]).strip()
            lines_md.append("| " + " | ".join(c.replace("|", "\\|") for c in cells) + " |")
            if r_i == 0:
                lines_md.append("|" + "|".join([" --- "] * len(cols)) + "|")
        out.append({"markdown": "\n".join(lines_md), "rows": len(run), "cols": len(cols)})
    return out


# ----------------------------------------------------------------------------
# main
# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--region", default="")          # x,y,w,h in image pixels
    ap.add_argument("--offset", default="0,0")       # screen offset of image origin
    ap.add_argument("--fast", action="store_true")
    ap.add_argument("--cuda", action="store_true")
    ap.add_argument("--format", default="json", choices=["json", "text", "markdown", "ui"])
    ap.add_argument("--min-conf", type=float, default=0.45)
    ap.add_argument("--text-score", type=float, default=0.35)
    ap.add_argument("--box-thresh", type=float, default=0.4)
    ap.add_argument("--diff-against", default="", help="Path to a previous capture: report what changed (no OCR).")
    ap.add_argument("--diff-region", default="", help="Region x,y,w,h of the previous capture (screen coords).")
    ap.add_argument("--pixel", default="", help="x,y - read one pixel's colour instead of OCR.")
    ap.add_argument("--diff-threshold", type=int, default=24, help="Per-channel difference that counts as a change.")
    ap.add_argument("--max-items", type=int, default=600)
    ap.add_argument("--out", default="")
    # values like "-9,-9" (negative screen coords) would be taken for options by argparse
    raw = sys.argv[1:]
    fixed = []
    i = 0
    while i < len(raw):
        a = raw[i]
        if a in ("--image", "--region", "--offset", "--format", "--min-conf", "--max-items", "--out") and i + 1 < len(raw):
            fixed.append(a + "=" + raw[i + 1])
            i += 2
            continue
        fixed.append(a)
        i += 1
    args = ap.parse_args(fixed)

    result = {"ok": False, "error": None}
    t_start = time.time()
    try:
        import numpy as np
        from PIL import Image

        if args.cuda:
            add_torch_cuda_path()

        img = Image.open(args.image).convert("RGB")
        ox, oy = 0, 0
        if args.region:
            x, y, w, h = [int(v) for v in args.region.split(",")]
            img = img.crop((x, y, x + w, y + h))
            ox, oy = x, y
        if args.offset and args.offset != "0,0":
            sx, sy = [int(v) for v in args.offset.split(",")]
            ox += sx
            oy += sy
        W, H = img.size

        # --- pixel probe (no OCR) ------------------------------------------
        if args.pixel:
            px, py = [int(v) for v in args.pixel.split(",")]
            rgb = img.getpixel((px - ox, py - oy))
            result = {
                "ok": True, "mode": "pixel",
                "pixel": {"at": [px, py], "rgb": [int(rgb[0]), int(rgb[1]), int(rgb[2])],
                          "hex": "#%02X%02X%02X" % (rgb[0], rgb[1], rgb[2])},
            }
            payload = json.dumps(result, ensure_ascii=False)
            if args.out:
                with open(args.out, "w", encoding="utf-8") as f:
                    f.write(payload)
            else:
                sys.stdout.buffer.write(payload.encode("utf-8"))
                sys.stdout.buffer.write(b"\n")
            return

        # --- change detection (no OCR) -------------------------------------
        if args.diff_against:
            prev = Image.open(args.diff_against).convert("RGB")
            if args.diff_region:
                x, y, w, h = [int(v) for v in args.diff_region.split(",")]
                prev = prev.crop((x, y, x + w, y + h))
            prev = prev.resize((W, H)) if prev.size != (W, H) else prev
            a = np.asarray(img, dtype=np.int16)
            b = np.asarray(prev, dtype=np.int16)
            diff = np.abs(a - b).max(axis=2)
            mask = diff > args.diff_threshold
            changed_px = int(mask.sum())
            total = int(mask.size) or 1
            bbox = None
            if changed_px > 0:
                ys, xs = np.where(mask)
                bbox = [int(xs.min()) + ox, int(ys.min()) + oy, int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)]
            result = {
                "ok": True, "mode": "diff",
                "changed_pct": round(100.0 * changed_px / total, 2),
                "changed_px": changed_px,
                "bbox": bbox,
                "size": [W, H],
            }
            payload = json.dumps(result, ensure_ascii=False)
            if args.out:
                with open(args.out, "w", encoding="utf-8") as f:
                    f.write(payload)
            else:
                sys.stdout.buffer.write(payload.encode("utf-8"))
                sys.stdout.buffer.write(b"\n")
            return

        t_load0 = time.time()
        engine = build_engine(fast=args.fast, cuda=args.cuda, text_score=args.text_score, box_thresh=args.box_thresh)
        t_load1 = time.time()

        arr = np.array(img)
        t_ocr0 = time.time()
        res, _elapse = engine(arr)
        t_ocr1 = time.time()

        gray = np.array(img.convert("L"))

        items = []
        for box, text, score in (res or []):
            if float(score) < args.min_conf or not text.strip():
                continue
            x0, y0, x1, y1 = box_rect(box)
            items.append({
                "text": text.strip(),
                "conf": round(float(score), 3),
                "rect": [int(x0), int(y0), int(x1), int(y1)],
                "cx": (x0 + x1) / 2.0,
                "cy": (y0 + y1) / 2.0,
                "h": y1 - y0,
                "lang": detect_lang(text),
            })
        items.sort(key=lambda it: (round(it["cy"] / 8.0), it["cx"]))
        items = items[: args.max_items]

        med_h = median([it["h"] for it in items]) or 14.0
        ink_med = 0.0
        if items:
            try:
                inks = []
                for it in items:
                    x0, y0, x1, y1 = it["rect"]
                    crop = gray[max(0, y0):y1, max(0, x0):x1]
                    if crop.size > 40:
                        inks.append(float((crop < 140).mean()))
                ink_med = median(inks) or 0.1
            except Exception:
                ink_med = 0.1
        for it in items:
            st = style_of(gray, it["rect"], ink_med, med_h)
            if st:
                it["style"] = st

        # group into lines
        lines = []
        for it in sorted(items, key=lambda i: i["cy"]):
            for ln in lines:
                if abs(ln["cy"] - it["cy"]) <= med_h * 0.6:
                    ln["items"].append(it)
                    ln["cy"] = sum(i["cy"] for i in ln["items"]) / len(ln["items"])
                    break
            else:
                lines.append({"cy": it["cy"], "items": [it]})
        for ln in lines:
            ln["items"].sort(key=lambda i: i["cx"])
            ln["text"] = " ".join(i["text"] for i in ln["items"])
            ln["h"] = median([i["h"] for i in ln["items"]])
        lines.sort(key=lambda l: l["cy"])

        # paragraphs / blocks
        blocks = []
        for ln in lines:
            if blocks and (ln["cy"] - blocks[-1]["cy1"]) <= med_h * 1.5:
                blocks[-1]["lines"].append(ln)
                blocks[-1]["cy1"] = ln["cy"]
            else:
                blocks.append({"lines": [ln], "cy0": ln["cy"], "cy1": ln["cy"]})

        tables = detect_tables(lines, med_h)

        md_parts = []
        for b in blocks:
            txt = "\n".join(l["text"] for l in b["lines"])
            h = median([l["h"] for l in b["lines"]])
            first = b["lines"][0]["text"].strip()
            if h >= med_h * 1.45 and len(first) < 90:
                md_parts.append("# " + txt)
            elif h >= med_h * 1.18 and len(first) < 90:
                md_parts.append("## " + txt)
            elif all(l["text"].lstrip().startswith(("-", "•", "*", "·")) for l in b["lines"]):
                md_parts.append("\n".join("- " + l["text"].lstrip("-•*· ").strip() for l in b["lines"]))
            elif all(l["text"].lstrip()[:2].rstrip(".").isdigit() or l["text"].lstrip()[:1].isalpha() and l["text"].lstrip()[1:3] in (") ", ". ") for l in b["lines"]):
                md_parts.append("\n".join(l["text"].strip() for l in b["lines"]))
            else:
                md_parts.append(txt)
        markdown = "\n\n".join(md_parts)
        if tables:
            markdown += "\n\n" + "\n\n".join(t["markdown"] for t in tables)

        plain = "\n".join(l["text"] for l in lines)

        ui = []
        for it in items:
            t = it["text"].strip()
            if len(t) <= 32 and len(t.split()) <= 4 and not t.endswith((".", ",", ":")):
                ui.append({
                    "id": len(ui) + 1,
                    "text": t,
                    "screen": [int(it["cx"] + ox), int(it["cy"] + oy)],
                    "conf": it["conf"],
                })

        for it in items:
            it["screen_center"] = [int(it["cx"] + ox), int(it["cy"] + oy)]
            it["screen_rect"] = [it["rect"][0] + ox, it["rect"][1] + oy, it["rect"][2] + ox, it["rect"][3] + oy]
            it.pop("cx", None); it.pop("cy", None)

        langs = {}
        for it in items:
            langs[it["lang"]] = langs.get(it["lang"], 0) + len(it["text"])
        total_chars = sum(langs.values()) or 1
        langs = {k: round(v / total_chars, 2) for k, v in sorted(langs.items(), key=lambda kv: -kv[1])}

        result = {
            "ok": True,
            "image": {"w": W, "h": H, "offset": [ox, oy]},
            "model": "tiny" if args.fast else "small",
            "device": "cuda" if args.cuda else "cpu",
            "ms": {"load": int((t_load1 - t_load0) * 1000), "ocr": int((t_ocr1 - t_ocr0) * 1000),
                   "total": int((time.time() - t_start) * 1000)},
            "languages": langs,
            "count": len(items),
            "items": items,
            "lines": [{"text": l["text"], "y": int(l["cy"] + oy)} for l in lines],
            "tables": [{"markdown": t["markdown"], "rows": t["rows"], "cols": t["cols"]} for t in tables],
            "markdown": markdown,
            "text": plain,
            "ui": ui,
        }
    except Exception as exc:  # noqa: BLE001
        result["error"] = "%s: %s" % (type(exc).__name__, exc)

    payload = json.dumps(result, ensure_ascii=False)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(payload)
    else:
        sys.stdout.buffer.write(payload.encode("utf-8"))
        sys.stdout.buffer.write(b"\n")


if __name__ == "__main__":
    main()
