import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.security import verify_internal_auth
from app.pipeline.proposal_engine import generate_tailored_proposal

logger = logging.getLogger(__name__)
router = APIRouter()


class OutreachProposalRequest(BaseModel):
    company_name: str = Field(min_length=2, max_length=200)
    domain: str = Field(min_length=3, max_length=253)
    notes: str = Field(min_length=20, max_length=6000)
    contact_name: Optional[str] = Field(default="", max_length=200)


@router.post("/generate-proposal")
async def generate_outreach_proposal(
    req: OutreachProposalRequest,
    auth_data: Dict[str, Any] = Depends(verify_internal_auth),
):
    """Create an evidence-backed draft only. No outbound message is sent."""
    try:
        proposal = await generate_tailored_proposal(
            company_name=req.company_name,
            domain=req.domain,
            notes=req.notes,
            contact_name=req.contact_name or "",
        )
        return {
            "success": True,
            "company_name": req.company_name,
            "domain": req.domain,
            "proposal": proposal,
            "send_status": "pending_approval",
        }
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("[API:Outreach] Proposal generation failed")
        raise HTTPException(status_code=502, detail="Python proposal generation failed") from exc
