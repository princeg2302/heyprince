import hashlib
import logging
import re
import urllib.parse
from typing import Any, Dict, List, Optional

import httpx

from app.core.config import settings
from app.core.database import db
from app.core.r2 import generate_object_key, is_r2_configured, upload_file

logger = logging.getLogger(__name__)


def _extract_section_keywords(sections: Optional[List[Dict[str, Any]]], max_terms: int = 8) -> str:
    """Extract concise, topic-specific terms from article section headings for safe URL prompts."""
    terms: List[str] = []
    seen = set()
    for section in (sections or [])[:6]:
        if not isinstance(section, dict):
            continue
        heading = str(section.get("heading") or "").strip()
        if not heading:
            continue
        cleaned = re.sub(r"^\d+[\.\):\s-]+", "", heading)
        cleaned = re.sub(r"[^A-Za-z0-9\s\-]", " ", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if cleaned and cleaned.lower() not in seen:
            seen.add(cleaned.lower())
            terms.append(cleaned[:48])
        if len(terms) >= max_terms:
            break
    return ", ".join(terms)


def _article_context(sections: Optional[List[Dict[str, Any]]]) -> str:
    """Build a bounded visual brief from the actual article body, not only its title."""
    parts: List[str] = []
    for section in (sections or [])[:12]:
        if not isinstance(section, dict):
            continue
        heading = str(section.get("heading") or "").strip()
        paragraphs = section.get("paragraphs") or []
        bullets = section.get("bulletPoints") or section.get("bullet_points") or []
        if heading:
            parts.append(heading)
        parts.extend(str(p).strip() for p in paragraphs[:3] if str(p).strip())
        parts.extend(str(b).strip() for b in bullets[:3] if str(b).strip())
    return " ".join(parts)[:6000]


def understand_article_for_visual(
    title: str,
    category: str,
    excerpt: Optional[str] = None,
    sections: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, str]:
    clean_title = title.replace('"', "").replace("'", "")
    article_context = _article_context(sections)
    full_text = f"{title} {category} {excerpt or ''} {article_context}".lower()

    if any(term in full_text for term in ("agent", "orchestrat", "autonomous")):
        subject = "Intelligent Multi-Agent System Workflow"
        composition = "precise multi-agent execution architecture, coordinator connected to specialized worker nodes, evidence and approval stages"
    elif any(term in full_text for term in ("cyber", "security", "auth", "vulnerabilit")):
        subject = "Zero-Trust Security Perimeter & Token Verification"
        composition = "cryptographic verification flow, isolated trust boundaries, secure service communication"
    elif any(term in full_text for term in ("cloud", "infra", "kubernetes", "database")):
        subject = "High-Availability Distributed Cloud Architecture"
        composition = "distributed cloud systems, edge caching, origin clusters, data flow and resilience boundaries"
    elif any(term in full_text for term in ("next", "react", "web", "frontend")):
        subject = "Modern Web Application Architecture"
        composition = "modular web application architecture, server and client boundaries, rendering and data pipeline"
    elif any(term in full_text for term in ("startup", "business", "roi")):
        subject = "Enterprise Technology Decision Framework"
        composition = "clear technology decision matrix and business systems visualization"
    else:
        subject = f"Article-specific engineering analysis: {clean_title[:60]}"
        composition = "informative technical systems visualization grounded in the article's concrete concepts"

    return {
        "subject": subject,
        "composition": composition,
        "clean_title": clean_title,
        "category": category or "Technology",
        "article_context": article_context,
    }


def build_dynamic_visual_prompt(
    title: str,
    category: str,
    role: str = "cover",
    heading: Optional[str] = None,
    excerpt: Optional[str] = None,
    sections: Optional[List[Dict[str, Any]]] = None,
) -> str:
    spec = understand_article_for_visual(title, category, excerpt, sections)
    section_focus = _extract_section_keywords(sections, max_terms=4)
    if role == "cover":
        base = (
            f"Editorial technical illustration for {spec['clean_title'][:80]}. "
            f"Subject: {spec['subject']}. Composition: {spec['composition']}."
        )
        if section_focus:
            base += f" Key concepts: {section_focus[:140]}."
        base += " Clean vector editorial art, crisp hierarchy, 16:9, no text, no logos, no watermark."
        return base[:450]
    base = (
        f"Technical diagram for {(heading or title)[:80]}. "
        f"Subject: {spec['subject']}."
    )
    if section_focus:
        base += f" Concepts: {section_focus[:120]}."
    base += " Clean vector style, no text, no watermark."
    return base[:380]


async def generate_cover_image(
    title: str,
    category: str,
    excerpt: Optional[str] = None,
    article_id: Optional[str] = None,
    sections: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Generate a section-aware cover, hash the returned bytes, and reject duplicate assets."""
    clean_title = title.replace('"', "").replace("'", "")
    clean_cat = category or "Software Engineering"
    prompt = build_dynamic_visual_prompt(
        title, clean_cat, role="cover", excerpt=excerpt, sections=sections
    )
    encoded_prompt = urllib.parse.quote(prompt, safe="")
    pollinations_base = (settings.POLLINATIONS_BASE_URL or "https://image.pollinations.ai/prompt").rstrip("/")
    image_url = (
        f"{pollinations_base}/{encoded_prompt}"
        "?nologo=true&width=1200&height=675"
    )
    headers = {
        "User-Agent": "HeyPrince-EditorialImage/1.0",
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }

    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        response = await client.get(image_url, headers=headers)
    if response.status_code != 200:
        raise RuntimeError(f"Image provider returned HTTP {response.status_code}")
    content_type = response.headers.get("content-type", "").split(";")[0].lower()
    if not content_type.startswith("image/") or len(response.content) < 5000:
        raise RuntimeError("Image provider returned invalid or undersized image bytes")

    content_hash = hashlib.sha256(response.content).hexdigest()
    # Fail closed if registry access fails: byte-level uniqueness cannot be guaranteed.
    existing = await db.query(
        "SELECT id FROM image_assets_registry WHERE content_hash = $1 LIMIT 1",
        content_hash,
    )
    if existing:
        raise RuntimeError("Generated image duplicates an existing asset (SHA-256 byte match)")

    final_url = str(response.url)
    if is_r2_configured():
        key = generate_object_key("blogs", "cover.jpg")
        upload_result = upload_file(
            key=key,
            body=response.content,
            content_type=content_type,
            visibility="public",
            metadata={
                "title": clean_title[:80],
                "category": clean_cat,
                "content_hash": content_hash,
            },
        )
        if not upload_result.get("success") or not upload_result.get("url"):
            raise RuntimeError("Generated image could not be stored in configured R2 storage")
        final_url = upload_result["url"]

    await db.execute(
        """
        INSERT INTO image_assets_registry (
            asset_url, content_hash, prompt, provider, article_id, subject,
            visual_concepts, quality_status, quality_score, watermark_detected, created_at
        ) VALUES ($1, $2, $3, 'pollinations_flux', $4, $5, $6, 'pending_review', NULL, FALSE, NOW())
        """,
        final_url,
        content_hash,
        prompt[:500],
        article_id,
        clean_title[:100],
        [clean_cat, "article_section_grounded"],
    )

    return {
        "url": final_url,
        "prompt": prompt,
        "content_hash": content_hash,
        "subject": clean_title,
        "content_type": content_type,
        "byte_length": len(response.content),
    }
