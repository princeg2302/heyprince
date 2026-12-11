import json
import logging
import re
from typing import Any, Dict
from urllib.parse import urlparse

from app.llm.router import llm_router

logger = logging.getLogger(__name__)


async def generate_lead_proposal(business_data: Dict[str, Any]) -> Dict[str, Any]:
    """Generate an evidence-bounded proposal. Missing evidence is stated, never fabricated."""
    company = str(business_data.get("company_name") or business_data.get("name") or "").strip()
    raw_domain = str(business_data.get("domain") or "").strip()
    evidence = str(business_data.get("notes") or "").strip()
    contact_name = str(business_data.get("contact_name") or "").strip()

    if len(company) < 2:
        raise ValueError("A verified company name is required")
    if not raw_domain:
        raise ValueError("A verified website domain is required")
    parsed = urlparse(raw_domain if "://" in raw_domain else f"https://{raw_domain}")
    host = parsed.netloc or parsed.path
    if not host or "." not in host or " " in host:
        raise ValueError("A valid website domain is required")
    if len(evidence) < 20:
        raise ValueError("Verified audit or website evidence is required before proposal generation")

    system_prompt = (
        "You write concise, ethical B2B outreach drafts for HeyPrince. "
        "Use only the supplied verified evidence. Never claim to have measured speed, "
        "traffic, conversion, revenue, SEO rankings, CMS, or ROI unless the evidence explicitly "
        "contains that measurement. Do not invent pain points, quotes, people, or results. "
        "If evidence is limited, describe it as a question or opportunity to investigate. "
        "No em dashes or en dashes. Return only valid JSON."
    )
    user_prompt = f"""
Verified company: {company}
Verified website: {host}
Contact name if verified: {contact_name or "Not available"}
Evidence supplied by the CRM/audit:
{evidence[:5000]}

Return JSON with:
emailSubject, emailBody, whatsAppPitch, recommendedService,
painPointsIdentified (array of evidence-supported observations only),
evidenceUsed (array of exact supplied facts),
limitations (array of facts not verified).
Keep both outreach messages draft-only, respectful, and free of unsupported claims.
"""
    result = await llm_router.generate(
        prompt=user_prompt,
        system=system_prompt,
        format_json=True,
        temperature=0.25,
    )
    parsed_result = result.get("json")
    if not isinstance(parsed_result, dict):
        raw = result.get("text") or ""
        try:
            parsed_result = json.loads(raw)
        except Exception as exc:
            raise RuntimeError("Proposal model returned invalid JSON") from exc

    required = ("emailSubject", "emailBody", "whatsAppPitch", "recommendedService")
    if any(not isinstance(parsed_result.get(key), str) or not parsed_result[key].strip() for key in required):
        raise RuntimeError("Proposal model response is missing required draft fields")

    return {
        **parsed_result,
        "estimatedRoi": None,
        "sendStatus": "pending_approval",
        "executionStatus": "draft_only",
        "evidenceCollected": True,
        "provider": result.get("provider"),
        "model": result.get("model"),
    }


async def generate_tailored_proposal(
    company_name: str,
    domain: str,
    notes: str,
    contact_name: str = "",
) -> Dict[str, Any]:
    return await generate_lead_proposal({
        "company_name": company_name,
        "domain": domain,
        "notes": notes,
        "contact_name": contact_name,
    })
