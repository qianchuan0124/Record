#!/usr/bin/env python3
"""Build README guide images from the current desktop App screenshots."""
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "prototype" / "images"
OUT = ROOT / "docs" / "images"
BG = (244, 245, 247)
GAP = 14
PAD = 10
SHOT_W, SHOT_H = 860, 520

GUIDES = {
    "guide-overview": ["app-01-dashboard.png", "app-08-filter.png"],
    "guide-ledger": ["app-09-record-edit.png", "app-10-pending.png"],
    "guide-payroll": ["app-02-payroll.png", "app-11-payroll-edit.png"],
    "guide-deposit": ["app-13-deposit.png", "app-14-deposit-add.png"],
    "guide-analysis": ["app-04-analysis-overview.png", "app-05-analysis-year.png"],
    "guide-settings": ["app-07-settings.png", "app-17-sync-records.png"],
}


def fit(name: str) -> Image.Image:
    image = Image.open(SRC / name).convert("RGB")
    return ImageOps.fit(image, (SHOT_W, SHOT_H), method=Image.Resampling.LANCZOS)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, files in GUIDES.items():
        canvas = Image.new("RGB", (SHOT_W + PAD * 2, SHOT_H * len(files) + GAP * (len(files) - 1) + PAD * 2), BG)
        for index, file in enumerate(files):
            canvas.paste(fit(file), (PAD, PAD + index * (SHOT_H + GAP)))
        path = OUT / f"{name}.png"
        canvas.save(path, optimize=True)
        print(path.relative_to(ROOT), path.stat().st_size)


if __name__ == "__main__":
    main()
