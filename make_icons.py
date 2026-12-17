"""앱 아이콘을 만듭니다. 실행: python make_icons.py (Pillow 필요). 결과는 assets/ 에 저장."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).parent / "assets"
SS = 4  # 매끄럽게 그리려고 크게 그린 뒤 줄임


def gradient(n, top, bottom):
    img = Image.new("RGB", (n, n))
    px = img.load()
    for y in range(n):
        for x in range(n):
            t = (x * 0.35 + y * 0.65) / n
            px[x, y] = tuple(round(a + (b - a) * t) for a, b in zip(top, bottom))
    return img


def draw_icon(size, scale):
    """scale: 그림이 차지하는 비율(1.0 = 보통, maskable은 더 작게)."""
    n = size * SS
    base = gradient(256, (88, 204, 132), (24, 128, 70)).resize((n, n), Image.BICUBIC).convert("RGBA")
    layer = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    def P(x, y):  # 0~1 좌표를 가운데 기준으로 scale 적용
        return (n * (0.5 + (x - 0.5) * scale), n * (0.5 + (y - 0.5) * scale))

    # 오르는 막대 세 개 (반투명 흰색)
    bw, floor = 0.13, 0.80
    for x0, top in ((0.20, 0.60), (0.435, 0.47), (0.67, 0.33)):
        (ax, ay), (bx, by) = P(x0, top), P(x0 + bw, floor)
        d.rounded_rectangle((ax, ay, bx, by), radius=n * 0.035 * scale, fill=(255, 255, 255, 105))

    # 오르는 선 (흰색) + 끝 점
    pts = [P(0.17, 0.52), P(0.36, 0.40), P(0.52, 0.46), P(0.80, 0.22)]
    w = round(n * 0.052 * scale)
    d.line(pts, fill=(255, 255, 255, 255), width=w, joint="curve")
    for p in pts[:-1]:
        r = w / 2
        d.ellipse((p[0] - r, p[1] - r, p[0] + r, p[1] + r), fill=(255, 255, 255, 255))
    ex, ey = pts[-1]
    r = n * 0.058 * scale
    d.ellipse((ex - r, ey - r, ex + r, ey + r), fill=(255, 255, 255, 255))
    r2 = r * 0.45
    d.ellipse((ex - r2, ey - r2, ex + r2, ey + r2), fill=(40, 150, 85, 255))

    out = Image.alpha_composite(base, layer).convert("RGB")
    return out.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    for s in (180, 192, 512):
        draw_icon(s, 1.0).save(OUT / f"icon-{s}.png", optimize=True)
    for s in (192, 512):
        draw_icon(s, 0.78).save(OUT / f"icon-maskable-{s}.png", optimize=True)
    print("done")
