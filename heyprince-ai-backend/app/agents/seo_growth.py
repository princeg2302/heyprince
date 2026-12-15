import json
import logging
from typing import Any, Dict, Optional

from app.agents.base import BaseAgent
from app.llm.router import route_llm_request
from app.llm.sanitizer import sanitize_ai_output

logger = logging.getLogger(__name__)


class SeoGrowthAgent(BaseAgent):
    """Produces SEO strategy hypotheses without pretending to have search-volume data."""

    def __init__(self):
        super().__init__(agent_id="seo_growth", name="SEO & Organic Growth Agent")

    async def execute(
        self,
        trigger: str = "scheduled",
        payload: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        payload = payload or {}
        focus = str(payload.get("focus") or "HeyPrince services, published insights, and target customers")[:500]
        logger.info("[%s] Running evidence-labelled SEO opportunity analysis", self.name)

        prompt = f"""
You are a technical SEO strategist for HeyPrince (https://heyprince.in).
Generate exactly 3 specific keyword opportunity HYPOTHESES relevant to this focus:
{focus}

Important evidence rules:
- You have not queried Google Search Console, Keyword Planner, Ahrefs, Semrush, or live SERPs.
- Do NOT invent search volume, CPC, ranking position, backlink counts, or measured keyword difficulty.
- Set evidence_type to "strategic_hypothesis" for every opportunity.
- Use difficulty_estimate only as a qualitative hypothesis and explain its uncertainty.
- Recommend validation steps before any publishing or prioritization decision.

Return ONLY valid JSON:
{{
  "opportunities": [
    {{
      "keyword": "string",
      "search_intent": "informational | commercial | transactional",
      "difficulty_estimate": "low | medium | high | unknown",
      "proposed_title": "string",
      "rationale": "string",
      "evidence_type": "strategic_hypothesis",
      "validation_needed": "specific check in Search Console or a keyword research tool"
    }}
  ],
  "internal_linking_recommendation": "actionable recommendation; do not invent existing URLs",
  "summary": "clearly state these are unvalidated hypotheses"
}}
Do not use em-dashes.
"""

        res = await route_llm_request(
            system_prompt=(
                "You are a careful Technical SEO Director. Never claim measurements or live research "
                "that were not performed. Return ONLY valid JSON."
            ),
            user_prompt=prompt,
            temperature=0.3,
        )

        raw_text = sanitize_ai_output(res.get("text", "")).strip()
        if raw_text.startswith("```json"):
            raw_text = raw_text[7:]
        elif raw_text.startswith("```"):
            raw_text = raw_text[3:]
        if raw_text.endswith("```"):
            raw_text = raw_text[:-3]

        try:
            data = json.loads(raw_text.strip())
            if not isinstance(data, dict):
                raise ValueError("SEO response must be a JSON object")
            opportunities = data.get("opportunities")
            if not isinstance(opportunities, list) or len(opportunities) != 3:
                raise ValueError("SEO response must contain exactly three opportunities")
            for item in opportunities:
                if not isinstance(item, dict) or not item.get("keyword") or not item.get("validation_needed"):
                    raise ValueError("SEO opportunity is missing required validation fields")
                item["evidence_type"] = "strategic_hypothesis"
            data["evidence_status"] = "unvalidated_hypotheses"
            data["measurement_sources_used"] = []
        except Exception as exc:
            logger.exception("[%s] Invalid SEO strategy response", self.name)
            return {
                "success": False,
                "status": "invalid_model_output",
                "opportunities": [],
                "evidence_status": "unavailable",
                "summary": f"SEO analysis was not reported as complete: {type(exc).__name__}.",
                "model_used": res.get("model_used") or res.get("model"),
                "provider": res.get("provider"),
            }

        data["success"] = True
        data["model_used"] = res.get("model_used") or res.get("model")
        data["provider"] = res.get("provider")
        data["trigger"] = trigger
        return data


seo_growth = SeoGrowthAgent()
