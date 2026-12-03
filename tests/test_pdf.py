import io

import pypdfium2 as pdfium
from fastapi.testclient import TestClient

from app.pdf_template import build_pdf
from app.schemas import ReportCategories

AUTH = {"Authorization": "Bearer test-key-1234567890"}


def _page_count(payload: bytes) -> int:
    document = pdfium.PdfDocument(io.BytesIO(payload))
    try:
        return len(document)
    finally:
        document.close()


def _ink(payload: bytes, box_pt: tuple[float, float, float, float], scale: float = 2.0) -> int:
    """Count dark pixels inside a point-space box (origin bottom-left) of page 1."""
    document = pdfium.PdfDocument(io.BytesIO(payload))
    try:
        page = document[0]
        width_pt, height_pt = page.get_size()
        image = page.render(scale=scale).to_pil().convert("L")
    finally:
        document.close()
    x0, y0, x1, y1 = box_pt
    crop = image.crop(
        (
            round(x0 * scale),
            round((height_pt - y1) * scale),
            round(x1 * scale),
            round((height_pt - y0) * scale),
        )
    )
    return sum(crop.histogram()[:128])


def test_pdf_requires_token(client: TestClient) -> None:
    response = client.post("/pdf", json={"text": "hello"})
    assert response.status_code == 401


def test_pdf_returns_document(client: TestClient) -> None:
    response = client.post("/pdf", json={"text": "شكراً لزيارتكم"}, headers=AUTH)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/pdf")
    assert response.headers["content-disposition"].startswith("inline")
    assert response.content.startswith(b"%PDF")
    assert _page_count(response.content) == 1


def test_pdf_blank_request_still_works(client: TestClient) -> None:
    response = client.post("/pdf", json={}, headers=AUTH)
    assert response.status_code == 200
    assert _page_count(response.content) == 1


def test_pdf_rejects_oversized_text(client: TestClient) -> None:
    response = client.post("/pdf", json={"text": "x" * 50_001}, headers=AUTH)
    assert response.status_code == 422


def test_pdf_attaches_pages_when_text_overflows(client: TestClient) -> None:
    response = client.post(
        "/pdf",
        json={"text": " ".join(f"كلمة{i}" for i in range(800))},
        headers=AUTH,
    )
    assert response.status_code == 200
    assert _page_count(response.content) > 1


def test_patient_name_is_drawn_next_to_its_label() -> None:
    blank = build_pdf(date_value="2026-01-01")
    filled = build_pdf(
        categories=ReportCategories(patient_name="جزائر جاسم محمد"),
        date_value="2026-01-01",
    )
    # Space between "Dear doctor:" and the اسم المريضة: label.
    name_box = (140, 604, 480, 617)
    # Space left of the التاريخ: label.
    date_box = (140, 589, 502, 602)
    assert _ink(blank, name_box) == 0
    assert _ink(filled, name_box) > 0
    assert _ink(blank, date_box) > 0  # the date defaults to today


def test_categories_replace_the_raw_text() -> None:
    categorized = build_pdf(
        categories=ReportCategories(diagnosis="التهاب حاد"),
        date_value="2026-01-01",
    )
    english = build_pdf(text="hello world", date_value="2026-01-01")
    right_edge = (420, 560, 537, 580)
    left_edge = (58, 560, 180, 580)
    # Arabic body lines are flush right; the raw English text is flush left.
    assert _ink(categorized, right_edge) > 0
    assert _ink(categorized, left_edge) == 0
    assert _ink(english, left_edge) > 0
    assert _ink(english, right_edge) == 0


def test_long_unbroken_text_is_split_across_pages() -> None:
    payload = build_pdf(text="م" * 5_000, date_value="2026-01-01")
    assert _page_count(payload) > 1
