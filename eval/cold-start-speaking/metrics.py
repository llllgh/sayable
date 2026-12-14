"""Evidence-oriented metrics. No model output is used as a reference label."""
import re


def tokens(text):
    return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)?", text.lower().replace("’", "'"))


def alignment(reference, hypothesis):
    """Levenshtein counts and hypothesis->reference token mapping."""
    r, h = tokens(reference), tokens(hypothesis)
    d = [[0] * (len(h) + 1) for _ in range(len(r) + 1)]
    for i in range(len(r) + 1):
        d[i][0] = i
    for j in range(len(h) + 1):
        d[0][j] = j
    for i in range(1, len(r) + 1):
        for j in range(1, len(h) + 1):
            d[i][j] = min(d[i-1][j]+1, d[i][j-1]+1,
                          d[i-1][j-1]+(r[i-1] != h[j-1]))
    i, j, mapping = len(r), len(h), {}
    counts = dict(substitutions=0, deletions=0, insertions=0)
    while i or j:
        if i and j and d[i][j] == d[i-1][j-1] + (r[i-1] != h[j-1]):
            mapping[j-1] = i-1
            counts["substitutions"] += r[i-1] != h[j-1]
            i, j = i-1, j-1
        elif i and d[i][j] == d[i-1][j]+1:
            counts["deletions"] += 1
            i -= 1
        else:
            counts["insertions"] += 1
            j -= 1
    return {"reference_words": len(r), "distance": d[-1][-1],
            "wer": d[-1][-1]/len(r) if r else None, **counts}, mapping


def spans(text, quote):
    ts, qs = tokens(text), tokens(quote)
    if not qs:
        return []
    return [(i, i+len(qs)) for i in range(len(ts)-len(qs)+1) if ts[i:i+len(qs)] == qs]


def evaluate(case, result):
    reference, hypothesis = case["reference"], result.get("text", "")
    wer, mapping = alignment(reference, hypothesis)
    gold = case.get("errors", [])
    # Exact error-bearing phrase preservation; an automatic correction and
    # an unrelated ASR error are separate failure modes.
    preservation = []
    for error in gold:
        positions = spans(hypothesis, error["quote"])
        preservation.append({"family": error["family"], "quote": error["quote"],
                             "preserved": bool(positions),
                             "normalized_to_correction": bool(spans(hypothesis, error["replacement"]))})
    matched, tp, fp, uncertain, invalid = set(), 0, 0, 0, 0
    per_family = {}
    for finding in result.get("findings", []):
        if finding.get("type") != "grammar":
            continue
        if finding.get("certainty") != "supported":
            uncertain += 1
            continue
        quote = finding.get("quote", "")
        hs = spans(hypothesis, quote)
        # Ambiguous duplicate quotations cannot be scored as located edits.
        if len(hs) != 1:
            invalid += 1
            fp += 1
            continue
        a, b = hs[0]
        projected = {mapping[j] for j in range(a, b) if j in mapping}
        match = None
        for gi, error in enumerate(gold):
            if gi in matched or error["family"] != finding.get("family"):
                continue
            gs = spans(reference, error["quote"])
            if len(gs) == 1:
                x, y = gs[0]
                target = set(range(x, y))
                # Require both precision and recall of localization >= .5.
                overlap = len(projected & target)
                if overlap / max(1, len(projected)) >= .5 and overlap / len(target) >= .5:
                    match = gi
                    break
        family = finding.get("family", "unknown")
        per_family.setdefault(family, {"tp": 0, "fp": 0})
        if match is not None:
            matched.add(match)
            tp += 1
            per_family[family]["tp"] += 1
        else:
            fp += 1
            per_family[family]["fp"] += 1
    return {**wer, "preservation": preservation, "tp": tp, "fp": fp,
            "fn": len(gold)-len(matched), "uncertain": uncertain, "invalid_quotes": invalid,
            "correct_clip_false_alarm": not gold and fp > 0, "per_family": per_family,
            "reference_status": case["reference_status"]}


def aggregate(rows):
    successful = [r for r in rows if r.get("status") == "ok"]
    groups = {}
    for row in successful:
        key = f'{row["route"]}/{row["case"]["reference_status"]}'
        groups.setdefault(key, []).append(row)
    output = {}
    for key, entries in groups.items():
        ms = [r["metrics"] for r in entries]
        words = sum(m["reference_words"] for m in ms)
        error_spans = [p for m in ms for p in m["preservation"]]
        tp, fp, fn = (sum(m[k] for m in ms) for k in ("tp", "fp", "fn"))
        correct = [m for m in ms if not m["preservation"]]
        latencies = sorted(r["elapsed_s"] for r in entries)
        family = {}
        for m in ms:
            for p in m["preservation"]:
                f = family.setdefault(p["family"], {"gold": 0, "preserved": 0, "tp": 0, "fp": 0})
                f["gold"] += 1
                f["preserved"] += p["preserved"]
            for fid, count in m["per_family"].items():
                f = family.setdefault(fid, {"gold": 0, "preserved": 0, "tp": 0, "fp": 0})
                f["tp"] += count["tp"]
                f["fp"] += count["fp"]
        output[key] = {
            "clips": len(entries), "reference_words": words,
            "wer": sum(m["distance"] for m in ms)/words if words else None,
            "error_spans": len(error_spans),
            "error_preservation": sum(p["preserved"] for p in error_spans)/len(error_spans) if error_spans else None,
            "normalized_error_spans": sum(p["normalized_to_correction"] and not p["preserved"] for p in error_spans),
            "tp": tp, "fp": fp, "fn": fn,
            "precision": tp/(tp+fp) if tp+fp else None,
            "recall": tp/(tp+fn) if tp+fn else None,
            "feedback_evaluated": any(r.get("analysis_evaluated") for r in entries),
            "correct_clip_false_alarm": sum(m["correct_clip_false_alarm"] for m in correct)/len(correct) if correct else None,
            "median_elapsed_s": latencies[len(latencies)//2],
            "max_elapsed_s": max(latencies), "per_family": family}
        # ASR-only routes must not masquerade as measured zero-recall GEC.
        if not output[key]["feedback_evaluated"]:
            for field in ("tp", "fp", "fn", "precision", "recall", "correct_clip_false_alarm"):
                output[key][field] = None
    return {"groups": output, "failed": [
        {"route": r["route"], "case_id": r["case"]["id"], "error": r.get("error")}
        for r in rows if r.get("status") != "ok"]}
