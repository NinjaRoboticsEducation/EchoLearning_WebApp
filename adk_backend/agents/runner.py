import json
import logging
import re
import uuid
from typing import Any, TypeVar

from google.adk.agents import LlmAgent
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
from pydantic import BaseModel

from ..services.gemini_client import with_gemini_retry

logger = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)

APP_NAME = "echolearning_gemini_adk"
_session_service = InMemorySessionService()

THINK_BLOCK_REGEX = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)


def extract_clean_json(raw_text: str) -> dict[str, Any]:
    """Strips markdown fences or stray wrapper text and parses the outermost JSON object."""
    cleaned = THINK_BLOCK_REGEX.sub("", raw_text or "").strip()
    if cleaned.startswith("```json"):
        cleaned = cleaned[7:]
    elif cleaned.startswith("```"):
        cleaned = cleaned[3:]
    cleaned = cleaned.removesuffix("```")
    cleaned = cleaned.strip()

    first_brace = cleaned.find("{")
    last_brace = cleaned.rfind("}")
    if first_brace != -1 and last_brace != -1 and last_brace > first_brace:
        cleaned = cleaned[first_brace : last_brace + 1]

    return json.loads(cleaned)


async def execute_adk_agent_json(
    agent: LlmAgent,
    prompt: str,
    initial_state: dict[str, Any] | None = None,
    schema_model: type[T] | None = None,
    user_id: str = "learner",
) -> dict[str, Any]:
    """Executes an ADK 2.x LlmAgent with ephemeral session state, 429 retry, and cleanup."""
    session_id = f"sess_{uuid.uuid4().hex[:12]}"
    await _session_service.create_session(
        app_name=APP_NAME,
        user_id=user_id,
        session_id=session_id,
        state=initial_state or {},
    )

    runner = Runner(
        agent=agent,
        app_name=APP_NAME,
        session_service=_session_service,
    )

    async def _run_once(prompt_text: str) -> str:
        content = types.Content(
            role="user",
            parts=[types.Part(text=prompt_text)],
        )
        final_text = ""
        async for event in runner.run_async(
            user_id=user_id,
            session_id=session_id,
            new_message=content,
        ):
            if event.is_final_response() and event.content and event.content.parts:
                text_parts = [p.text for p in event.content.parts if getattr(p, "text", None)]
                if text_parts:
                    final_text = "\n".join(text_parts).strip()
        return final_text

    try:
        current_prompt = prompt
        for attempt in range(2):
            final_text = await with_gemini_retry(
                lambda: _run_once(current_prompt),
                context_label=f"ADK Agent ({agent.name})",
            )

            try:
                parsed = extract_clean_json(final_text)
                if schema_model is not None:
                    validated = schema_model.model_validate(parsed)
                    return validated.model_dump()
                return parsed
            except Exception as parse_err:
                logger.warning(
                    "JSON validation attempt %d failed for %s: %s",
                    attempt + 1,
                    agent.name,
                    parse_err,
                )
                current_prompt = (
                    f"Your previous response had a JSON formatting error: {parse_err}. "
                    "Please respond ONLY with a valid raw JSON object matching the required keys."
                )
        raise ValueError(f"Agent {agent.name} failed to return valid JSON after retry.")
    finally:
        try:
            await _session_service.delete_session(
                app_name=APP_NAME,
                user_id=user_id,
                session_id=session_id,
            )
        except Exception:
            pass
