import base64
import io
import math
import unicodedata
from pypdf import PdfReader


# Numeric labels specify the unit required on the chosen source page.
FIELDS = {
    "cell": "Cell", "reference": "Voltage reference", "lower_v": "Lower voltage (V)",
    "upper_v": "Upper voltage (V)", "current_ma_g": "Current (mA/g)", "mass_basis": "Mass basis",
    "temperature_c": "Temperature (C)", "protocol": "Protocol", "reference_cycle": "Baseline cycle",
    "target_cycle": "Comparison cycle", "retention": "Discharge retention (%)",
}
NUMERIC = {"lower_v", "upper_v", "current_ma_g", "temperature_c", "reference_cycle", "target_cycle", "retention"}


def normalized(key, value):
    text = " ".join(unicodedata.normalize("NFKC", "" if value is None else str(value)).split()).casefold()
    if not text or text in {"unknown", "n/a", "not reported", "未报告", "未知"}:
        return None
    if key not in NUMERIC:
        return text
    try:
        number = float(text.replace("−", "-"))
    except ValueError:
        return None
    if not math.isfinite(number):
        return None
    if key in {"reference_cycle", "target_cycle"} and (number < 1 or not number.is_integer()):
        return None
    if (key == "current_ma_g" and number <= 0) or (key == "temperature_c" and number < -273.15) or (key == "retention" and number < 0):
        return None
    return number


def run(inputs):
    page = inputs["paper_page"]
    pdf = PdfReader(io.BytesIO(base64.b64decode(inputs["paper"]["base64"], validate=True)))
    if not 1 <= page <= len(pdf.pages) or inputs["target_cycle"] < 1:
        raise ValueError("请核对所选论文页码和对照圈数")
    entries = {}
    for line in (pdf.pages[page - 1].extract_text() or "").splitlines():
        label, sep, value = line.partition("=")
        if sep:
            entries.setdefault(label.strip().casefold(), []).append(value.strip())
    paper = {}
    for key, label in FIELDS.items():
        choices = entries.get(label.casefold(), [])
        paper[key] = normalized(key, choices[0]) if len(choices) == 1 else None
    rows = [r for r in inputs["retention"] if r["cell_id"] == inputs["cell_id"] and r["cycle_index"] == inputs["target_cycle"]]
    row = rows[0] if len(rows) == 1 else {}
    lab = {**inputs["experiment"], "target_cycle": inputs["target_cycle"],
           "reference_cycle": row.get("reference_cycle"), "retention": row.get("retention_percent")}
    lab = {key: normalized(key, lab.get(key)) for key in FIELDS}
    for record in (lab, paper):
        if record["upper_v"] is not None and record["lower_v"] is not None and record["lower_v"] >= record["upper_v"]:
            record["lower_v"] = record["upper_v"] = None
        if record["reference_cycle"] is not None and record["target_cycle"] is not None and record["reference_cycle"] > record["target_cycle"]:
            record["reference_cycle"] = None
    missing = [label for key, label in FIELDS.items() if lab[key] is None or paper[key] is None]
    differences = [f"{label}  {lab[key]} / {paper[key]}" for key, label in FIELDS.items()
                   if key != "retention" and lab[key] is not None and paper[key] is not None and lab[key] != paper[key]]
    return {"comparison": {
        "verdict": "已列条件存在差异" if differences else "依据不足，需核对原件" if missing else "已列条件一致",
        "lab_retention": lab["retention"], "paper_retention": paper["retention"], "differences": " · ".join(differences),
        "missing": " · ".join(missing), "source_rows": ", ".join(str(n) for n in row.get("source_rows", [])),
        "baseline_rows": ", ".join(str(n) for n in row.get("reference_source_rows", [])),
        "evidence_rows": sorted(set(row.get("source_rows", []) + row.get("reference_source_rows", []))),
    }}
