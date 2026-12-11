import logging
import json
from fastapi import APIRouter, Depends, HTTPException
from typing import Dict, Any, List, Optional
from pydantic import BaseModel
from app.core.security import verify_internal_auth
from app.company.discussions import (
    get_all_employees,
    get_virtual_rooms,
    start_company_discussion,
    advance_discussion_turn,
    conclude_company_discussion,
    get_employee_by_id
)
from app.core.database import db
from app.llm.router import llm_router

logger = logging.getLogger(__name__)
router = APIRouter()

class StartDiscussionRequest(BaseModel):
    room_id: str
    title: str
    objective: str
    participant_ids: Optional[List[str]] = None
    token_budget: Optional[int] = 4000
    max_turns: Optional[int] = 0

class TurnRequest(BaseModel):
    speakerId: Optional[str] = None

class ProposeAgentRequest(BaseModel):
    name: str
    display_title: str
    department: str
    capability_gap: str
    business_justification: str

class TaskExecutionRequest(BaseModel):
    agent: Dict[str, Any]
    task_title: str
    task_description: str
    acceptance_criteria: List[str] = []

@router.post("/tasks/generate")
async def generate_task_deliverable(
    req: TaskExecutionRequest,
    auth: Dict[str, Any] = Depends(verify_internal_auth)
):
    agent = req.agent or {}
    agent_name = str(agent.get("name") or agent.get("id") or "Specialist")
    role = str(agent.get("display_title") or "Specialist")
    department = str(agent.get("department") or "Operations")
    personality = str(agent.get("personality_archetype") or "Analytical")
    directive = str(agent.get("system_prompt_overlay") or "Execute the assigned work carefully.")

    system_prompt = f"""
You are {agent_name}, {role} in the {department} department at HeyPrince.
Personality: {personality}
Role directive: {directive}

Prepare a professional draft work product for the CEO.
EXECUTION HONESTY RULES:
- This endpoint has no live browser, repository, CMS, analytics, or deployment tools attached.
- Never claim code was changed, a website was audited, a page was published, a lead was contacted, a benchmark was measured, or acceptance criteria were verified.
- Never invent search volumes, traffic, performance metrics, client facts, ROI, or completion percentages.
- Separate proposed actions from completed actions. State what evidence is missing before independent review.
- Return only JSON with keys: summary, details, keyFindings, metrics.
- metrics must include executionStatus="draft_only" and evidenceCollected=false.
NO EM DASHES.
"""
    user_prompt = f"""
TASK: {req.task_title}
INSTRUCTIONS: {req.task_description}
ACCEPTANCE CRITERIA:
{chr(10).join('- ' + item for item in req.acceptance_criteria)}

Prepare a useful, role-specific draft work product and an execution checklist.
Do not claim any production or external action has happened.
"""

    try:
        result = await llm_router.generate(
            prompt=user_prompt,
            system=system_prompt,
            task_type="balanced",
            temperature=0.3,
            format_json=True
        )
        parsed = result.get("json") or json.loads(result.get("text", "{}"))
        if not isinstance(parsed, dict):
            raise ValueError("Model response was not a JSON object")
        deliverable = {
            "summary": str(parsed.get("summary") or f"Draft work product prepared for {req.task_title}. Execution remains pending."),
            "details": str(parsed.get("details") or "No detailed work product was returned."),
            "keyFindings": parsed.get("keyFindings") if isinstance(parsed.get("keyFindings"), list) else [],
            "metrics": {
                **(parsed.get("metrics") if isinstance(parsed.get("metrics"), dict) else {}),
                "executionStatus": "draft_only",
                "evidenceCollected": False
            },
            "executionStatus": "draft_only"
        }
        return {"success": True, "deliverable": deliverable, "provider": result.get("provider"), "model": result.get("model")}
    except Exception as exc:
        logger.exception("[API:Company] Python task deliverable generation failed")
        raise HTTPException(status_code=502, detail=f"Python task deliverable generation failed: {exc}")

@router.get("/overview")
async def get_overview(auth: Dict[str, Any] = Depends(verify_internal_auth)):
    employees = await get_all_employees()
    rooms = await get_virtual_rooms()
    disc_rows = await db.query("SELECT * FROM company_discussions WHERE status = 'in_progress' AND archived_at IS NULL ORDER BY created_at DESC;")
    prop_rows = await db.query("SELECT COUNT(*) as count FROM company_proposals WHERE status = 'pending_approval';")
    task_rows = await db.query("SELECT COUNT(*) as count FROM company_tasks WHERE archived_at IS NULL AND status IN ('pending', 'in_progress', 'review_ready');")
    
    return {
        "success": True,
        "employees": employees,
        "rooms": rooms,
        "activeDiscussions": disc_rows,
        "pendingProposalsCount": int(prop_rows[0]["count"]) if prop_rows else 0,
        "openTasksCount": int(task_rows[0]["count"]) if task_rows else 0,
        "systemHealth": "healthy"
    }

@router.get("/employees")
async def list_employees(auth: Dict[str, Any] = Depends(verify_internal_auth)):
    employees = await get_all_employees()
    return {"success": True, "employees": employees}

@router.get("/rooms")
async def list_rooms(auth: Dict[str, Any] = Depends(verify_internal_auth)):
    rooms = await get_virtual_rooms()
    return {"success": True, "rooms": rooms}

@router.post("/discussions")
async def create_discussion(
    req: StartDiscussionRequest,
    auth: Dict[str, Any] = Depends(verify_internal_auth)
):
    try:
        result = await start_company_discussion(
            room_id=req.room_id,
            title=req.title,
            objective=req.objective,
            participant_ids=req.participant_ids,
            token_budget=req.token_budget or 4000,
            max_turns=req.max_turns if req.max_turns is not None else 0
        )
        return {"success": True, **result}
    except Exception as e:
        logger.error(f"[API:Company] Discussion startup error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/discussions/{discussion_id}/turn")
async def advance_turn(
    discussion_id: str,
    req: TurnRequest,
    auth: Dict[str, Any] = Depends(verify_internal_auth)
):
    try:
        result = await advance_discussion_turn(discussion_id)
        return {"success": True, **result}
    except Exception as e:
        logger.error(f"[API:Company] Turn advance error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/discussions/{discussion_id}/conclude")
async def conclude_discussion(
    discussion_id: str,
    auth: Dict[str, Any] = Depends(verify_internal_auth)
):
    try:
        result = await conclude_company_discussion(discussion_id)
        return {"success": True, **result}
    except Exception as e:
        logger.error(f"[API:Company] Conclude error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
