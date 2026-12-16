"""PoC only: explicit decision gate before projecting speech into Error Library.

ASR/model agreement is deliberately not an archive authorization.
No app state is mutated. Decisions attest what was HEARD, not edited grammar.
"""
from metrics import spans


def archive_decision(record):
    finding = record.get("finding") or {}
    reasons = []
    if finding.get("type") != "grammar":
        reasons.append("not_a_grammar_error")
    if finding.get("certainty") != "supported":
        reasons.append("linguistic_claim_uncertain")
    if not record.get("audio_sha256") or not record.get("transcript_version"):
        reasons.append("missing_source_identity")
    if record.get("audio_available") is not True:
        reasons.append("audio_not_replayable")
    if len(spans(record.get("verbatim_text", ""), finding.get("quote", ""))) != 1:
        reasons.append("quote_not_uniquely_located")
    time_span = record.get("time_span_ms")
    if (not isinstance(time_span, list) or len(time_span) != 2
            or not all(isinstance(x, (int, float)) for x in time_span)
            or not 0 <= time_span[0] < time_span[1] <= record.get("duration_ms", 0)):
        reasons.append("missing_valid_audio_span")
    if record.get("completed_self_repair") is not False:
        reasons.append("self_repair_not_excluded")
    if record.get("asr_disputed") is not False:
        reasons.append("transcription_not_resolved")
    decision = record.get("user_decision") or {}
    if decision.get("heard_original") is not True or decision.get("confirm_error") is not True:
        reasons.append("no_explicit_audio_and_error_confirmation")
    if decision.get("transcript_version") != record.get("transcript_version"):
        reasons.append("confirmation_for_different_transcript")
    return {"archive": not reasons, "reasons": reasons,
            "evidence_status": "user_confirmed" if not reasons else "candidate_only",
            "limitations": "Human review is fallible; this is provenance, not measured acoustic certainty."}
