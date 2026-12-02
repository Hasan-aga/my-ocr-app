import contextlib
import json
import tempfile
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest

from app.config import Settings
from app.engines.base import EngineError
from app.engines.paddle import parse_result
from app.engines.qwen import (
    QwenEngine,
    estimate_cost_usd,
    parse_categories,
    parse_qwen_content,
)
from app.engines.qwen_catalog import QwenCatalogEntry
from app.engines.registry import create_registry
from app.schemas import ReportCategories


def _make_engine(handler, *, model_id: str = "qwen3.5-ocr") -> QwenEngine:
    transport = httpx.MockTransport(handler)
    return QwenEngine(
        model_id,
        api_key="test-key-1234567890",
        base_url="https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        transport=transport,
    )


@contextlib.contextmanager
def _temp_image() -> Iterator[Path]:
    handle = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
    path = Path(handle.name)
    handle.write(b"fake-png-bytes")
    handle.close()
    try:
        yield path
    finally:
        path.unlink(missing_ok=True)


def test_engine_parses_json_lines_and_usage() -> None:
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "```json\n"
                            '[{"text": "Hello there", "box": [1, 2, 3, 4]},'
                            ' {"text": "Line two"}]'
                            "\n```"
                        }
                    }
                ],
                "usage": {"prompt_tokens": 1500, "completion_tokens": 30, "total_tokens": 1530},
            },
        )

    engine = _make_engine(handler)
    try:
        with _temp_image() as image_path:
            result = engine.recognize(image_path)
    finally:
        engine.close()

    assert [line.text for line in result.lines] == ["Hello there", "Line two"]
    assert result.lines[0].box == [1.0, 2.0, 3.0, 4.0]
    assert result.lines[1].box is None
    assert result.usage is not None
    assert result.usage.input_tokens == 1500
    assert result.usage.output_tokens == 30
    assert result.usage.estimated_cost_usd is None

    body = calls[0]
    assert body["model"] == "qwen3.5-ocr"
    content = body["messages"][0]["content"]
    assert content[0]["type"] == "text"
    assert content[1]["type"] == "image_url"
    assert content[1]["image_url"]["url"].startswith("data:image/png;base64,")


def test_engine_raises_on_api_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401,
            json={"error": {"message": "invalid api key"}},
            request=request,
        )

    engine = _make_engine(handler)
    try:
        with _temp_image() as image_path:
            with pytest.raises(EngineError):
                engine.recognize(image_path)
    finally:
        engine.close()


def test_engine_retries_on_429_then_succeeds() -> None:
    attempts = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["count"] += 1
        if attempts["count"] == 1:
            return httpx.Response(429, json={"error": "rate limit"})
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": '[{"text": "ok"}]'}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 2},
            },
        )

    engine = _make_engine(handler)
    try:
        with _temp_image() as image_path:
            result = engine.recognize(image_path)
    finally:
        engine.close()

    assert [line.text for line in result.lines] == ["ok"]
    assert attempts["count"] == 2


def test_parse_json_array_plain() -> None:
    lines = parse_qwen_content('[{"text": "alpha"}, {"text": "beta", "box": [0, 0, 10, 10]}]')
    assert [line.text for line in lines] == ["alpha", "beta"]
    assert lines[1].box == [0.0, 0.0, 10.0, 10.0]


def test_parse_empty_array_returns_no_lines() -> None:
    assert parse_qwen_content("[]") == []


def test_parse_falls_back_to_plain_text() -> None:
    lines = parse_qwen_content("This is the entire note text.")
    assert len(lines) == 1
    assert lines[0].text == "This is the entire note text."
    assert lines[0].box is None


def test_parse_content_parts_list() -> None:
    content = [{"type": "text", "text": '[{"text": "from parts"}]'}]
    lines = parse_qwen_content(content)
    assert [line.text for line in lines] == ["from parts"]


def test_parses_empty_content() -> None:
    assert parse_qwen_content("") == []
    assert parse_qwen_content(None) == []


def test_estimate_cost_usd() -> None:
    entry = QwenCatalogEntry(label="test", input_usd_per_1m=0.1, output_usd_per_1m=0.5)
    assert estimate_cost_usd(entry, 1_000_000, 2_000_000) == pytest.approx(1.1)
    unknown = QwenCatalogEntry(label="test", input_usd_per_1m=None, output_usd_per_1m=None)
    assert estimate_cost_usd(unknown, 1, 1) is None


def test_paddle_parse_result_smoke() -> None:
    lines = parse_result({"rec_texts": ["x"], "rec_scores": [0.9], "rec_boxes": [[0, 0, 1, 1]]})
    assert lines[0].text == "x"


def test_create_registry_with_qwen_models() -> None:
    settings = Settings(
        api_key="test-key-1234567890",
        warmup=False,
        enable_paddle=False,
        qwen_api_key="sk-1234567890abcdef",
        qwen_models="qwen3.5-ocr,qwen-custom",
        default_model="qwen3.5-ocr",
    )
    registry = create_registry(settings)
    try:
        assert registry.ids() == ["qwen3.5-ocr", "qwen-custom"]
        assert registry.default_id == "qwen3.5-ocr"
        catalog = {entry.id: entry for entry in registry.catalog()}
        assert catalog["qwen3.5-ocr"].provider == "qwen"
        assert catalog["qwen-custom"].label is None
        assert catalog["qwen-custom"].pricing is not None
        assert catalog["qwen-custom"].pricing.input_usd_per_1m is None
    finally:
        registry.close()


