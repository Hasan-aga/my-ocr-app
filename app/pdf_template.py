"""Fill the clinic letterhead template with extracted report text.

The template page is rasterised with pypdfium2 and the text is drawn with
Pillow, which uses raqm/HarfBuzz so Arabic shapes and reorders correctly.
Pages are written out as bilevel CCITT images: lossless and small.
"""

from __future__ import annotations

import io
from datetime import date
from pathlib import Path

import pypdfium2 as pdfium
from PIL import Image, ImageDraw, ImageFont, features

from app.schemas import ReportCategories

TEMPLATE_PATH = Path(__file__).resolve().parent / "template.pdf"

FONT_CANDIDATES = (
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    Path(__file__).resolve().parent / "fonts" / "DejaVuSans.ttf",
)

# Layout in PDF points (origin bottom-left), measured from the template.
SCALE = 3.0  # rasterisation factor: 72pt -> 216px (216 DPI)
MARGIN_PT = 58.0  # left/right body margin, matching the rules
BODY_TOP_BASELINE_PT = 568.0  # first body line, below the rule under the date row
BODY_BOTTOM_BASELINE_PT = 70.0  # last body line, above "Dr. Jazaer."
LINE_HEIGHT_PT = 16.0
BODY_SIZE_PT = 11.0
VALUE_SIZE_PT = 11.0
NAME_RIGHT_PT = 480.0  # patient name value, left of the اسم المريضة: label
NAME_BASELINE_PT = 606.0
DATE_RIGHT_PT = 503.0  # date value, left of the التاريخ: label
DATE_BASELINE_PT = 593.0
VALUE_MAX_WIDTH_PT = 340.0  # keep values clear of "Dear doctor:"

_ARABIC_RANGES = (
    ("\u0600", "\u06ff"),  # Arabic
    ("\u0750", "\u077f"),  # Arabic Supplement
    ("\ufb50", "\ufdff"),  # Arabic Presentation Forms-A
    ("\ufe70", "\ufeff"),  # Arabic Presentation Forms-B
)


class PdfTemplateError(RuntimeError):
    """Raised when the template or the tooling needed to fill it is missing."""


def _direction(text: str) -> str:
    for char in text:
        for low, high in _ARABIC_RANGES:
            if low <= char <= high:
                return "rtl"
    return "ltr"


def _width(font: ImageFont.FreeTypeFont, text: str) -> float:
    direction = _direction(text)
    return font.getlength(text, direction=direction, language="ar" if direction == "rtl" else None)


def _load_font(size_pt: float) -> ImageFont.FreeTypeFont:
    size_px = max(1, round(size_pt * SCALE))
    for path in FONT_CANDIDATES:
        if path.is_file():
            return ImageFont.truetype(str(path), size=size_px)
    raise PdfTemplateError(
        "No Arabic-capable font found; install fonts-dejavu-core or add app/fonts/DejaVuSans.ttf"
    )


def _split_word(word: str, font: ImageFont.FreeTypeFont, max_width: float) -> list[str]:
    """Split a word that is wider than one line into pieces."""
    parts: list[str] = []
    current = ""
    for char in word:
        if current and _width(font, current + char) > max_width:
            parts.append(current)
            current = char
        else:
            current += char
    if current:
        parts.append(current)
    return parts


def _wrap(text: str, font: ImageFont.FreeTypeFont, max_width: float) -> list[str]:
    """Greedy word wrap; over-long words are split on characters."""
    lines: list[str] = []
    for paragraph in text.split("\n"):
        words = paragraph.split()
        if not words:
            lines.append("")
            continue
        current = ""
        for word in words:
            if _width(font, word) > max_width:
                pieces = _split_word(word, font, max_width)
            else:
                pieces = [word]
            for index, piece in enumerate(pieces):
                # Continuation pieces of a split word join without a space.
                separator = "" if index or not current else " "
                candidate = current + separator + piece
                if current and _width(font, candidate) > max_width:
                    lines.append(current)
                    current = piece
                else:
                    current = candidate
        lines.append(current)
    return lines


def _truncate(text: str, font: ImageFont.FreeTypeFont, max_width: float) -> str:
    if _width(font, text) <= max_width:
        return text
    trimmed = text
    while trimmed and _width(font, trimmed + "\u2026") > max_width:
        trimmed = trimmed[:-1]
    return trimmed + "\u2026" if trimmed else ""


