import logging
from typing import Any, Dict, Optional

import httpx

from app.agents.base import BaseAgent

logger = logging.getLogger(__name__)


class WebsiteGuardianAgent(BaseAgent):
    """Checks live HTTP availability and response latency; does not claim CWV/Lighthouse scores."""

    def __init__(self):
        super().__init__(agent_id="website_guardian", name="Website Guardian Sentinel")

    async def execute(
        self,
        trigger: str = "scheduled",
        payload: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        logger.info("[%s] Starting live HTTP diagnostic sweep (trigger=%s)", self.name, trigger)

        target_urls = [
            "https://heyprince.in/",
            "https://heyprince.in/insights/",
            "https://heyprince.in/contact/",
            "https://heyprince.in/services/",
        ]

        checks = []
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
            for url in target_urls:
                try:
                    response = await client.get(
                        url,
                        headers={"User-Agent": "HeyPrince-Guardian-Agent/1.0"},
                    )
                    checks.append({
                        "url": url,
                        "status": response.status_code,
                        "healthy": 200 <= response.status_code < 400,
                        "latency_ms": int(response.elapsed.total_seconds() * 1000),
                        "content_type": response.headers.get("content-type", ""),
                        "final_url": str(response.url),
                    })
                except httpx.HTTPError as exc:
                    logger.warning("[%s] Route check failed for %s: %s", self.name, url, type(exc).__name__)
                    checks.append({
                        "url": url,
                        "status": 0,
                        "healthy": False,
                        "latency_ms": None,
                        "error": type(exc).__name__,
                    })

        healthy_count = sum(1 for item in checks if item["healthy"])
        measured_latencies = [
            item["latency_ms"] for item in checks if isinstance(item.get("latency_ms"), int)
        ]
        avg_latency = (
            int(sum(measured_latencies) / len(measured_latencies))
            if measured_latencies else None
        )
        all_healthy = bool(checks) and healthy_count == len(checks)

        if all_healthy:
            summary = (
                f"HTTP availability check passed for {healthy_count}/{len(checks)} routes "
                f"(average response latency: {avg_latency}ms)."
            )
        else:
            summary = (
                f"HTTP availability alert: {healthy_count}/{len(checks)} routes healthy. "
                "This check does not measure Core Web Vitals or Lighthouse performance."
            )

        return {
            "success": all_healthy,
            "agent": self.name,
            "trigger": trigger,
            "all_healthy": all_healthy,
            "avg_latency_ms": avg_latency,
            "latency_sample_count": len(measured_latencies),
            "routes_checked": len(checks),
            "healthy_routes": healthy_count,
            "checks": checks,
            "metrics_scope": "live_http_status_and_latency_only",
            "summary": summary,
        }


website_guardian = WebsiteGuardianAgent()
