"""
从 build/icon-source.png 生成应用图标资源。

产物：
  build/icon.png  1024x1024  — macOS 图标源（electron-builder mac.icon）
  build/icon.ico  多尺寸     — Windows exe / 任务栏 / 快捷方式图标

处理规则：源图是透明背景的 1536px 大图，内容四周留白宽窄不一。
这里把内容裁出来重新居中，最长边占画布 90%（Windows 图标满铺会显大，
90% 留一点呼吸感，同时保证 16px 下仍能辨认），每个尺寸都从原图独立
缩放，避免"先缩到 256 再缩到 16"的二次损失。
"""
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "build" / "icon-source.png"
OUT_PNG = ROOT / "build" / "icon.png"
OUT_ICO = ROOT / "build" / "icon.ico"

CONTENT_RATIO = 0.90
ICO_SIZES = [256, 128, 96, 64, 48, 40, 32, 24, 20, 16]


def load_square(size: int) -> Image.Image:
    """把源图内容裁出、等比缩放、居中贴到 size×size 的透明画布上。"""
    src = Image.open(SRC).convert("RGBA")
    bbox = src.getbbox()
    if bbox:
        src = src.crop(bbox)

    # 按最长边缩放到 90% 画布，保持宽高比
    longest = max(src.size)
    scale = (size * CONTENT_RATIO) / longest
    w = max(1, round(src.width * scale))
    h = max(1, round(src.height * scale))
    scaled = src.resize((w, h), Image.LANCZOS)

    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(scaled, ((size - w) // 2, (size - h) // 2), scaled)
    return canvas


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f"缺少源图：{SRC}")

    # macOS / 通用大图
    big = load_square(1024)
    big.save(OUT_PNG, format="PNG", optimize=True)
    print(f"{OUT_PNG.name}: 1024x1024  {OUT_PNG.stat().st_size / 1024:.0f} KB")

    # Windows 多尺寸：小图标轻微锐化，抵消缩小时线条糊化
    frames = []
    for s in ICO_SIZES:
        img = load_square(s)
        if s <= 48:
            img = img.filter(ImageFilter.UnsharpMask(radius=0.6, percent=70, threshold=2))
        frames.append(img)

    base = frames[0]  # 256
    base.save(
        OUT_ICO,
        format="ICO",
        sizes=[(s, s) for s in ICO_SIZES],
        append_images=frames[1:],
    )
    print(f"{OUT_ICO.name}: {OUT_ICO.stat().st_size / 1024:.0f} KB  sizes={ICO_SIZES}")

    # 自检：读回确认每个尺寸都在
    with Image.open(OUT_ICO) as ico:
        got = sorted(ico.info.get("sizes", []))
    print("readback:", got)


if __name__ == "__main__":
    main()
