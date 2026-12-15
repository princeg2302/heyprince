import json
import logging
import re
import uuid
from typing import Any, Dict, Optional

from app.agents.base import BaseAgent
from app.core.database import db
from app.llm.router import route_llm_request
from app.llm.sanitizer import sanitize_ai_output
from app.pipeline.content_generator import generate_daily_post
from app.pipeline.image_generator import generate_cover_image

logger = logging.getLogger(__name__)


def _parse_generated_json(raw_text: str) -> Dict[str, Any]:
    cleaned = sanitize_ai_output(raw_text or "").strip()
    if cleaned.startswith("```json"):
        cleaned = cleaned[7:]
    elif cleaned.startswith("```"):
        cleaned = cleaned[3:]
    if cleaned.endswith("```"):
        cleaned = cleaned[:-3]
    data = json.loads(cleaned.strip())
    if not isinstance(data, dict):
        raise ValueError("AI response must be a JSON object")
    return data


class ContentResearcherAgent(BaseAgent):
    def __init__(self):
        super().__init__("content_researcher", "Content & Market Intelligence Agent")

    async def execute(
        self,
        trigger: str = "manual",
        payload: Optional[Dict[str, Any]] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        payload = payload or {}
        content_type = payload.get("contentType", "service_page")
        custom_topic = payload.get("customTopic")

        logger.info(
            "[ContentResearcher] Executing for contentType=%s trigger=%s",
            content_type,
            trigger,
        )

        if content_type == "service_page":
            prompt = f"""
Create one original, commercially useful service-page proposal for HeyPrince,
a software engineering and AI automation consultancy.

Operator topic or direction: {str(custom_topic or payload.get("serviceFocus") or "Identify a differentiated service opportunity from current software and AI adoption needs")[:500]}

Do not invent customers, case studies, certifications, measured outcomes, guarantees,
or delivery capabilities that were not supplied. Frame unverified outcomes as goals,
not promises. Avoid repeating generic agency offerings. Return ONLY JSON:
{{
  "title": "specific service name",
  "tagline": "clear one-sentence value proposition without quantified guarantees",
  "category": "service category",
  "slug": "lowercase-hyphenated-slug",
  "targetAudience": "specific buyer or company profile",
  "problem": "customer problem this service addresses",
  "approach": "credible delivery approach",
  "deliverables": ["3 to 6 concrete deliverables"],
  "assumptions": ["material assumptions that require human validation"]
}}
"""
            try:
                response = await route_llm_request(
                    system_prompt=(
                        "You are a senior product strategist for a small engineering consultancy. "
                        "Be specific, commercially grounded, honest about evidence, and return valid JSON only."
                    ),
                    user_prompt=prompt,
                    temperature=0.35,
                )
                selected = _parse_generated_json(response.get("text", ""))
                required = ("title", "tagline", "category", "slug", "targetAudience", "problem", "approach")
                if any(not isinstance(selected.get(key), str) or not selected[key].strip() for key in required):
                    raise ValueError("Generated service proposal is missing required fields")
                if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", selected["slug"]):
                    selected["slug"] = re.sub(r"[^a-z0-9]+", "-", selected["title"].lower()).strip("-")[:70]
                deliverables = selected.get("deliverables")
                if not isinstance(deliverables, list) or not 3 <= len(deliverables) <= 6:
                    raise ValueError("Generated service proposal must contain 3 to 6 deliverables")
                selected["deliverables"] = [str(item).strip() for item in deliverables if str(item).strip()]
                if len(selected["deliverables"]) < 3:
                    raise ValueError("Generated service proposal has fewer than 3 valid deliverables")
                assumptions = selected.get("assumptions", [])
                selected["assumptions"] = assumptions if isinstance(assumptions, list) else []
                selected["generation"] = {
                    "provider": response.get("provider"),
                    "model": response.get("model_used") or response.get("model"),
                    "trigger": trigger,
                    "evidenceStatus": "strategy_hypothesis_requires_human_validation",
                }
            except Exception as exc:
                logger.exception("[ContentResearcher] Service proposal generation failed")
                return {
                    "success": False,
                    "draftId": None,
                    "status": "generation_failed",
                    "summary": f"Service proposal was not created: {type(exc).__name__}.",
                }

            draft_id = f"draft_{int(uuid.uuid4().int % 100000000)}"
            try:
                await db.execute(
                    """
                    INSERT INTO chief_content_drafts
                    (id, agent_id, draft_type, title, excerpt, content, metadata, status, created_at, updated_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending_approval', NOW(), NOW());
                    """,
                    draft_id,
                    self.agent_id,
                    "service_page",
                    f"Service Proposal: {selected['title']}",
                    selected["tagline"],
                    json.dumps(selected),
                    json.dumps(selected),
                )
            except Exception:
                logger.exception("[ContentResearcher] Could not persist service proposal draft %s", draft_id)
                return {
                    "success": False,
                    "draftId": None,
                    "title": selected["title"],
                    "summary": "Service proposal was generated but could not be saved for approval.",
                }

            return {
                "success": True,
                "draftId": draft_id,
                "title": selected["title"],
                "summary": f"Prepared an AI-generated service proposal for human validation: '{selected['title']}'.",
                "evidenceStatus": "strategy_hypothesis_requires_human_validation",
            }

        article = await generate_daily_post([], custom_topic=custom_topic)
        if not article.get("title") or not article.get("sections"):
            return {
                "success": False,
                "draftId": None,
                "status": "incomplete_generation",
                "summary": "Article generation returned incomplete content; no draft was saved.",
            }

        cover = await generate_cover_image(
            article["title"],
            article.get("categoryName", "Tech"),
            excerpt=article.get("excerpt"),
            sections=article.get("sections") or [],
        )
        cover_url = cover.get("url")
        if not cover_url or not str(cover_url).startswith(("https://", "http://")):
            return {
                "success": False,
                "draftId": None,
                "status": "cover_generation_failed",
                "title": article["title"],
                "summary": "Article was generated but no valid cover image was produced; no draft was saved.",
            }
        article["coverImage"] = cover_url

        draft_id = f"draft_{int(uuid.uuid4().int % 100000000)}"
        try:
            await db.execute(
                """
                INSERT INTO chief_content_drafts
                (id, agent_id, draft_type, title, excerpt, content, metadata, status, created_at, updated_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending_approval', NOW(), NOW());
                """,
                draft_id,
                self.agent_id,
                "article",
                article["title"],
                article.get("excerpt", ""),
                json.dumps(article.get("sections", [])),
                json.dumps(article),
            )
        except Exception:
            logger.exception("[ContentResearcher] Could not persist article draft %s", draft_id)
            return {
                "success": False,
                "draftId": None,
                "title": article["title"],
                "summary": "Article was generated but could not be saved for approval.",
            }

        return {
            "success": True,
            "draftId": draft_id,
            "title": article["title"],
            "summary": f"Drafted custom research article '{article['title']}'.",
        }


content_researcher = ContentResearcherAgent()
