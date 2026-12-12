#!/usr/bin/env python3
"""Turns the canvas icon set (24px stroke SVGs) into Android vector drawables: res/drawable/ic_<name>.xml.

Usage: scripts/icons.py <folder of .svg> <res/drawable folder>
Strokes are white; the app tints them at draw time.
"""
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

NS = "{http://www.w3.org/2000/svg}"


def attrs(el, inherited):
    a = dict(inherited)
    for k in ("fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"):
        if el.get(k) is not None:
            a[k] = el.get(k)
    return a


def shape_to_path(el):
    tag = el.tag.replace(NS, "")
    f = lambda k, d=0.0: float(el.get(k, d))
    if tag == "path":
        return el.get("d")
    if tag == "circle":
        cx, cy, r = f("cx"), f("cy"), f("r")
        return f"M{cx - r},{cy}a{r},{r} 0 1,0 {2 * r},0a{r},{r} 0 1,0 {-2 * r},0z"
    if tag == "rect":
        x, y, w, h = f("x"), f("y"), f("width"), f("height")
        rx = f("rx", el.get("ry", 0))
        if not rx:
            return f"M{x},{y}h{w}v{h}h{-w}z"
        return (f"M{x + rx},{y}h{w - 2 * rx}a{rx},{rx} 0 0 1 {rx},{rx}v{h - 2 * rx}a{rx},{rx} 0 0 1 {-rx},{rx}"
                f"h{-(w - 2 * rx)}a{rx},{rx} 0 0 1 {-rx},{-rx}v{-(h - 2 * rx)}a{rx},{rx} 0 0 1 {rx},{-rx}z")
    if tag == "line":
        return f"M{f('x1')},{f('y1')}L{f('x2')},{f('y2')}"
    if tag in ("polyline", "polygon"):
        pts = re.split(r"[\s,]+", el.get("points").strip())
        pairs = [f"{pts[i]},{pts[i + 1]}" for i in range(0, len(pts) - 1, 2)]
        return "M" + "L".join(pairs) + ("z" if tag == "polygon" else "")
    return None


def convert(svg: Path) -> str:
    root = ET.parse(svg).getroot()
    vb = (root.get("viewBox") or "0 0 24 24").split()
    base = attrs(root, {"fill": "none", "stroke": "none", "stroke-width": "1"})
    out = []

    def walk(node, inh):
        for el in node:
            a = attrs(el, inh)
            if el.tag.replace(NS, "") == "g":
                walk(el, a)
                continue
            d = shape_to_path(el)
            if not d:
                continue
            p = [f'android:pathData="{d}"']
            if a.get("fill", "none") != "none":
                p.append('android:fillColor="#FFFFFFFF"')
            if a.get("stroke", "none") != "none":
                p.append('android:strokeColor="#FFFFFFFF"')
                p.append(f'android:strokeWidth="{a.get("stroke-width", "1")}"')
                p.append(f'android:strokeLineCap="{a.get("stroke-linecap", "butt")}"')
                p.append(f'android:strokeLineJoin="{a.get("stroke-linejoin", "miter")}"')
            out.append("  <path " + " ".join(p) + " />")

    walk(root, base)
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
        f'  android:width="24dp" android:height="24dp" android:viewportWidth="{vb[2]}" android:viewportHeight="{vb[3]}">\n'
        + "\n".join(out) + "\n</vector>\n"
    )


if __name__ == "__main__":
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    dst.mkdir(parents=True, exist_ok=True)
    for svg in sorted(src.glob("*.svg")):
        (dst / f"ic_{svg.stem.replace('-', '_')}.xml").write_text(convert(svg))
        print(svg.stem)
