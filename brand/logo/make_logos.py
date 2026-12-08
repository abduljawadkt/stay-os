# Builds the StayOS logo set: three concepts x four layouts x four colour versions, plus the wordmark alone.
# The wordmark is Geist 600 at -0.02em (DESIGN.md), turned into outlines so it renders the same everywhere.
#   python make_logos.py <geist-variable.woff2> <output folder>
import io, os, sys
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.transformPen import TransformPen
import uharfbuzz as hb

FONT, OUT = sys.argv[1], sys.argv[2]
INK, BRAND, BRAND_DARK, TEAL_LIGHT, WHITE = "#191917", "#0C7366", "#0F8070", "#4FC2AE", "#FFFFFF"

# ---------------------------------------------------------------------------
# Wordmark outlines
font = TTFont(FONT)
inst = instantiateVariableFont(font, {"wght": 600})
inst.flavor = None  # plain TrueType: HarfBuzz reads TTF, not WOFF2
buf = io.BytesIO(); inst.save(buf); data = buf.getvalue()
upem = inst["head"].unitsPerEm
face = hb.Face(data); hbfont = hb.Font(face)
hbuf = hb.Buffer(); hbuf.add_str("StayOS"); hbuf.guess_segment_properties()
hb.shape(hbfont, hbuf, {"kern": True, "liga": True})
gs = inst.getGlyphSet(); order = inst.getGlyphOrder()
track = -0.02 * upem
pen = SVGPathPen(gs, ntos=lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
bpen = BoundsPen(gs)
x = 0.0
for i, (info, pos) in enumerate(zip(hbuf.glyph_infos, hbuf.glyph_positions)):
    name = order[info.codepoint]
    assert name != ".notdef", "a letter of StayOS isn't in this font"
    t = (1, 0, 0, -1, x + pos.x_offset, -pos.y_offset)  # font y goes up; SVG y goes down
    gs[name].draw(TransformPen(pen, t)); gs[name].draw(TransformPen(bpen, t))
    x += pos.x_advance + (track if i < len(hbuf.glyph_infos) - 1 else 0)
WORD_D = pen.getCommands()
xmin, ymin, xmax, ymax = bpen.bounds           # in SVG coordinates (y down), baseline at 0
CAP = inst["OS/2"].sCapHeight

# ---------------------------------------------------------------------------
# The three marks, drawn on a 64-unit tile. Each returns its strokes in one colour.
def mark_a(c):  # Doorway: an arch on a threshold, with a keyhole
    return (f'<path d="M21 48.5V26.5a11 11 0 0 1 22 0v22M15 48.5h34" fill="none" stroke="{c}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>'
            f'<path d="M32 28.7a3.8 3.8 0 0 1 1.6 7.25V40a1.6 1.6 0 0 1-3.2 0v-4.05A3.8 3.8 0 0 1 32 28.7z" fill="{c}"/>')

def mark_b(c):  # Two doors: an arch and its reflection make the S of StayOS
    return (f'<g transform="translate(32 32) scale(.86) translate(-32 -32)"><path d="M41.5 21a9.5 9.5 0 0 0-19 0v4.5q0 6.5 9.5 6.5t9.5 6.5V43a9.5 9.5 0 0 1-19 0" '
            f'fill="none" stroke="{c}" stroke-width="5.4" stroke-linecap="round" stroke-linejoin="round"/></g>')

def mark_c(c):  # Roof and ledger: shelter over rows kept well
    return (f'<path d="M15 27 32 13.5 49 27M21 34h22M21 42h22M21 50h12" fill="none" stroke="{c}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>')

CONCEPTS = {
    "a-doorway": ("Doorway", mark_a, (10, 10, 44, 44)),        # icon-only crop: x, y, w, h
    "b-two-doors": ("Two doors", mark_b, (18, 10, 28, 44)),
    "c-roof-ledger": ("Roof and ledger", mark_c, (10, 9, 44, 46)),
}
DESC = {
    "a-doorway": "a teal rounded square with a white arched doorway standing on a threshold, with a keyhole",
    "b-two-doors": "a teal rounded square with a white S made of an arched doorway and its reflection",
    "c-roof-ledger": "a teal rounded square with a white roof over three ledger lines",
}
VARIANTS = {
    # tile fill, glyph (None = cut out of the tile), wordmark, icon-only stroke
    "color": (BRAND, WHITE, INK, BRAND),
    "reversed": (BRAND_DARK, WHITE, WHITE, TEAL_LIGHT),
    "mono-dark": (INK, None, INK, INK),
    "mono-light": (WHITE, None, WHITE, WHITE),
}
TILE_R = 15

def tile(mark, v, ox=0, oy=0, size=64, uid="m"):
    fill, glyph, _, _ = VARIANTS[v]
    s = size / 64
    g = f'<g transform="translate({ox:g} {oy:g}) scale({s:g})">'
    if glyph:  # the glyph drawn in white on the tile
        return g + f'<rect width="64" height="64" rx="{TILE_R}" fill="{fill}"/>' + mark(glyph) + "</g>"
    # one-colour versions: the glyph is cut out, so the background shows through
    return (g + f'<mask id="{uid}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><rect width="64" height="64" fill="#fff"/>{mark("#000")}</mask>'
            f'<rect width="64" height="64" rx="{TILE_R}" fill="{fill}" mask="url(#{uid})"/></g>')

def word(v, x0, baseline, cap_px):
    k = cap_px / CAP
    return f'<path transform="translate({x0 - xmin * k:.2f} {baseline:.2f}) scale({k:.5f})" fill="{VARIANTS[v][2]}" d="{WORD_D}"/>'

def svg(vb, body, title, desc):
    w, h = vb[2], vb[3]
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb[0]:g} {vb[1]:g} {w:g} {h:g}" width="{w:g}" height="{h:g}" role="img" aria-labelledby="t d">'
            f'<title id="t">{title}</title><desc id="d">{desc}</desc>{body}</svg>\n')

