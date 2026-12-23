"""Regenerate the general English frequency band (optional: pip install wordfreq==3.1.1)."""
from importlib.metadata import version, metadata
from pathlib import Path
from wordfreq import get_frequency_dict

root = Path(__file__).resolve().parents[1]
assert version("wordfreq") == "3.1.1"
# A broad corpus-frequency band of word *forms*, not a CEFR list or personal lexicon.
words = sorted(w for w, f in get_frequency_dict("en", "small").items()
               if f >= 10 ** (3.1 - 9) - 1e-14 and w.isascii() and w.isalpha())
header = """/*! English frequency band derived from wordfreq 3.1.1 (Robyn Speer).
 * CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/
 * https://github.com/rspeer/wordfreq — see public/credits/wordfreq.txt for attribution.
 * Adaptation: a single binary frequency band, ASCII alphabetic forms only.
 */
"""
(root / "js/listening-frequency.js").write_text(
    header + "export const generalEnglish = new Set((\n" +
    " +\n".join(repr(" ".join(words[i:i+100]) + " ") for i in range(0, len(words), 100)) +
    "\n).trim().split(' '));\n", encoding="utf-8")
upstream = metadata("wordfreq").get_payload()
credits = root / "public/credits/wordfreq.txt"
credits.parent.mkdir(parents=True, exist_ok=True)
credits.write_text(header + "\n" + upstream[upstream.index("## License"):].rstrip() + "\n", encoding="utf-8")
