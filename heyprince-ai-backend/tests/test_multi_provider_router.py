import os
import sys
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

# Add heyprince-ai-backend to path
current_dir = os.path.dirname(os.path.abspath(__file__))
backend_root = os.path.dirname(current_dir)
if backend_root not in sys.path:
    sys.path.insert(0, backend_root)

from app.core.config import settings
from app.core.r2 import generate_object_key, get_public_url
from app.llm.gemini_client import GeminiClient, GeminiError
from app.llm.router import LLMRouter
from app.llm.telemetry import telemetry_tracker
from app.api.v1.news import _sanitize_error_detail
from app.pipeline.image_generator import build_dynamic_visual_prompt


class MultiProviderRouterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self._orig = {
            "GEMINI_API_KEY_1": settings.GEMINI_API_KEY_1,
            "GEMINI_API_KEY_2": settings.GEMINI_API_KEY_2,
            "GEMINI_API_KEY": settings.GEMINI_API_KEY,
            "GEMINI_PROJECT_ID_1": settings.GEMINI_PROJECT_ID_1,
            "GEMINI_PROJECT_ID_2": settings.GEMINI_PROJECT_ID_2,
            "OPENAI_API_KEY": settings.OPENAI_API_KEY,
        }
        settings.GEMINI_API_KEY_1 = "AIzaSy_mock_key_primary"
        settings.GEMINI_API_KEY_2 = "AIzaSy_mock_key_backup"
        settings.GEMINI_API_KEY = None
        settings.GEMINI_PROJECT_ID_1 = None
        settings.GEMINI_PROJECT_ID_2 = None
        settings.OPENAI_API_KEY = "sk-mock-openai-key"

    def tearDown(self):
        for key, value in self._orig.items():
            setattr(settings, key, value)

    async def test_gemini_primary_success(self):
        router = LLMRouter()
        with patch("app.llm.router.gemini_client.generate", new_callable=AsyncMock) as mock_gemini:
            mock_gemini.return_value = {
                "text": "Gemini primary response text: verified analysis.",
                "provider": "gemini",
                "model": "gemini-2.5-flash",
                "usage": {"prompt_tokens": 12, "completion_tokens": 18, "total_tokens": 30},
            }
            result = await router.generate(prompt="Analyze market trends")
            self.assertEqual(result["provider"], "gemini")
            self.assertIn("Gemini primary", result["text"])
            self.assertEqual(mock_gemini.call_count, 1)

    async def test_primary_quota_falls_back_to_backup_and_models(self):
        router = LLMRouter()
        with patch("app.llm.router.gemini_client.generate", new_callable=AsyncMock) as mock_gemini:
            mock_gemini.side_effect = [
                GeminiError("quota reached", status_code=429, category="quota_exhausted"),
                {
                    "text": "Gemini primary alternate model recovered.",
                    "provider": "gemini",
                    "model": "gemini-2.5-flash",
                    "usage": {"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20},
                },
            ]
            result = await router.generate(prompt="Research organic keywords")
            self.assertEqual(result["provider"], "gemini")
            self.assertEqual(mock_gemini.call_count, 2)
            self.assertEqual(mock_gemini.call_args_list[0].kwargs["api_key_override"], "AIzaSy_mock_key_primary")
            self.assertEqual(mock_gemini.call_args_list[1].kwargs["api_key_override"], "AIzaSy_mock_key_primary")

    async def test_primary_model_not_found_and_server_error_try_next_model(self):
        router = LLMRouter()
        with patch("app.llm.router.gemini_client.generate", new_callable=AsyncMock) as mock_gemini:
            mock_gemini.side_effect = [
                GeminiError("404 model not found", status_code=404, category="model_not_found"),
                GeminiError("503 unavailable", status_code=503, category="server_error"),
                {
                    "text": "Third primary model succeeded.",
                    "provider": "gemini",
                    "model": "gemini-2.0-flash",
                    "usage": {"prompt_tokens": 5, "completion_tokens": 5, "total_tokens": 10},
                },
            ]
            result = await router.generate(prompt="Test model failover")
            self.assertEqual(result["provider"], "gemini")
            self.assertIn("Third primary model", result["text"])
            self.assertEqual(mock_gemini.call_count, 3)

    async def test_project_quota_tries_independent_backup_key(self):
        router = LLMRouter()
        settings.GEMINI_PROJECT_ID_1 = "project-alpha"
        settings.GEMINI_PROJECT_ID_2 = "project-beta"
        with patch("app.llm.router.gemini_client.generate", new_callable=AsyncMock) as mock_gemini:
            mock_gemini.side_effect = [
                GeminiError("Per-project quota exceeded", status_code=429, category="project_quota_exhausted"),
                {
                    "text": "Gemini backup project recovered.",
                    "provider": "gemini",
                    "model": "gemini-3.8-flash",
                    "usage": {"prompt_tokens": 8, "completion_tokens": 12, "total_tokens": 20},
                },
            ]
            result = await router.generate(prompt="Summarize SEO findings")
            self.assertEqual(result["provider"], "gemini")
            self.assertIn("backup project", result["text"])
            self.assertEqual(mock_gemini.call_count, 2)
            self.assertEqual(mock_gemini.call_args_list[1].kwargs["api_key_override"], "AIzaSy_mock_key_backup")

    async def test_same_project_quota_skips_backup_and_uses_openai(self):
        router = LLMRouter()
        settings.GEMINI_PROJECT_ID_1 = "same-project"
        settings.GEMINI_PROJECT_ID_2 = "same-project"
        with patch("app.llm.router.gemini_client.generate", new_callable=AsyncMock) as mock_gemini, \
             patch("app.llm.router.openai_client.generate", new_callable=AsyncMock) as mock_openai:
            mock_gemini.side_effect = GeminiError(
                "Per-project quota exceeded",
                status_code=429,
                category="project_quota_exhausted",
            )
            mock_openai.return_value = {
                "text": "OpenAI fallback response: zero downtime achieved.",
                "provider": "openai",
                "model": "gpt-4o-mini",
                "usage": {"prompt_tokens": 22, "completion_tokens": 30, "total_tokens": 52},
            }
            result = await router.generate(prompt="Summarize SEO findings")
            self.assertEqual(result["provider"], "openai")
            self.assertEqual(mock_gemini.call_count, 1)
            self.assertEqual(mock_openai.call_count, 1)

    async def test_backup_transient_error_tries_next_backup_model(self):
        router = LLMRouter()
        settings.GEMINI_API_KEY_1 = None
        with patch("app.llm.router.gemini_client.generate", new_callable=AsyncMock) as mock_gemini:
            mock_gemini.side_effect = [
                GeminiError("503 Service Unavailable", status_code=503, category="server_error"),
                {
                    "text": "Backup secondary model succeeded.",
                    "provider": "gemini",
                    "model": "gemini-2.5-flash",
                    "usage": {"prompt_tokens": 4, "completion_tokens": 6, "total_tokens": 10},
                },
            ]
            result = await router.generate(prompt="Draft proposal")
            self.assertEqual(result["provider"], "gemini")
            self.assertIn("Backup secondary model", result["text"])
            self.assertEqual(mock_gemini.call_count, 2)

    async def test_invalid_request_raises_value_error_without_backup_retry(self):
        router = LLMRouter()
        with patch("app.llm.router.gemini_client.generate", new_callable=AsyncMock) as mock_gemini:
            mock_gemini.side_effect = GeminiError(
                "400 Bad Request: Invalid Schema",
                status_code=400,
                category="invalid_request",
            )
            with self.assertRaises(ValueError):
                await router.generate(prompt="Invalid prompt")
            self.assertEqual(mock_gemini.call_count, 1)

    async def test_gemini_client_uses_header_and_classifies_404_and_per_model_429(self):
        client = GeminiClient(api_key="AIzaSy_header_only_test")

        response_404 = MagicMock()
        response_404.status_code = 404
        response_404.text = '{"error":{"message":"Model not found"}}'

        response_429 = MagicMock()
        response_429.status_code = 429
        response_429.text = (
            '{"error":{"message":"Quota exceeded for metric: '
            'generate_content_free_tier_requests, limit: 20 per day per project-per-model"}}'
        )

        mock_http = AsyncMock()
        mock_http.__aenter__.return_value = mock_http
        mock_http.__aexit__.return_value = False
        mock_http.post.side_effect = [response_404, response_429]

        with patch("app.llm.gemini_client.httpx.AsyncClient", return_value=mock_http):
            with self.assertRaises(GeminiError) as err404:
                await client.generate(prompt="hi", model="missing-model")
            self.assertEqual(err404.exception.category, "model_not_found")
            sent_url = mock_http.post.call_args_list[0].args[0]
            sent_headers = mock_http.post.call_args_list[0].kwargs["headers"]
            self.assertNotIn("key=", sent_url)
            self.assertEqual(sent_headers.get("x-goog-api-key"), "AIzaSy_header_only_test")

            with self.assertRaises(GeminiError) as err429:
                await client.generate(prompt="hi", model="gemini-2.5-flash")
            self.assertEqual(err429.exception.category, "quota_exhausted")

    def test_json_extraction_and_error_redaction_and_image_prompt_length(self):
        router = LLMRouter()
        parsed = router._extract_json_payload('```json\n{"status": "approved", "confidence": 0.98}\n```')
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed.get("status"), "approved")

        sanitized = _sanitize_error_detail(
            RuntimeError("Failed url?key=AIzaSySecret123456789012 token=abc sk-1234567890abcdef1234")
        )
        self.assertNotIn("AIzaSySecret123456789012", sanitized)
        self.assertNotIn("sk-1234567890abcdef1234", sanitized)

        huge_sections = [
            {"heading": f"{i}. Architecture Boundary {i}", "paragraphs": ["x" * 1200]}
            for i in range(1, 8)
        ]
        prompt = build_dynamic_visual_prompt(
            title="Multi-Agent AI Orchestration Systems",
            category="AI Agents",
            sections=huge_sections,
        )
        self.assertLessEqual(len(prompt), 450)

        r2_key = generate_object_key("ai-generated", "cover-art.webp")
        self.assertTrue(r2_key.startswith("ai-generated/"))
        self.assertTrue(r2_key.endswith("-cover-art.webp"))
        self.assertIn(r2_key, get_public_url(r2_key))

        metrics = telemetry_tracker.get_recent_metrics()
        self.assertIn("success_rate", metrics)
        self.assertIn("avg_latency_ms", metrics)


if __name__ == "__main__":
    unittest.main()
