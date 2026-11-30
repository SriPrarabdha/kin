"""Refresh the Kin deck from the original or a previously refreshed deck.

Requires PyMuPDF (python3 -m pip install pymupdf).
Run: python3 presentation/update_deck.py [input.pdf] [output.pdf]
Preserves the original artwork, embedded typefaces and unchanged slides.
"""

from pathlib import Path
import re
import sys

import pymupdf as pdf


DEFAULT = Path(__file__).with_name("Kin Pitch Deck.pdf")
BG = (250 / 255, 246 / 255, 235 / 255)
INK = (32 / 255, 42 / 255, 33 / 255)
MUTED = (77 / 255, 97 / 255, 84 / 255)
DARK = (21 / 255, 45 / 255, 37 / 255)
CREAM = (249 / 255, 245 / 255, 231 / 255)
MINT = (212 / 255, 227 / 255, 172 / 255)
RULE = (190 / 255, 200 / 255, 181 / 255)


def main():
    source_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT
    output_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT
    source = pdf.open(source_path)
    launch_index = next(i for i, p in enumerate(source) if "LAUNCH PLAN" in p.get_text())
    template_index = next(i for i, p in enumerate(source) if any(label in p.get_text() for label in ["TECHNOLOGY AND FAILURE HANDLING", "TECHNOLOGY AND CONTINUITY"]))
    deck = pdf.open()
    deck.insert_pdf(source, from_page=0, to_page=3)
    fonts = {"body": "F2+0", "bold": "F3+0", "title": "F4+0", "italic": "F5+0"}
    widths = {}
    for xref, _, _, _, name, *_ in source[template_index].get_fonts(full=True):
        if name in fonts.values():
            widths[name] = [float(n) for n in re.findall(r"[-+]?\d*\.?\d+", source.xref_get_key(xref, "Widths")[1])]

    def measure(text, font, size):
        if not text.isascii():
            raise ValueError(f"New text must use the original fonts' ASCII glyphs: {text!r}")
        return sum(widths[fonts[font]][ord(c)] for c in text) * size / 1000

    def text(page, content, x, top, width, size=18, leading=None, font="body", color=INK, bottom=490):
        leading = leading or size * 1.3
        lines = []
        for para in content.split("\n"):
            line = ""
            for word in para.split():
                candidate = f"{line} {word}".strip()
                if measure(candidate, font, size) > width and line:
                    lines.append(line)
                    line = word
                else:
                    line = candidate
            lines.append(line)
        for i, line in enumerate(lines):
            baseline = top + size * 0.8 + i * leading
            if baseline + size * 0.25 > bottom or measure(line, font, size) > width + 0.1:
                raise ValueError(f"Text does not fit: {line!r}")
            page.insert_text((x, baseline), line, fontsize=size, fontname=fonts[font], color=color)
        return top + len(lines) * leading

    def erase(page, rect, color=BG):
        page.add_redact_annot(pdf.Rect(rect), fill=color)
        page.apply_redactions(images=0, graphics=0)

    def new_slide(label, title, dark=False):
        deck.insert_pdf(source, from_page=template_index, to_page=template_index)
        page = deck[-1]
        font_refs = "<< " + " ".join(f"/{name} {xref} 0 R" for xref, _, _, _, name, *_ in page.get_fonts(full=True)) + " >>"
        page.add_redact_annot(page.rect, fill=DARK if dark else BG)
        page.apply_redactions(images=0, graphics=2)
        deck.xref_set_key(page.xref, "Resources/Font", font_refs)
        fg, sub = (CREAM, MINT) if dark else (INK, MUTED)
        text(page, label, 58, 51, 844, 11.5, font="bold", color=sub)
        text(page, title, 58, 85, 844, 39, font="title", color=fg)
        text(page, "Kin / India Runs on Voice", 58, 506, 600, 10, color=sub, bottom=522)
        text(page, f"{len(deck):02}", 890, 508, 24, 10, color=sub, bottom=522)
        return page

    # Qualify the illustrative total without changing the conversation or its layout.
    page = deck[2]
    erase(page, (55, 402, 905, 458))
    text(page, "Kin compares matching baskets and asks before changing items or quantities.\nThe live-data demo uses real product prices with estimated delivery fees.",
         58, 407, 844, 19, leading=26, font="bold")

    page = new_slide("IMPLEMENTED TODAY", "From spoken list to reviewed basket")
    features = [
        ("Voice shopping", "Hindi, English and Hinglish; one question at a time. Type or use answer buttons, repeat, slow down, undo and resume saved lists."),
        ("Live store data", "Real Swiggy Instamart and Zepto products, prices and stock. Compare matching brands and packs, with a clear choice whenever quantities change."),
        ("Family approval", "A working approval inbox and per-order spending limit. Approve an exact basket; refresh the quote before the parent confirms."),
        ("Real cart review", "A connected Swiggy cart with an itemised bill, checked against the agreed basket and ready for review. Available in the operator pilot."),
    ]
    for i, (label, detail) in enumerate(features):
        y = 164 + 70 * i
        page.draw_line((58, y - 10), (902, y - 10), color=RULE, width=0.7)
        text(page, label, 58, y, 178, 19, font="bold")
        text(page, detail, 254, y, 648, 17, leading=22)
    text(page, "Live catalogue data, a working family approval flow and a complete browser demo. Public-demo checkout is simulated.",
         58, 466, 844, 12, color=MUTED)

    def dependency_slide(title, rows, note):
        p = new_slide("TECHNOLOGY AND CONTINUITY", title)
        for x, label in [(58, "LAYER"), (228, "WHAT POWERS KIN"), (590, "CONTINUITY AND COST CONTROL")]:
            text(p, label, x, 144, 312 if x != 58 else 150, 11.5, font="bold", color=MUTED)
        for i, (label, implemented, fallback) in enumerate(rows):
            y = 179 + i * 93
            p.draw_line((58, y - 13), (902, y - 13), color=RULE, width=0.7)
            text(p, label, 58, y, 150, 16, font="bold")
            text(p, implemented, 228, y, 326, 15, leading=19)
            text(p, fallback, 590, y, 312, 15, leading=19)
        text(p, note, 58, 470, 844, 12, color=MUTED)

    dependency_slide("Voice, understanding and phone calls", [
        ("Speech", "Groq Whisper recognises phone speech; the browser uses speech recognition. Self-hosted Fish Audio Drama 3 gives Kin a consistent speaking voice.",
         "Self-hosted speech gives us control over voice delivery. Piper provides backup browser speech; typing and answer buttons offer another way to shop."),
        ("Understanding", "Qwen on Groq turns Hindi, English and Hinglish requests into basket updates. Kin's own rules check budgets, approvals and confirmation.",
         "Simple replies use lightweight rules, reducing paid model calls. These rules also support common shopping steps when the model is unavailable."),
        ("Phone access", "Exotel connects the phone experience. A 'Call me' option starts the conversation, with simple controls to repeat, slow down or end.",
         "Short sessions and usage limits control call costs. If phone service is interrupted, the same shopping flow is available in the browser."),
    ], "The parent uses familiar speech and simple choices, with the same basket and spending rules across browser and phone.")

    dependency_slide("Retailers, accounts and a running app", [
        ("Groceries", "Swiggy Instamart and Zepto supply live products, prices and stock through official MCP connections. The operator pilot also prepares a real Swiggy cart.",
         "Cached searches and lookup limits manage usage. Kin offers responding stores, preserves the list during interruptions and refreshes the basket before review."),
        ("App and state", "Next.js and PostgreSQL run in Docker, with background tasks keeping shopping progress up to date. Cloudflare provides secure public access.",
         "Saved lists let shoppers resume after a disconnect. Background tasks recover interrupted work. Pilot planning will track hosting cost per shopping session."),
        ("Sign-in and access", "Clerk provides sign-in and a private household space. Store connections are encrypted, and account controls stay with the operator.",
         "Usage limits keep the demo manageable. Saved lists stay in Kin's database during a sign-in outage; pilot size can be adjusted as service costs change."),
    ], "Live catalogue and real-cart review are connected today. Demo totals include estimated delivery fees; public checkout is simulated.")

    page = new_slide("BASKET REVIEW", "The shopper makes the final decision", dark=True)
    text(page, "FAMILY APPROVAL IS IMPLEMENTED", 58, 156, 400, 11.5, font="bold", color=MINT)
    text(page, "Family sets a per-order limit and approves or declines an exact basket in the inbox. Above the limit, Kin offers to reduce the basket or ask family.",
         58, 189, 395, 21, leading=28, color=CREAM)
    text(page, "Approval stays tied to the current basket and spending limit. The parent keeps control of the budget and the final decision.",
         58, 350, 395, 18, leading=24, color=CREAM)
    text(page, "THE FINAL READBACK", 511, 156, 391, 11.5, font="bold", color=MINT)
    text(page, '"One atta, one milk, one tea. Rs 287 to Home in about 25 minutes. Shall I place the demo order?"',
         511, 189, 391, 23, leading=31, font="italic", color=CREAM)
    text(page, 'The parent confirms the exact basket after hearing the total. Kin reads back any changes so the choice stays clear.',
         511, 334, 391, 18, leading=24, color=CREAM)
    text(page, "Family approval supports the shopper's decision. Every basket ends with a clear readback and an explicit choice.",
         58, 464, 844, 12, color=MINT)

    deck.insert_pdf(source, from_page=launch_index, to_page=launch_index)
    page = deck[-1]
    erase(page, (55, 81, 905, 128))
    text(page, "Pilot plan: the first 20 households", 58, 85, 844, 39, font="title")
    # Keep expansion dependent on testing actual Lucknow serviceability, not an already completed operator check.
    erase(page, (414, 368, 905, 443))
    text(page, "Ask pilot households to refer other families. Use their feedback to improve the experience, then expand into nearby serviceable areas.",
         418, 372, 484, 19, leading=24)
    erase(page, (885, 503, 906, 521))
    text(page, f"{len(deck):02}", 890, 508, 24, 10, color=MUTED, bottom=522)

    # Refresh bookmarks and preserve original attribution and metadata.
    deck.set_metadata({**source.metadata, "subject": "India Runs on Voice - Round 2; implementation update 30 November 2026", "modDate": pdf.get_pdf_now()})
    deck.set_toc([[1, title, number] for number, title in enumerate([
        "Kin - Grocery shopping by voice", "The problem", "The solution", "Who it is for",
        "Implemented today", "Voice, AI and phone dependencies", "Retailer and infrastructure dependencies",
        "Basket review and family approval", "Launch plan",
    ], 1)])
    deck.set_page_labels([{"startpage": 0, "prefix": "", "style": "D", "firstpagenum": 1}])
    result = deck.tobytes(garbage=4, deflate=True)
    deck.close()
    source.close()
    output_path.write_bytes(result)
    print(f"Updated {output_path} (9 slides, selectable text)")


if __name__ == "__main__":
    main()
