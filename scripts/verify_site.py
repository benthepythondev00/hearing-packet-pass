#!/usr/bin/env python3
"""Validate Hearing Packet Pass static site files, SEO/AEO markers, schema, and assets."""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]

REQUIRED_FILES = [
    "CNAME",
    ".nojekyll",
    "index.html",
    "styles.css",
    "engine.js",
    "app.js",
    "og.png",
    "favicon.svg",
    "favicon.ico",
    "robots.txt",
    "sitemap.xml",
    "llms.txt",
    "README.md",
    "LICENSE",
    "fonts/stix-two-text.woff2",
    "fonts/stix-two-text-italic.woff2",
    "fonts/public-sans.woff2",
    "fonts/OFL.txt",
    "data/product.json",
    "data/sample-ofw-expenses.csv",
    "data/court-expense-readiness-checklist.csv",
    "assets/exhibit-binder-cover.webp",
    "assets/ofw-folder-matching.webp",
    "assets/eob-local-privacy.webp",
    "assets/redaction-checklist-preview.webp",
]


def main() -> int:
    errors: list[str] = []

    for rel in REQUIRED_FILES:
        p = REPO / rel
        if not p.is_file():
            errors.append(f"missing required file: {rel}")

    if errors:
        for e in errors:
            print("ERROR:", e, file=sys.stderr)
        return 1

    product = json.loads((REPO / "data/product.json").read_text(encoding="utf-8"))
    cname = (REPO / "CNAME").read_text(encoding="utf-8").strip()
    if cname != product["domain"]:
        errors.append(f"CNAME mismatch: {cname!r} != {product['domain']!r}")

    html = (REPO / "index.html").read_text(encoding="utf-8")

    # Core SEO / tracking / attribution markers
    for marker in (
        product["canonical_url"],
        product["tracking"]["gtm_id"],
        product["capture"]["widget_url"],
        f'data-business="{product["capture"]["business"]}"',
        'rel="canonical"',
        'property="og:image"',
        'name="twitter:card"',
        'type="application/ld+json"',
    ):
        if marker not in html:
            errors.append(f"index.html missing marker: {marker}")

    if "benthepythondev00.github.io" in html:
        errors.append("index.html references retired github.io host")

    # Title and description length checks
    m_title = re.search(r"<title>([^<]+)</title>", html)
    if not m_title:
        errors.append("missing <title>")
    else:
        tlen = len(m_title.group(1).strip())
        if not (30 <= tlen <= 65):
            errors.append(f"title length {tlen} outside 30-65 chars")

    m_desc = re.search(r'<meta\s+name="description"\s+content="([^"]+)"', html)
    if not m_desc:
        errors.append("missing meta description")
    else:
        dlen = len(m_desc.group(1).strip())
        if not (110 <= dlen <= 165):
            errors.append(f"meta description length {dlen} outside 110-165 chars")

    # Exactly one h1
    h1s = re.findall(r"<h1\b", html)
    if len(h1s) != 1:
        errors.append(f"expected 1 <h1>, found {len(h1s)}")

    # JSON-LD validation (no deprecated HowTo or FAQPage)
    ld_blocks = re.findall(r'<script\s+type="application/ld\+json">\s*(.*?)\s*</script>', html, re.S)
    if not ld_blocks:
        errors.append("no JSON-LD block found")
    for idx, block in enumerate(ld_blocks):
        try:
            parsed = json.loads(block)
        except json.JSONDecodeError as exc:
            errors.append(f"invalid JSON-LD block {idx}: {exc}")
            continue
        if "@context" not in parsed:
            errors.append(f"JSON-LD block {idx} missing @context")
        graph = parsed.get("@graph", [parsed])
        types = {node.get("@type") for node in graph if isinstance(node, dict)}
        for banned in ("HowTo", "FAQPage", "SpecialAnnouncement"):
            if banned in types:
                errors.append(f"deprecated/retired schema type used: {banned}")
        if "WebApplication" not in types:
            errors.append("JSON-LD missing WebApplication node")

    # Image asset checks (dimensions + alt + size < 200KB)
    for tag in re.findall(r"<img\b[^>]*>", html):
        src_m = re.search(r'src="([^"]+)"', tag)
        if not src_m:
            errors.append(f"<img> missing src: {tag}")
            continue
        src = src_m.group(1)
        if "alt=" not in tag:
            errors.append(f"<img> missing alt: {src}")
        if "width=" not in tag or "height=" not in tag:
            errors.append(f"<img> missing width/height: {src}")
        if src.startswith("./") or src.startswith("/"):
            rel_img = src.lstrip("./")
            p_img = REPO / rel_img
            if not p_img.is_file():
                errors.append(f"<img> target missing on disk: {rel_img}")
            elif p_img.stat().st_size > 200_000:
                errors.append(f"<img> exceeds 200KB: {rel_img} ({p_img.stat().st_size} B)")

    # robots.txt checks
    robots = (REPO / "robots.txt").read_text(encoding="utf-8")
    for bot in ("Googlebot", "OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "Sitemap:"):
        if bot not in robots:
            errors.append(f"robots.txt missing {bot}")

    if errors:
        for e in errors:
            print("ERROR:", e, file=sys.stderr)
        return 1

    print(f"OK: {len(REQUIRED_FILES)} files, JSON-LD valid, images <200KB, SEO/AEO & tracking markers verified.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
