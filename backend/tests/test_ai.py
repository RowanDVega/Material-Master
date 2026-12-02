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


def _fake_codex(tmp_path, answer: str, exit_code: int = 0):
    """A stand-in codex binary: records its stdin and argv, writes `answer` to the -o file."""
    script = tmp_path / "codex"
    script.write_text(
        "#!/usr/bin/env python3\n"
        "import sys, pathlib\n"
        f"d = pathlib.Path({str(tmp_path)!r})\n"
        "(d / 'stdin.txt').write_text(sys.stdin.read())\n"
        "(d / 'argv.txt').write_text('\\n'.join(sys.argv))\n"
        "args = sys.argv\n"
        "pathlib.Path(args[args.index('-o') + 1]).write_text(open(d / 'answer.txt').read())\n"
        f"sys.exit({exit_code})\n")
    script.chmod(0o755)
    (tmp_path / "answer.txt").write_text(answer)
    return str(script)


def test_gpt_answers_first_with_a_strict_schema(tmp_path):
    codex = _fake_codex(tmp_path, json.dumps({"reset_difficulty": "easy", "comment": "GPT 理由", "score": 5,
                                              "decision": "approve", "duplicate_of": ""}, ensure_ascii=False))
    def glm(request):
        raise AssertionError("GLM must not be called when GPT answers")
    ai = AI(Settings(codex_bin=codex, glm_model="m", glm_api_key="k"), transport=httpx.MockTransport(glm))
    r = ai.review_task({"task": {"name": "装配"}})
    assert (r["score"], r["decision"], r["comment"]) == (5, "approve", "GPT 理由")
    argv = (tmp_path / "argv.txt").read_text().split("\n")
    assert argv[argv.index("-m") + 1] == "gpt-6.2-sol" and "read-only" in argv
    assert "录制5遍" in (tmp_path / "stdin.txt").read_text() and "装配" in (tmp_path / "stdin.txt").read_text()


def test_gpt_failure_falls_back_to_glm(tmp_path):
    codex = _fake_codex(tmp_path, "", exit_code=1)
    ai = AI(Settings(codex_bin=codex, glm_model="m", glm_api_key="k"), transport=_ai(
        {"reset_difficulty": "easy", "comment": "GLM 理由", "score": 4, "decision": "approve"}).transport)
    assert ai.review_task({"task": {}})["comment"] == "GLM 理由"


def test_glm_provider_skips_gpt(tmp_path):
    codex = _fake_codex(tmp_path, "{}")
    ai = AI(Settings(ai_provider="glm", codex_bin=codex, glm_model="m", glm_api_key="k"), transport=_ai(
        {"reset_difficulty": "easy", "comment": "GLM", "score": 4, "decision": "approve"}).transport)
    assert ai.review_task({"task": {}})["comment"] == "GLM" and not (tmp_path / "argv.txt").exists()
