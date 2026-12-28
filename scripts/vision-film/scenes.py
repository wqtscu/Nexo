"""Timeline for the 64-second investor film. Only vector UI, type and geometry."""
import math

import skia as sk

from design import (BLUE, INK, LINE, MINT, MUTED, RECT, TEAL, WHITE,
                    Stage, arrive, clamp, color, ease, font)
from optics import Optics


class Film(Stage):
    def __init__(self, width):
        self.fx = Optics((width, width * 9 // 16))
        super().__init__(width)

    def frame(self, t):
        self.c.clear(color('03060A'))
        if t < 8:
            self.cell(t)
        elif t < 24.22:
            self.comparison(t)
        elif t < 30:
            self.reminder(t)
        elif t < 40:
            self.years(t - 30)
        elif t < 46:
            self.phone(t - 40)
        elif t < 52:
            self.control(t - 46)
        elif t < 56:
            self.cell(t - 44)
        else:
            self.end(t - 56)
        if not self.surface.readPixels(self.info, self.buf, self.size[0]*4):
            raise RuntimeError('Could not read back stage')
        return self.buf

    def cell(self, t):
        self.fx.draw(self.c, self.gpu, t, 'cell')
        if t < 8:
            v = arrive(t, 2.93, 1.6)
            self.txt('Nexo', 166, 557+70*(1-v), 192, WHITE, ease(t, 2.93, .85), True, track=-12)
            for i, (text, x) in enumerate([('课题组的', 177), ('AI', 363), ('科研伙伴', 420)]):
                a = arrive(t, 4.01 + .745*i, .95)
                self.txt(text, x, 655+25*(1-a), 42, 'D3E2E8', a, track=1)
        else:
            for i, text in enumerate(['把下一次实验，', '留给新问题。']):
                a = arrive(t, 8.12 + i*.76, 1.14)
                self.txt(text, 172, 510+i*116+46*(1-a), 80, INK, a, True, track=-2)

    def paper(self, t, future=False):
        self.c.clear(color('F8FAFB'))
        self.light(1520+140*math.sin(.6*t), 1010, 900, 'AFDADF', .28)
        self.light(130, 190+120*math.cos(.45*t), 800, 'D5DFFE', .31)
        self.txt('Nexo', 108, 107, 51, INK, 1, True, track=-3)
        self.line(260, 74, 260, 110, 'B9C4CD', 1, 1.6)
        self.txt('课题组' if future else '循环保持率', 290, 103, 29, MUTED)
        self.txt('愿景演示  ·  合成数据' if future else '合成示例', 1812, 103, 25, MUTED, align='right')

    def ring(self, x, t, source, target, hue, y=398):
        a = arrive(t, 0, 1.92)
        p = self.paint(hue, 1, 14)
        self.dot(x, y, 174, 'E5EBEF', 1, 14)
        self.c.drawArc(RECT(x-174, y-174, 348, 348), -90, 3.6*target*a, False, p)
        self.center(source, x, y-41, 32, MUTED)
        self.center(str(round(target*a))+'%', x, y+62, 93, INK, 1, True, -5)

    def prompt(self, t):
        out = ease(t, 13.56, .66)
        with self.layer(y=-out*174, scale=1-.125*out, alpha=1-out):
            for i, (label, rate, hue) in enumerate([('实验', 80, TEAL), ('论文', 90, BLUE)]):
                x = 681 + i*558
                v = arrive(t, 8+.16*i, 1.12)
                with self.layer(y=(1-v)*130, scale=.79+v*.21, pivot=(x, 398), alpha=v):
                    self.ring(x, t-8-.16*i, label, rate, hue)
            rise = arrive(t, 8.53, 1.13)
            with self.layer(y=(1-rise)*125, alpha=rise):
                self.card(392, 676, 1136, 231, 45)
                for i, (kind, title, hue) in enumerate([('CSV', '循环数据', TEAL), ('PDF', '论文', BLUE)]):
                    v = arrive(t, 9.05+.28*i, .7)
                    x = 438+i*252
                    with self.layer(y=22*(1-v), alpha=v):
                        self.box(x, 712, 232-60*i, 63, 17, hue, .062)
                        self.txt(kind, x+18, 753, 23, hue, 1, True)
                        self.txt(title, x+85, 753, 27, INK)
                self.line(440, 838, 472, 838, MUTED, 1, 3.5)
                self.line(456, 822, 456, 854, MUTED, 1, 3.5)
                question = '差了 10 个百分点，是材料的问题吗？'
                typed = question[:int(clamp((t-9.75)/1.77)*len(question))]
                self.txt(typed, 507, 853, 41)
                if 9.51 < t < 13.24:
                    x = 509+font(41, False, False).measureText(typed)
                    self.line(x, 814, x, 863, TEAL, 1 if t < 11.54 else .5+.5*math.sin(9*t), 3)
                self.dot(1444, 837, 38-5*ease(t, 13.39, .11), INK if typed else 'ACB6C0')
                self.arrow(1444, 837, WHITE)
                self.pointer(1449, 845, t-13.5)

    def evidence(self, t, i):
        x = 252+i*744
        hue = BLUE if i else TEAL
        v = arrive(t, 13.72+.19*i, 1.26)
        leave = ease(t, 17.86+.15*i, .78)
        with self.layer(x=(2*i-1)*74*(1-v), y=204*(1-v)-270*leave, angle=(1-2*i)*7*(1-v),
                        scale=.86+.14*v-.16*leave, pivot=(x+336, 538), alpha=v*(1-leave)):
            self.card(x, 237, 672, 595)
            self.txt('论文' if i else '循环数据', x+50, 319, 39, INK, 1, True)
            self.txt('PDF   /   01' if i else 'CSV   /   S1', x+620, 316, 25, hue, 1, True, 'right')
            self.line(x+48, 363, x+624, 363)
            if not i:
                for j, (cycle, value) in enumerate([('第 1 圈', '10 mAh'), ('第 2 圈', '8 mAh'), ('第 3 圈', '未完成')]):
                    y = 442+j*76
                    a = ease(t, 14.24+j*.23, .42)
                    self.box(x+38, y-48, 596*a, 68, 13, hue if j < 2 else MUTED, .08)
                    self.txt(cycle, x+56, y, 32, MUTED)
                    self.txt(value, x+610, y, 33, INK if j < 2 else MUTED, 1, j < 2, 'right')
                    if j == 2:
                        self.line(x+52, y-12, x+52+560*a, y-12, MUTED, a, 2.5)
                self.center('8  ÷  10  =  80%', x+336, 743, 48, TEAL, ease(t, 15.46, .47), True)
            else:
                lines = ['Cell = half-cell', 'Upper voltage (V) = 4.5', 'Discharge retention (%) = 90']
                for j, s in enumerate(lines):
                    y = 442+j*76
                    a = ease(t, 14.8+.32*j, .46)
                    if j:
                        self.box(x+38, y-48, 596*a, 68, 13, hue, .095)
                    self.txt(s, x+56, y, 34, INK if j else MUTED, 1, j > 0)
                self.center('90%', x+336, 743, 53, hue, ease(t, 15.67, .45), True)
            self.line(x+48, 655, x+624, 655)
            if 14 < t < 16.1:
                y = 367+282*ease(t, 14+.19*i, 1.48)
                self.line(x+42, y, x+630, y, hue, .5*(1-ease(t, 15.65, .38)), 2)
        self.center('论文第 1 页' if i else '放电容量  ·  原始行 2–7', x+336, 915, 29, MUTED,
                    ease(t, 14.49+.18*i, .5)*(1-leave))

    def comparison(self, t):
        self.paper(t)
        if t < 14.25:
            self.prompt(t)
        if 13.74 < t < 18.86:
            for i in range(2):
                self.evidence(t, i)
        if t < 18:
            return
        self.center('截止电压上限', 960, 271, 40, MUTED, ease(t, 18.28, .48))
        for i, (tag, num, hue) in enumerate([('实验', '4.3', TEAL), ('论文', '4.5', BLUE)]):
            x = 642+i*636
            v = arrive(t, 18.22+.25*i, 1.19)
            with self.layer(y=143*(1-v), scale=.8+.2*v, pivot=(x, 492), alpha=v):
                self.center(tag, x, 386, 36, hue, 1, True)
                self.center(num, x-35, 567, 186, INK, 1, False, -9)
                self.txt('V', x+112, 565, 64, hue)
        a = ease(t, 19.1, .55)
        self.line(960, 430, 960, 430+139*a, 'BAC5CE', a, 2)
        a = arrive(t, 19.63, 1)
        self.center('测试条件不同，不能把差距归因于材料。', 960, 735+(1-a)*37, 53, INK, a, True)
        a = arrive(t, 21.06, .85)
        with self.layer(y=(1-a)*48, alpha=a, pivot=(960, 868), scale=1-.04*ease(t, 23.89, .13)):
            self.box(786, 819, 348, 92, 46, INK)
            self.center('跟进这个问题', 931, 876, 33, WHITE)
            self.arrow(1075, 866, WHITE, 90)
        self.pointer(1069, 871, t-24)
        self.box(0, 0, 1920, 1080, 0, '040B12', ease(t, 24.04, .18))


    def reminder(self, t):
        self.fx.draw(self.c, self.gpu, 1.35+(t-24)*.084, 'years')
        self.box(0, 0, 1920, 1080, 0, '030A11', .58)
        v = arrive(t, 24.25, .98)
        leave = ease(t, 29.02, .94)
        with self.layer(y=(1-v)*90-leave*40, scale=.95+.05*v-.06*leave, alpha=v*(1-leave)):
            self.txt('愿景演示', 1809, 103, 26, WHITE, .72, align='right')
            self.center('2026   /   林悦', 960, 284, 37, MINT, 1, False, 1)
            self.center('等有同批材料的电压对照，', 960, 466, 72, WHITE, v, True, -1)
            a = arrive(t, 25.18, .93)
            self.center('再提醒我们。', 960, 577+32*(1-a), 72, WHITE, a, True, -1)
            a = arrive(t, 26.4, .98)
            with self.layer(y=(1-a)*52, alpha=a):
                self.box(581, 713, 758, 119, 40, '14282E', .83)
                self.box(581, 713, 758, 119, 40, 'ACF4E1', .39, 1.8)
                self.txt('Nexo', 639, 789, 46, WHITE, 1, True, track=-3)
                self.line(788, 751, 788, 793, MINT, .36, 1)
                self.txt('正在为课题组跟进', 848, 786, 36, WHITE)
                self.dot(1258, 773, 24, MINT)
                self.line(1247, 773, 1255, 781, INK, 1, 4)
                self.line(1255, 781, 1269, 765, INK, 1, 4)
        self.box(0, 0, 1920, 1080, 0, '03060A', max(leave, 1-v))
        self.light(960, 540, 90, MINT, leave*.45)
        self.dot(960, 540, 5*leave, WHITE, leave)

    def years(self, t):
        self.fx.draw(self.c, self.gpu, t, 'years')
        if t < 1:
            self.light(960, 540, 90, MINT, (1-t)*.45)
            self.dot(960, 540, 5*(1-t), WHITE, 1-t)
        v = ease(t, 1.64, .76)*(1-ease(t, 8.54, .94))
        year = ease(t, 2.52, 5.27)*7
        self.light(960, 540, 578, '020912', .88*v)
        self.txt('愿景演示', 1809, 103, 26, WHITE, .72*v, align='right')
        with self.layer(scale=.92+.12*ease(t, 2, 6), alpha=v):
            self.c.clipRect(RECT(534, 419, 852, 240))
            for n in range(8):
                delta = (year-n)
                if abs(delta) < 1:
                    roll = ease(abs(delta), .24, .52)
                    self.center(str(2026+n), 960, 611-math.copysign(roll*203, delta), 213,
                                WHITE, 1-roll, False, -11)
        self.box(0, 0, 1920, 1080, 0, 'F9FBFC', ease(t, 9.54, .46))

    def handset(self, t):
        # Project a polished frame, display and raised notification onto the same moving plane.
        v = arrive(t, .03, 1.86)
        zoom = ease(t, 1.27, 4.72)
        x, y = 1370+310*(1-v)-36*zoom, 800+390*(1-v)+31*zoom
        with self.layer(x=x, y=y, scale=1.05+.12*zoom, angle=13-9*v-5*zoom, pivot=(0, 0)):
            self.c.concat(sk.Matrix.MakeAll(1, 0, 0, 0, 1, 0, .0003*(1-v)+.000085, .000059, 1))
            self.box(-313, -568, 635, 1264, 115, '213546', .25, blur=55)
            self.box(-316, -595, 632, 1265, 109, '39434D')
            self.box(-312, -592, 627, 1255, 105, 'DBE2EA')
            self.box(-307, -590, 620, 1250, 104, '212126')
            self.box(-302, -586, 612, 1244, 101, '040508')
            self.box(-320, -369, 6, 69, 3, '78838D')
            self.box(-320, -258, 6, 102, 3, '78838D')
            self.box(-320, -131, 6, 102, 3, '78838D')
            with self.layer():
                self.c.clipRRect(sk.RRect.MakeRectXY(RECT(-288, -571, 584, 1214), 92, 92), True)
                self.box(-288, -571, 584, 1214, 0, '0E2133')
                self.light(-255, -556, 660, '36647F', .92)
                self.light(220, 128, 620, '087F81', .68)
                for j, c in enumerate(['79F0D4', '83BEF5', '7E88DA']):
                    a = .61+j*.13+math.sin(.66*t)*.065
                    cx, cy = 365+j*96, 613+j*42
                    self.light(cx, cy, 805, c, .37)
                    for r in range(11):
                        self.dot(cx, cy, (752-r*11)*a+.07*r*r, c, .48/(r+1), 2+r*1.75)
                self.box(-85, -548, 178, 50, 27, '020305')
                self.dot(64, -523, 11, '0E1521')
                self.dot(62, -525, 5, '172F48')
                self.center('9 月 16 日', 0, -406, 30, WHITE)
                self.center('08:30', 0, -272, 133, WHITE, 1, True, -8)
            a = arrive(t, 1.25, .98)
            with self.layer(y=-70*(1-a), pivot=(0, -74), scale=.8+.2*a, alpha=a):
                self.box(-263, -186, 535, 224, 41, '021523', .32, blur=16)
                self.box(-263, -191, 535, 224, 41, 'F5FCFE', .94)
                self.box(-263, -191, 535, 224, 41, WHITE, .85, 2)
                self.txt('Nexo', -225, -130, 37, INK, 1, True, track=-2)
                self.txt('现在', 234, -131, 23, MUTED, 1, False, 'right')
                self.txt('找到了林悦要的对照。', -225, -68, 38, INK, 1, True)
                self.txt('查看关联实验', -225, -10, 28, TEAL)
                self.arrow(195, -21, TEAL, 45)
            if t > 5.43:
                a = ease(t, 5.43, .53)
                self.dot(197, -21, 74*a, WHITE, 1-a)
                self.dot(197, -21, 88*a, WHITE, 1-a, 2.3)

    def phone(self, t):
        self.c.clear(color('F9FBFC'))
        self.light(1697, 779, 1200, '85ABB6', .6)
        self.light(1136, 658, 641, 'A9F2D8', .34)
        self.txt('愿景演示', 1809, 103, 26, MUTED, ease(t, 0, .5), align='right')
        a = arrive(t, .04, 1.1)
        self.txt('七年后', 178, 355+38*(1-a), 43, TEAL, a, True)
        for i, text in enumerate(['周远上传了', '一组新实验。']):
            v = arrive(t, .35+.37*i, 1.22)
            self.txt(text, 169, 503+113*i+48*(1-v), 88, INK, v, True, track=-3)
        a = arrive(t, 1.92, .94)
        self.txt('同批材料，两种截止电压。', 177, 739+34*(1-a), 39, MUTED, a)
        self.handset(t)
        self.box(0, 0, 1920, 1080, 0, 'F8FAFB', max(1-ease(t, 0, .4), ease(t, 5.68, .32)))

    def control(self, t):
        self.paper(t, True)
        v = arrive(t, .06, .82)
        self.center('同批材料的保持率', 960, 263+46*(1-v), 53, INK, v, True)
        for i, (value, voltage, hue) in enumerate([(85, '4.3 V', TEAL), (86, '4.5 V', BLUE)]):
            x = 350
            y = 426+153*i
            v = arrive(t, .34+.26*i, 1.44)
            self.txt(voltage, x, y+17, 54, INK, v, track=-2)
            self.box(x+219, y-29, 843, 58, 18, 'E6EBF0', v)
            self.box(x+219, y-29, 843*v*value/100, 58, 18, hue, v)
            self.txt(f'{round(value*v)}%', 1465, y+20, 60, hue, v, True, track=-3)
        a = arrive(t, 1.89, .92)
        self.center('这次只差 1 个百分点。', 960, 782+(1-a)*46, 65, INK, a, True)
        a = arrive(t, 2.81, .83)
        self.center('先复核周远的数据，再决定是否补测。', 960, 879+(1-a)*28, 38, MUTED, a)
        self.box(0, 0, 1920, 1080, 0, WHITE, ease(t, 5.75, .25))

    def end(self, t):
        self.fx.draw(self.c, self.gpu, t, 'end')
        self.light(960, 540, 744, '00030B', .61)
        a = arrive(t, 0, 1.24)
        self.center('Nexo', 960, 550+(1-a)*84, 192, WHITE, a, True, -12)
        for i, (s, x) in enumerate([('让课题组', 715), ('拥有长期记忆。', 899)]):
            a = arrive(t, .77+.74*i, 1.03)
            self.txt(s, x, 666+(1-a)*26, 44, 'D1DEE1', a, track=2)
        self.box(0, 0, 1920, 1080, 0, '000000', ease(t, 6.62, 1.33))
