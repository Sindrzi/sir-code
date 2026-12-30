# Zero-shot object detection for Sir Code's image_bbox tool.
#
# The Node side writes one JSON request to a file and passes its path as the
# only argument; the answer is one JSON object on stdout. Everything else
# (warnings, progress) goes to stderr, so stdout stays machine-readable. Run by
# electron/agent-service.mjs with the workspace as the working directory; the
# model is cached by Hugging Face after the first run.

import json
import os
import sys


def iou(a, b):
    left = max(a["xmin"], b["xmin"])
    top = max(a["ymin"], b["ymin"])
    right = min(a["xmax"], b["xmax"])
    bottom = min(a["ymax"], b["ymax"])
    if right <= left or bottom <= top:
        return 0.0
    overlap = (right - left) * (bottom - top)
    area_a = max(0, a["xmax"] - a["xmin"]) * max(0, a["ymax"] - a["ymin"])
    area_b = max(0, b["xmax"] - b["xmin"]) * max(0, b["ymax"] - b["ymin"])
    union = area_a + area_b - overlap
    return overlap / union if union > 0 else 0.0


def main():
    with open(sys.argv[1], encoding="utf-8") as request:
        payload = json.load(request)
    image_path = payload.get("image")
    labels = [str(label) for label in payload.get("labels") or [] if str(label).strip()]
    threshold = float(payload.get("threshold", 0.05))
    maximum = int(payload.get("max", 30))
    if not image_path or not labels:
        raise SystemExit("An image and at least one label are required.")

    import logging

    logging.getLogger("transformers").setLevel(logging.ERROR)

    from PIL import Image, ImageOps
    from transformers import pipeline

    image = ImageOps.exif_transpose(Image.open(image_path)).convert("RGB")
    # OWL-ViT was trained on caption-like queries; "button" scores lower than
    # "a photo of a button". Keep the person's wording in the answer.
    import re

    prompts = []
    shown = {}
    for label in labels:
        prompt = label if re.match(r"^(a|an|the)\s", label, re.IGNORECASE) else f"a photo of a {label}"
        prompts.append(prompt)
        shown[prompt] = label
    model_name = os.environ.get("SIRCODE_VISION_MODEL", "google/owlvit-base-patch32")
    # Use the cache without asking Hugging Face about it first: offline checks
    # can otherwise hang for minutes before the first box appears. Only a model
    # that is not cached yet goes online, once.
    offline = os.environ.get("HF_HUB_OFFLINE") == "1"
    if not offline:
        os.environ["HF_HUB_OFFLINE"] = "1"
    try:
        detector = pipeline("zero-shot-object-detection", model=model_name, device=-1)
    except Exception:
        if offline:
            raise
        # Nothing cached yet: fetch the model once, with a bounded wait.
        os.environ.pop("HF_HUB_OFFLINE", None)
        os.environ.setdefault("HF_HUB_ETAG_TIMEOUT", "15")
        os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "120")
        detector = pipeline("zero-shot-object-detection", model=model_name, device=-1)
    found = detector(image, candidate_labels=prompts, threshold=threshold)
    for item in found:
        item["label"] = shown.get(item["label"], item["label"])

    # OWL-ViT returns overlapping proposals; keep the best box per object.
    ordered = sorted(found, key=lambda item: float(item["score"]), reverse=True)
    kept = []
    for item in ordered:
        box = {key: int(round(float(item["box"][key]))) for key in ("xmin", "ymin", "xmax", "ymax")}
        if box["xmax"] - box["xmin"] < 2 or box["ymax"] - box["ymin"] < 2:
            continue
        if any(item["label"] == other["label"] and iou(box, other["box"]) > 0.6 for other in kept):
            continue
        kept.append({"label": item["label"], "score": float(item["score"]), "box": box})
        if len(kept) >= maximum:
            break

    print(
        json.dumps(
            {
                "model": model_name,
                "width": image.width,
                "height": image.height,
                "boxes": [
                    {
                        "label": item["label"],
                        "score": item["score"],
                        "x1": item["box"]["xmin"],
                        "y1": item["box"]["ymin"],
                        "x2": item["box"]["xmax"],
                        "y2": item["box"]["ymax"],
                    }
                    for item in kept
                ],
            }
        )
    )


if __name__ == "__main__":
    main()