def test_create_registry_fails_without_engines() -> None:
    settings = Settings(
        api_key="test-key-1234567890",
        warmup=False,
        enable_paddle=False,
        qwen_api_key=None,
    )
    with pytest.raises(EngineError):
        create_registry(settings)


def test_create_registry_discovers_models_from_provider() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/compatible-mode/v1/models"
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "qwen3.7-plus"},
                    {"id": "gpt-noise"},
                    {"id": "qwen-vl-ocr-2025-11-20"},
                    {"id": "qwen3-vl-plus"},
                ]
            },
        )

    settings = Settings(
        api_key="test-key-1234567890",
        warmup=False,
        enable_paddle=False,
        qwen_api_key="sk-1234567890abcdef",
        qwen_models="",
    )
    registry = create_registry(settings, qwen_transport=httpx.MockTransport(handler))
    try:
        assert registry.default_id == "qwen-vl-ocr-2025-11-20"
        assert registry.ids() == [
            "qwen-vl-ocr-2025-11-20",
            "qwen3-vl-plus",
            "qwen3.7-plus",
            "gpt-noise",
        ]
        catalog = {entry.id: entry for entry in registry.catalog()}
        assert catalog["qwen-vl-ocr-2025-11-20"].provider == "qwen"
        assert catalog["qwen-vl-ocr-2025-11-20"].label == "Qwen-VL OCR"
        assert catalog["gpt-noise"].provider == "qwen"
        assert catalog["gpt-noise"].label is None
        engine = registry.get("qwen-vl-ocr-2025-11-20")
        assert engine.provider == "qwen"
    finally:
        registry.close()


def test_create_registry_builds_unlisted_models_lazily() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"data": [{"id": "qwen3.7-plus"}]})

    discovered = {
        "api_key": "sk-1234567890abcdef",
    }
    settings = Settings(
        api_key="test-key-1234567890",
        warmup=False,
        enable_paddle=False,
        qwen_api_key=discovered["api_key"],
        qwen_models="",
    )
    registry = create_registry(settings, qwen_transport=httpx.MockTransport(handler))
    try:
        assert registry.ids() == ["qwen3.7-plus"]
        assert registry.get("brand-new-model-id").id == "brand-new-model-id"
    finally:
        registry.close()


def test_create_registry_tolerates_discovery_failure() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": "boom"})

    settings = Settings(
        api_key="test-key-1234567890",
        warmup=False,
        enable_paddle=True,
        qwen_api_key="sk-1234567890abcdef",
        qwen_models="",
    )
    registry = create_registry(settings, qwen_transport=httpx.MockTransport(handler))
    try:
        assert registry.ids() == ["paddle"]
        assert registry.default_id == "paddle"
    finally:
        registry.close()


def test_engine_categorizes_text() -> None:
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "patient_name": "Ada Lovelace",
                                    "title": "Bacterial conjunctivitis",
                                    "diagnosis": "Conjunctivitis",
                                    "notes": None,
                                }
                            )
                        }
                    }
                ],
                "usage": {"prompt_tokens": 900, "completion_tokens": 25},
            },
        )

    engine = _make_engine(handler)
    try:
        categories = engine.categorize("Ada Lovelace presented with conjunctivitis.")
    finally:
        engine.close()

    assert categories is not None
    assert categories.patient_name == "Ada Lovelace"
    assert categories.title == "Bacterial conjunctivitis"
    assert categories.diagnosis == "Conjunctivitis"
    assert categories.notes is None

    body = calls[0]
    assert body["model"] == "qwen3.5-ocr"
    texts = [
        part["text"]
        for part in body["messages"][0]["content"]
        if part.get("type") == "text"
    ]
    assert any("patient_name" in text for text in texts)
    assert any("Ada Lovelace presented with conjunctivitis." in text for text in texts)


def test_engine_categorize_returns_none_when_unparseable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "Sorry, I can't help with that."}}]},
        )

    engine = _make_engine(handler)
    try:
        assert engine.categorize("some report text") is None
    finally:
        engine.close()


def test_engine_categorize_raises_on_api_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401,
            json={"error": {"message": "invalid api key"}},
            request=request,
        )

    engine = _make_engine(handler)
    try:
        with pytest.raises(EngineError):
            engine.categorize("some report text")
    finally:
        engine.close()


def test_parse_categories_full_object() -> None:
    categories = parse_categories(
        '{"patient_name": "Ada", "title": "T", "diagnosis": "D", "notes": "N"}'
    )
    assert categories is not None
    assert categories == ReportCategories(patient_name="Ada", title="T", diagnosis="D", notes="N")


def test_parse_categories_partial_and_nulls() -> None:
    categories = parse_categories('{"diagnosis": "Influenza"}')
    assert categories is not None
    assert categories.patient_name is None
    assert categories.title is None
    assert categories.diagnosis == "Influenza"
    assert categories.notes is None


def test_parse_categories_ignores_non_string_values() -> None:
    categories = parse_categories('{"patient_name": 42, "title": " ok "}')
    assert categories is not None
    assert categories.patient_name is None
    assert categories.title == "ok"


def test_parse_categories_strips_fences_and_prose() -> None:
    categories = parse_categories('```json\n{"title": "Report title"}\n```')
    assert categories is not None
    assert categories.title == "Report title"


def test_parse_categories_returns_none_without_object() -> None:
    assert parse_categories("no json here") is None
    assert parse_categories("") is None
    assert parse_categories(None) is None