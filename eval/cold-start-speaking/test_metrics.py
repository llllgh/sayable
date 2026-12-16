import unittest
import tempfile
import json
import wave
import hashlib
from pathlib import Path
from metrics import alignment, evaluate, aggregate
from cli import frame, parse_frame, load_cases, ExperimentError
from evidence_gate import archive_decision


class EvidenceMetricsTests(unittest.TestCase):
    def case(self, reference, errors):
        return {"reference": reference, "errors": errors, "reference_status": "human_verified"}

    def test_corrected_asr_loses_error_despite_low_wer(self):
        case = self.case("We didn't knew the answer.", [
            {"family": "auxiliary_base", "quote": "didn't knew", "replacement": "didn't know"}])
        m = evaluate(case, {"text": "We didn't know the answer."})
        self.assertEqual(m["distance"], 1)
        self.assertFalse(m["preservation"][0]["preserved"])
        self.assertTrue(m["preservation"][0]["normalized_to_correction"])

    def test_asr_s_deletion_creates_false_grammar_feedback(self):
        c = self.case("The platform supports clients.", [])
        m = evaluate(c, {"text": "The platform support clients.", "findings": [
            {"type": "grammar", "certainty": "supported", "family": "third_person",
             "quote": "platform support"}]})
        self.assertEqual((m["tp"], m["fp"]), (0, 1))
        self.assertTrue(m["correct_clip_false_alarm"])

    def test_repaired_error_is_not_unresolved_gold(self):
        c = self.case("We didn't knew sorry we didn't know.", [])
        m = evaluate(c, {"text": c["reference"], "findings": [
            {"type": "grammar", "certainty": "supported", "family": "auxiliary_base",
             "quote": "didn't knew"}]})
        self.assertEqual(m["fp"], 1)

    def test_uncertainty_and_style_are_not_grammar_false_positives(self):
        c = self.case("We arranged a meeting.", [])
        m = evaluate(c, {"text": c["reference"], "findings": [
            {"type": "grammar", "certainty": "uncertain", "quote": "arranged"},
            {"type": "style", "certainty": "supported", "quote": "a meeting"}]})
        self.assertEqual((m["fp"], m["uncertain"]), (0, 1))

    def test_localization_after_insertion(self):
        c = self.case("Yesterday we arrange a meeting.", [
            {"family": "past_tense", "quote": "we arrange", "replacement": "we arranged"}])
        m = evaluate(c, {"text": "Um yesterday we arrange a meeting.", "findings": [
            {"type": "grammar", "certainty": "supported", "family": "past_tense",
             "quote": "we arrange"}]})
        self.assertEqual((m["tp"], m["fp"], m["fn"]), (1, 0, 0))

    def test_missing_or_duplicate_quote_cannot_be_scored_true(self):
        c = self.case("We arrange a meeting.", [
            {"family": "past_tense", "quote": "we arrange", "replacement": "we arranged"}])
        m = evaluate(c, {"text": c["reference"], "findings": [
            {"type": "grammar", "certainty": "supported", "family": "past_tense",
             "quote": "we arranged"}]})
        self.assertEqual(m["invalid_quotes"], 1)

    def test_word_alignment_counts(self):
        m, mapping = alignment("We arranged three meetings", "Um we arrange meetings")
        self.assertEqual(m["distance"], 3)
        self.assertEqual(mapping[3], 3)

    def test_asr_only_does_not_claim_gec_recall(self):
        c = self.case("We arranged a meeting.", [])
        row = {"route": "asr", "case": c, "status": "ok", "elapsed_s": 1,
               "metrics": evaluate(c, {"text": c["reference"]})}
        group = next(iter(aggregate([row])["groups"].values()))
        self.assertIsNone(group["recall"])
        self.assertFalse(group["feedback_evaluated"])

    def test_terminal_server_protocol(self):
        data = frame(9, 2, 1, b'{"result":{"text":"hello"}}')
        result, terminal = parse_frame(data)
        self.assertEqual(result["result"]["text"], "hello")
        self.assertTrue(terminal)

    def test_model_agreement_alone_cannot_pollute_error_library(self):
        record = {
            "finding": {"type": "grammar", "certainty": "supported", "quote": "didn't knew"},
            "verbatim_text": "We didn't knew.", "audio_sha256": "example",
            "transcript_version": "v1", "audio_available": True,
            "time_span_ms": [0, 1000], "duration_ms": 2000,
            "completed_self_repair": False, "asr_disputed": False,
            "model_agreement": True}
        self.assertFalse(archive_decision(record)["archive"])
        record["user_decision"] = {"heard_original": True, "confirm_error": True,
                                   "transcript_version": "v1"}
        self.assertTrue(archive_decision(record)["archive"])
        record["transcript_version"] = "v2"
        self.assertFalse(archive_decision(record)["archive"])

    def test_deleted_audio_and_self_repair_block_archival(self):
        record = {"finding": {"type": "grammar", "certainty": "supported", "quote": "knew"},
                  "verbatim_text": "knew sorry know", "audio_sha256": "example",
                  "transcript_version": "v1", "audio_available": False,
                  "time_span_ms": [0, 1000], "duration_ms": 2000,
                  "completed_self_repair": True, "asr_disputed": False,
                  "user_decision": {"heard_original": True, "confirm_error": True,
                                    "transcript_version": "v1"}}
        result = archive_decision(record)
        self.assertFalse(result["archive"])
        self.assertIn("audio_not_replayable", result["reasons"])
        self.assertIn("self_repair_not_excluded", result["reasons"])

    def test_portable_manifest_and_checked_duration_prevent_budget_underreporting(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            audio = root/"sample.wav"
            with wave.open(str(audio), "wb") as f:
                f.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                f.writeframes(bytes(32000))
            case = {"id": "sample", "audio": "sample.wav", "reference": "hello",
                    "errors": [], "reference_status": "human_verified",
                    "duration_s": 0, "audio_sha256": hashlib.sha256(audio.read_bytes()).hexdigest()}
            manifest = root/"manifest.json"
            manifest.write_text(json.dumps({"cases": [case]}))
            self.assertEqual(load_cases(manifest)[0]["duration_s"], 1)
            self.assertEqual(load_cases(manifest)[0]["audio"], str(audio.resolve()))
            case["audio_sha256"] = "wrong"
            manifest.write_text(json.dumps({"cases": [case]}))
            with self.assertRaises(ExperimentError):
                load_cases(manifest)


if __name__ == "__main__":
    unittest.main()
