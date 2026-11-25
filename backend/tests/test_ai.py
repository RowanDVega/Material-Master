"""AI.review_task re-applies the hard review rules to whatever the model answers (no database needed)."""
import json

import httpx
import pytest

from taskhub.config import Settings
from taskhub.errors import AppError
from taskhub.services.ai import AI, REVIEW_RULES


def _ai(answer: dict, seen: list | None = None) -> AI:
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(json.loads(request.content))
        call = {"function": {"name": "review_task", "arguments": json.dumps(answer, ensure_ascii=False)}}
        return httpx.Response(200, json={"choices": [{"message": {"tool_calls": [call]}}]})
    return AI(Settings(glm_model="m", glm_api_key="k"), transport=httpx.MockTransport(handler))


def review(**answer):
    return _ai({"comment": "理由", **answer}).review_task({"task": {}})


def test_prompt_and_schema_carry_the_five_takes_and_reset_rule():
    seen = []
    _ai({"reset_difficulty": "easy", "comment": "好", "score": 5, "decision": "approve"}, seen).review_task({"task": {}})
    body = seen[0]
    assert "录制5遍" in REVIEW_RULES and "复原" in REVIEW_RULES
    params = body["tools"][0]["function"]["parameters"]
    assert params["properties"]["reset_difficulty"]["enum"] == ["easy", "medium", "hard"]
    assert {"reset_difficulty", "score", "decision"} <= set(params["required"])


def test_easy_reset_keeps_the_model_answer():
    r = review(reset_difficulty="easy", score=5, decision="approve")
    assert (r["score"], r["decision"], r["reset_difficulty"], r["comment"]) == (5, "approve", "easy", "理由")


def test_medium_reset_caps_the_score_at_four():
    r = review(reset_difficulty="medium", score=5, decision="approve")
    assert (r["score"], r["decision"]) == (4, "approve")
    assert "复原难度中，最高4分" in r["comment"]


def test_hard_reset_is_always_a_reject():
    r = review(reset_difficulty="hard", score=4, decision="approve")
    assert (r["score"], r["decision"]) == (2, "reject")
    assert "改为建议退回" in r["comment"]


def test_duplicate_or_low_score_cannot_be_approved():
    r = review(reset_difficulty="easy", score=4, decision="approve", duplicate_of="T0150")
    assert (r["score"], r["decision"], r["duplicate_of"]) == (3, "reject", "T0150")
    r = review(reset_difficulty="easy", score=3, decision="approve")
    assert (r["score"], r["decision"]) == (3, "reject")
    assert "不足4分" in r["comment"]


def test_reject_score_never_above_three():
    r = review(reset_difficulty="easy", score=5, decision="reject")
    assert (r["score"], r["decision"], r["comment"]) == (3, "reject", "理由")


@pytest.mark.parametrize("answer", [
    {"score": 4, "decision": "approve"},                                   # reset missing
    {"reset_difficulty": "trivial", "score": 4, "decision": "approve"},    # unknown reset
    {"reset_difficulty": "easy", "score": 7, "decision": "approve"},
])
def test_invalid_answers_are_errors(answer):
    with pytest.raises(AppError):
        review(**answer)
