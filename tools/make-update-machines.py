"""把開場動畫的機械素材複製一份,補好黃底上看得出來的缺口,輸出給更新畫面用。原檔不動。
用法:py tools/make-update-machines.py   (需要 Pillow、numpy、scipy)"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter
import numpy as np
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent / 'src/renderer/src'
SRC, OUT = ROOT / 'assets', ROOT / 'update'
S = 4                       # 補畫的線條先放大 4 倍畫再縮小,邊緣才平滑
K = (20, 20, 20)            # 原圖輪廓線的顏色
g = lambda v: (v, v, v)


class Layer:
    """以原圖座標作畫的透明圖層"""
    def __init__(self, size):
        self.size = size
        self.im = Image.new('RGBA', (size[0] * S, size[1] * S), (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.im)

    def pts(self, p): return [(x * S, y * S) for x, y in p]

    def poly(self, p, fill, w=1.6):
        self.d.polygon(self.pts(p), fill=fill + (255,))
        if w: self.line(p + [p[0], p[1]], K, w)

    def line(self, p, c=K, w=1.6): self.d.line(self.pts(p), fill=c + (255,), width=max(1, round(w * S)), joint='curve')

    def dot(self, x, y, r, fill, w=1.2): self.d.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S], fill=fill + (255,), outline=K + (255,), width=round(w * S))

    def done(self): return self.im.convert('RGBa').resize(self.size, Image.BOX).convert('RGBA')


def paint(size, fn):
    l = Layer(size); fn(l); return l.done()


def hazard(l, x0, x1, y0, y1):
    l.poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], g(24), 0)
    x = x0 + 2
    while x + 11 < x1:
        l.poly([(x, y1), (x + 5, y1), (x + 10, y0), (x + 5, y0)], g(235), 0); x += 10
    l.line([(x0, y0), (x1, y0)], K, 1.2)


def deck(l, x0, x1, back, front, bottom, step, face=72, slope=(10, 0), stripes=()):
    """地台:淺灰台面 + 深灰立面;x0/x1 是立面兩端,slope 是台面往後收進去的量"""
    l.poly([(x0 + slope[0], back), (x1 - slope[1], back), (x1, front), (x0, front)], g(196))
    l.line([(x0 + 4, front - 4), (x1 - 4, front - 4)], g(238), 2)
    l.poly([(x0, front), (x1, front), (x1, bottom), (x0, bottom)], g(face))
    l.line([(x0 + 2, front + 4), (x1 - 2, front + 4)], g(150), 1.8)
    x = x0 + step
    while x < x1 - 20:
        l.line([(x, front), (x, bottom)], K, 1.6); l.line([(x + 2, front + 5), (x + 2, bottom)], g(face + 34), 1.2)
        l.dot(x - 8, (front + bottom) / 2 + 2, 2, g(190)); l.dot(x + 11, (front + bottom) / 2 + 2, 2, g(190)); x += step
    for a, b in stripes: hazard(l, a, b, bottom - 9, bottom - 1)


def shadow(im, dy, keep):
    """機械落在台面上的接觸陰影;keep = 台面範圍的遮罩"""
    a = im.getchannel('A'); sh = Image.new('L', im.size, 0)
    for i in range(1, dy + 1): sh.paste(255, (0, i), a.crop((0, 0, im.width, im.height - i)))
    m = np.minimum(np.array(sh.filter(ImageFilter.GaussianBlur(0.7))), np.array(keep)).astype(float) * 0.62
    o = np.zeros((im.height, im.width, 4), np.uint8); o[..., :3] = 40; o[..., 3] = m.astype(np.uint8)
    return Image.fromarray(o)


def area(size, p):
    m = Image.new('L', size, 0); ImageDraw.Draw(m).polygon(p, fill=255); return m


def fill_gap(arr, box, v):
    """框內透明的像素補成不透明的灰階 v"""
    x0, y0, x1, y1 = box; r = arr[y0:y1, x0:x1]; m = r[..., 3] < 255
    a = r[..., 3:4] / 255; r[..., :3] = np.where(m[..., None], r[..., :3] * a + v * (1 - a), r[..., :3]); r[..., 3] = 255


rigs = Image.open(SRC / 'boot-rigs.png').convert('RGBA')

# ---------------------------------------------------------------- 左組
W, H = 760, 752
src = np.array(rigs.crop((0, 0, 629, 733)))
fill_gap(src, (8, 640, 142, 702), 250)                                     # 貨箱的窗:機身內部,補白
for b in ((0, 535, 18, 546), (0, 596, 40, 636), (0, 694, 10, 702)): fill_gap(src, b, 30)   # 橫樑與貨箱之間的細縫
src[629:662, 596:629] = (0, 0, 0, 255)                                     # 斷口旁的內框線,接上右半後會變成多餘的柱子
part = Image.new('RGBA', (W, H)); part.paste(Image.fromarray(src), (0, 0))
# 右側貨箱從開口中間被切斷:把同一只貨箱的左半鏡射過來接完整
half = Image.fromarray(src).crop((545, 0, 629, 733))
half.putalpha(Image.fromarray(np.minimum(np.array(half.getchannel('A')), np.array(area(half.size, [(17, 614), (84, 614), (84, 733), (0, 733), (0, 690), (2, 676), (13, 640)])))))
part.alpha_composite(half.transpose(Image.FLIP_LEFT_RIGHT), (629, 0))


def left_extra(l):
    l.poly([(543, 129.6), (567, 108.6), (571.5, 113.8), (543, 138)], g(250), 0)      # 天線桿補到末端
    l.line([(545, 127.9), (567, 108.6)], g(70), .7); l.line([(545, 136.3), (571.5, 113.8)], g(70), .7)
    l.poly([(564, 107), (569, 102.6), (577.5, 112.4), (572.5, 116.8)], g(120), 1.2)
    l.line([(140, 646), (136, 646)], K, 1)
    l.line([(62, 694), (92, 652)], g(150), 1.2); l.line([(72, 694), (102, 652)], g(205), 1.6)   # 窗上的反光線,和右組貨箱一致


def left_deck(l): deck(l, -20, 744, 664, 722, 751, 127, slope=(0, 16), stripes=((372, 478), (626, 732)))


left = paint((W, H), left_deck)
left.alpha_composite(shadow(part, 7, area((W, H), [(0, 666), (727, 666), (742, 720), (0, 720)])))
left.alpha_composite(part)
left.alpha_composite(paint((W, H), left_extra))
left = left.crop((0, 92, 748, 752)); left.save(OUT / 'machines-left.png', optimize=True)

# ---------------------------------------------------------------- 右組
X0, W, H = 1580, 980, 752
R = np.array(rigs)


# 加油站上下兩塊機身之間的縫:補成深色接縫,不讓黃底穿過去
seam = np.array(area(rigs.size, [(2163, 519), (2203, 517), (2206, 537), (2168, 537)])) > 0
R[seam & (R[..., 3] < 255)] = (44, 44, 44, 255)
lab, _ = ndimage.label(R[..., 3] >= 128)
found = ndimage.find_objects(lab); sizes = np.bincount(lab.ravel())


def comp(box, dx=0, dy=0):
    """取出一個相連的零件(以外框找),可整件平移"""
    x0, y0, x1, y1 = box
    best = 1 + found.index((slice(y0, y1 + 1), slice(x0, x1 + 1)))
    m = ndimage.binary_dilation(lab == best, iterations=3) & ((lab == best) | (sizes[lab] < 200) | (lab == 0))   # 連同輪廓半透明的邊與零星小點
    c = R.copy(); c[~m] = 0
    im = Image.new('RGBA', (W, H)); im.paste(Image.fromarray(c[:, X0:]), (dx, dy)); return im


main = comp((1596, 42, 2193, 686))
station = comp((1615, 523, 1659, 586))
fuel = comp((2013, 434, 2227, 627), dy=-19)
pole = comp((2182, 420, 2246, 611), dy=-11)
box = comp((2496, 605, 2559, 636), dy=-32)
arm = comp((2348, 19, 2559, 504))
x = lambda v: v - X0


def right_back(l):      # 後台階:風機、量測站、加油站、立桿、灰箱都站在上面
    deck(l, x(1600), W + 20, 576, 614, 700, 154, face=92, slope=(12, 0))


def right_front(l):     # 前台階:油槽底座與貨櫃
    deck(l, x(1584), W + 20, 652, 696, 723, 171, slope=(10, 0), stripes=((x(1600), x(1700)), (x(2284), x(2420))))


def right_under(l):     # 補在原零件後面的底座
    l.poly([(x(1663.5), 548), (x(1684), 548), (x(1684), 588), (x(1665), 588)], g(252), 0)       # 風機塔身左下的缺角
    l.line([(x(1663), 500), (x(1665), 588)], K, 1.4)
    l.poly([(x(1656), 586), (x(1764), 586), (x(1764), 597), (x(1656), 597)], g(222))            # 風機底板
    l.poly([(x(1608), 585), (x(1651), 585), (x(1651), 593), (x(1608), 593)], g(150))            # 量測站底板
    l.poly([(x(1748), 600), (x(1763), 592), (x(1763), 652), (x(1748), 645)], g(112))            # 油槽底座被切掉的側面
    l.poly([(x(2018), 594), (x(2134), 594), (x(2134), 609), (x(2018), 609)], g(206))            # 白色機櫃的底板
    l.poly([(x(2154), 586), (x(2238), 586), (x(2238), 609), (x(2154), 609)], g(122))            # 加油站立柱的底座
    l.poly([(x(2228), 594), (x(2256), 594), (x(2256), 606), (x(2228), 606)], g(170))            # 立桿底座


def right_over(l):
    l.poly([(x(1665), 549), (x(1674), 555), (x(1675), 570), (x(1676), 585), (x(1666), 585)], g(252), 0)
    l.line([(x(1762), 586), (x(1762), 646)], K, 1.8)
    for v in (1664, 1700, 1740): l.dot(x(v), 591.5, 1.8, g(130), 1)
    for v in (2230, 2254): l.dot(x(v), 600, 1.6, g(90), .8)


right = paint((W, H), right_back)
upper = paint((W, H), right_under)
for p in (arm, station, box, pole, fuel): upper.alpha_composite(p)
back_top = area((W, H), [(x(1612), 578), (W, 578), (W, 612), (x(1601), 612)])
right.alpha_composite(shadow(upper, 6, back_top))
right.alpha_composite(paint((W, H), right_front))
right.alpha_composite(shadow(main, 7, area((W, H), [(x(1594), 654), (W, 654), (W, 694), (x(1585), 694)])))
right.alpha_composite(upper); right.alpha_composite(main); right.alpha_composite(paint((W, H), right_over))
right = right.crop((0, 14, W, 724)); right.save(OUT / 'machines-right.png', optimize=True)

# ---------------------------------------------------------------- 中央主塔:右後方晶體與油壓桿被垂直切斷
t = Image.open(SRC / 'boot-tower.png').convert('RGBA'); tower = Image.new('RGBA', (1150, 1266)); tower.paste(t, (0, 0))


def tower_fix(l):
    l.poly([(872, 934.4), (885, 921), (892, 941), (887, 957), (872, 969)], g(98), 0)
    l.poly([(872, 969), (887, 957), (892, 941), (899, 978), (895, 1024), (872, 1004)], g(8), 0)
    l.line([(872, 934.4), (885, 921), (892, 941), (899, 978), (895, 1022)], K, 1.4); l.line([(878, 955), (885, 924)], g(165), 1.2)
    l.poly([(872, 992), (893, 1019.5), (897, 1030), (896, 1040), (872, 1040)], g(252), 0)
    l.line([(872, 992), (893, 1019.5), (897, 1030), (896, 1040)], K, 1.4)
    l.line([(872, 999.2), (878, 999.6)], g(60), 1); l.line([(872, 1008), (879, 1007), (884.5, 1008.5)], g(60), 1)
    l.poly([(1133, 1160), (1141, 1163), (1141, 1177), (1133, 1180)], g(90), 1.2)


fix = np.array(paint(tower.size, tower_fix)); fix[:, :874] = 0; fix[1034:1100] = 0
fix[1100:, :1134] = 0
base = Image.new('RGBA', tower.size); base.alpha_composite(Image.fromarray(fix)); base.alpha_composite(tower)
base.save(OUT / 'machines-tower.png', optimize=True)
print('left', left.size, 'right', right.size, 'tower', base.size)