def _render_template() -> Image.Image:
    if not TEMPLATE_PATH.is_file():
        raise PdfTemplateError(f"Template not found: {TEMPLATE_PATH}")
    try:
        document = pdfium.PdfDocument(str(TEMPLATE_PATH))
    except Exception as exc:
        raise PdfTemplateError(f"Cannot open template: {exc}") from exc
    try:
        return document[0].render(scale=SCALE).to_pil().convert("RGB")
    except Exception as exc:
        raise PdfTemplateError(f"Cannot render template: {exc}") from exc
    finally:
        document.close()


def _draw_value(
    draw: ImageDraw.ImageDraw,
    font: ImageFont.FreeTypeFont,
    text: str,
    *,
    right_pt: float,
    baseline_pt: float,
    page_height_px: float,
) -> None:
    """Draw a single-line field value flush against its template label."""
    text = " ".join(text.split())
    if not text:
        return
    text = _truncate(text, font, VALUE_MAX_WIDTH_PT * SCALE)
    direction = _direction(text)
    draw.text(
        (right_pt * SCALE, (page_height_px / SCALE - baseline_pt) * SCALE),
        text,
        font=font,
        fill="black",
        anchor="rb",
        direction=direction,
        language="ar" if direction == "rtl" else None,
    )


def _draw_body(
    draw: ImageDraw.ImageDraw,
    font: ImageFont.FreeTypeFont,
    lines: list[str],
    page_width_px: int,
    page_height_px: int,
) -> None:
    x_left = MARGIN_PT * SCALE
    x_right = page_width_px - MARGIN_PT * SCALE
    y = (page_height_px / SCALE - BODY_TOP_BASELINE_PT) * SCALE
    step = LINE_HEIGHT_PT * SCALE
    for line in lines:
        if line:
            if _direction(line) == "rtl":
                draw.text(
                    (x_right, y),
                    line,
                    font=font,
                    fill="black",
                    anchor="rb",
                    direction="rtl",
                    language="ar",
                )
            else:
                draw.text((x_left, y), line, font=font, fill="black", anchor="lb", direction="ltr")
        y += step


def _body_text(text: str, categories: ReportCategories | None) -> str:
    parts: list[str] = []
    if categories is not None:
        for part in (categories.diagnosis, categories.notes):
            if part and part.strip():
                parts.append(part.strip())
    if parts:
        return "\n\n".join(parts)
    return text.strip()


def build_pdf(
    text: str = "",
    categories: ReportCategories | None = None,
    date_value: str | None = None,
) -> bytes:
    """Render the template filled with ``text``/``categories`` as PDF bytes.

    The first page also gets the patient name and the date next to their
    labels. When the body does not fit on one page, extra letterhead pages
    are attached until every line is placed.
    """
    if not features.check("raqm"):
        raise PdfTemplateError(
            "Pillow's raqm text shaping is unavailable, so Arabic would render "
            "broken; on Debian/Ubuntu install libfribidi0 and Pillow wheels"
        )

    body_font = _load_font(BODY_SIZE_PT)
    value_font = _load_font(VALUE_SIZE_PT)

    base = _render_template()
    page_width_px, page_height_px = base.size
    max_line_px = page_width_px - 2 * MARGIN_PT * SCALE

    lines = _wrap(_body_text(text, categories), body_font, max_line_px)
    per_page = int((BODY_TOP_BASELINE_PT - BODY_BOTTOM_BASELINE_PT) / LINE_HEIGHT_PT) + 1
    chunks = [lines[i : i + per_page] for i in range(0, len(lines), per_page)] or [[]]

    pages: list[Image.Image] = []
    for index, chunk in enumerate(chunks):
        page = base.copy()
        draw = ImageDraw.Draw(page)
        if index == 0:
            patient_name = (categories.patient_name or "") if categories else ""
            _draw_value(
                draw,
                value_font,
                patient_name,
                right_pt=NAME_RIGHT_PT,
                baseline_pt=NAME_BASELINE_PT,
                page_height_px=page_height_px,
            )
            _draw_value(
                draw,
                value_font,
                date_value or date.today().isoformat(),
                right_pt=DATE_RIGHT_PT,
                baseline_pt=DATE_BASELINE_PT,
                page_height_px=page_height_px,
            )
        _draw_body(draw, body_font, chunk, page_width_px, page_height_px)
        # Bilevel keeps the file small and lossless; text is the only content.
        pages.append(page.convert("1", dither=Image.Dither.NONE))

    buffer = io.BytesIO()
    pages[0].save(
        buffer,
        format="PDF",
        save_all=True,
        append_images=pages[1:],
        resolution=SCALE * 72,
    )
    return buffer.getvalue()
