"""A 1920 × 1080 point stage with subpixel type, masks and camera moves."""
import math
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path

import skia as sk

ROOT = Path(__file__).resolve().parents[2]
WHITE, INK, MUTED = 'FFFFFF', '111921', '52606E'
TEAL, MINT, BLUE, LINE = '007E72', '83F4DA', '365DAE', 'DEE4EB'
RECT = sk.Rect.MakeXYWH


def clamp(x):
    return min(1., max(0., x))


def ease(t, start, duration):
    v = clamp((t - start) / duration)
    return v * v * (3 - 2 * v)


def arrive(t, start, duration):
    return 1 - (1 - clamp((t - start) / duration)) ** 4


def color(code, alpha=1):
    return (round(clamp(alpha) * 255) << 24) | int(code, 16)


@lru_cache(maxsize=8)
def face(name):
    file = ROOT / 'resources' / 'fonts' / (name + '.ttf')
    return sk.Typeface.MakeFromFile(str(file))


@lru_cache(maxsize=160)
def font(size, bold, latin):
    family = ('Arimo-Bold' if bold else 'Arimo-Regular') if latin else 'NotoSansSC-Regular'
    f = sk.Font(face(family), size)
    f.setHinting(sk.FontHinting.kNone)
    f.setSubpixel(True)
    f.setLinearMetrics(True)
    f.setEmbolden(bold and not latin)
    return f


class Stage:
    def __init__(self, width):
        self.size = width, width * 9 // 16
        self.buf = bytearray(self.size[0] * self.size[1] * 4)
        info = sk.ImageInfo.Make(*self.size, sk.kRGBA_8888_ColorType, sk.kPremul_AlphaType)
        self.gpu = sk.GrDirectContext.MakeGL()
        self.surface = sk.Surface.MakeRenderTarget(self.gpu, sk.Budgeted.kNo, info)
        self.info = info
        self.c = self.surface.getCanvas()
        self.c.scale(width / 1920, width / 1920)

    @contextmanager
    def layer(self, x=0, y=0, scale=1, pivot=(960, 540), angle=0, alpha=1):
        c = self.c
        if alpha < 1:
            c.saveLayerAlpha(None, round(255 * clamp(alpha)))
        else:
            c.save()
        c.translate(x + pivot[0], y + pivot[1])
        c.rotate(angle)
        c.scale(scale, scale)
        c.translate(-pivot[0], -pivot[1])
        try:
            yield
        finally:
            c.restore()

    def paint(self, code, a=1, stroke=0, blur=0):
        p = sk.Paint(AntiAlias=True, Color=color(code, a))
        if stroke:
            p.setStyle(sk.Paint.kStroke_Style)
            p.setStrokeWidth(stroke)
            p.setStrokeCap(sk.Paint.kRound_Cap)
            p.setStrokeJoin(sk.Paint.kRound_Join)
        if blur:
            p.setMaskFilter(sk.MaskFilter.MakeBlur(sk.kNormal_BlurStyle, blur))
        return p

    def box(self, x, y, w, h, r, code=WHITE, a=1, stroke=0, blur=0):
        self.c.drawRoundRect(RECT(x, y, w, h), r, r, self.paint(code, a, stroke, blur))

    def dot(self, x, y, r, code=TEAL, a=1, stroke=0):
        self.c.drawCircle(x, y, r, self.paint(code, a, stroke))

    def line(self, x, y, xx, yy, code=LINE, a=1, stroke=2):
        self.c.drawLine(x, y, xx, yy, self.paint(code, a, stroke))

    def light(self, x, y, radius, code, a):
        p = self.paint(WHITE)
        p.setShader(sk.GradientShader.MakeRadial((x, y), radius, [color(code, a), color(code, 0)]))
        self.c.drawCircle(x, y, radius, p)

    def txt(self, s, x, y, size, code=INK, a=1, bold=False, align='left', track=0):
        if not s or a <= 0:
            return
        f = font(size, bold, s.isascii())
        p = self.paint(code, a)
        advance = f.measureText(s) + track * (len(s) - 1)
        x -= advance * {'left': 0, 'center': .5, 'right': 1}[align]
        if track:
            for ch in s:
                self.c.drawString(ch, x, y, f, p)
                x += f.measureText(ch) + track
        else:
            self.c.drawString(s, x, y, f, p)

    def center(self, s, x, y, size, code=INK, a=1, bold=False, track=0):
        self.txt(s, x, y, size, code, a, bold, 'center', track)

    def card(self, x, y, w, h, r=36):
        self.box(x+3, y+24, w-6, h-8, r, '20374A', .095, blur=35)
        self.box(x, y+4, w, h, r, '2E4765', .05, blur=6)
        self.box(x, y, w, h, r)
        self.box(x, y, w, h, r, '1F424D', .08, 1.3)

    def arrow(self, x, y, code, angle=0):
        with self.layer(pivot=(x, y), angle=angle):
            self.line(x, y+13, x, y-14, code, 1, 4)
            self.line(x-12, y-2, x, y-14, code, 1, 4)
            self.line(x+12, y-2, x, y-14, code, 1, 4)

    def pointer(self, x, y, t):
        if not -1.28 < t < .42:
            return
        click = ease(t, -.1, .11) * (1 - ease(t, .02, .17))
        cursor = 1 - arrive(t, -1.25, 1.17)
        x += cursor * 284
        y += cursor * 126 + math.sin(cursor * 3) * 34
        if t > 0:
            v = arrive(t, 0, .41)
            self.dot(x, y, v*63+6, TEAL, (1-v)*.7, 3)
        with self.layer(scale=1-.2*click, angle=-12, pivot=(x, y),
                        alpha=ease(t, -1.25, .25)*(1-ease(t, .2, .17))):
            path = sk.Path().moveTo(x, y)
            for dx, dy in [(3, 45), (14, 35), (23, 53), (32, 48), (23, 30), (38, 28)]:
                path.lineTo(x+dx, y+dy)
            path.close()
            self.c.drawPath(path, self.paint(INK, .25, 5, 5))
            self.c.drawPath(path, self.paint(WHITE, 1, 5.5))
            self.c.drawPath(path, self.paint('13171B'))