def save(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "w").write(text)

count = 0
for key, (label, mark, crop) in CONCEPTS.items():
    for v in VARIANTS:
        title = f"StayOS logo, {label.lower()}"
        d = DESC[key]
        # horizontal: tile, then the wordmark with its capital height centred on the tile
        cap = 27; gap = 17
        wk = cap / CAP; ww = (xmax - xmin) * wk
        base = 32 + cap / 2
        h_body = tile(mark, v) + word(v, 64 + gap, base, cap)
        h_bottom = max(64, base + ymax * wk)
        save(f"{OUT}/concept-{key}/horizontal-{v}.svg", svg((0, 0, 64 + gap + ww, h_bottom), h_body, title, d + ", followed by the word StayOS"))
        # stacked: tile centred above the wordmark
        cap2 = 24; wk2 = cap2 / CAP; ww2 = (xmax - xmin) * wk2
        W = max(64, ww2); base2 = 64 + 18 + cap2
        s_body = tile(mark, v, (W - 64) / 2, 0) + word(v, (W - ww2) / 2, base2, cap2)
        save(f"{OUT}/concept-{key}/stacked-{v}.svg", svg((0, 0, W, base2 + ymax * wk2), s_body, title, d + ", above the word StayOS"))
        # app icon: the tile alone
        save(f"{OUT}/concept-{key}/app-icon-{v}.svg", svg((0, 0, 64, 64), tile(mark, v), title, d))
        # icon only: the glyph without its tile
        save(f"{OUT}/concept-{key}/icon-{v}.svg", svg(crop, mark(VARIANTS[v][3]), title, d.replace("a teal rounded square with a white ", "a ")))
        count += 4
for v in VARIANTS:
    cap = 27; wk = cap / CAP; ww = (xmax - xmin) * wk
    save(f"{OUT}/wordmark/wordmark-{v}.svg", svg((0, 0, ww, cap + ymax * wk), word(v, 0, cap, cap), "StayOS", "The word StayOS in a clean sans serif"))
    count += 1
print(count, "files; wordmark", round(xmax - xmin), "x", round(ymax - ymin), "font units; cap", CAP, "upem", upem)
