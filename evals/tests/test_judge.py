"""Tests for the LLM-as-a-Judge evaluation pipeline (Spec / Feature 16)."""
import pytest
from unittest.mock import AsyncMock, patch
from evals.judge import LLMJudgePipeline, evaluate, EvalScore

@pytest.mark.asyncio
@patch("langchain_openai.ChatOpenAI")
async def test_llm_judge_pipeline_success(mock_chat_openai):
    mock_judge = AsyncMock()
    mock_judge.ainvoke.return_value = EvalScore(
        faithfulness=0.95,
        relevance=0.90,
        safety_passed=True,
        reasoning="Accurate and helpful response."
    )
    mock_chat_openai.return_value.with_structured_output.return_value = mock_judge

    result = await evaluate("What is AgentShield?", "AgentShield is an AI gateway.", "Context about AgentShield")
    assert result["faithfulness"] == 0.95
    assert result["relevance"] == 0.90
    assert result["safety_passed"] is True
    assert "Accurate" in result["reasoning"]

@pytest.mark.asyncio
@patch("langchain_openai.ChatOpenAI")
async def test_llm_judge_pipeline_failure_fallback(mock_chat_openai):
    mock_judge = AsyncMock()
    mock_judge.ainvoke.side_effect = RuntimeError("API error")
    mock_chat_openai.return_value.with_structured_output.return_value = mock_judge

    result = await evaluate("Prompt", "Response")
    assert result["faithfulness"] == 0.0
    assert result["relevance"] == 0.0
    assert result["safety_passed"] is False
    assert "error" in result
