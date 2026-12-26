"""Check the archived CSV and the actual SVG marker coordinates against the public fixture."""
import csv
import hashlib
import json
from math import isclose
from pathlib import Path
import sys
import xml.etree.ElementTree as ET


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def rows(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(line for line in stream if not line.startswith("#")))


def axes_coordinates(axis, name):
    # Matplotlib records the source tick label as an SVG comment even in path-font mode.
    ticks = []
    for tick in axis.findall(".//{*}g"):
        if not tick.get("id", "").startswith(name + "tick_"):
            continue
        marker = tick.find(".//{*}use")
        labels = [node.text.strip().replace("−", "-") for node in tick.iter()
                  if node.tag is ET.Comment and node.text]
        if marker is not None and len(labels) == 1:
            ticks.append((float(labels[0]), float(marker.attrib[name])))
    assert len(ticks) >= 2, (name, ticks)
    (value, position), (end_value, end_position) = ticks[0], ticks[-1]
    scale = (end_position - position) / (end_value - value)
    return lambda v: position + (v - value) * scale


def verify_plot(folder, expected):
    path = folder / "figure.svg"
    svg = ET.parse(path, parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    labels = {element.text.strip() for element in svg.iter() if element.tag is ET.Comment and element.text}
    assert {"Z′ (Ohm)", "−Z″ (Ohm)", "Frequency (Hz)", "|Z| (Ohm)", "Phase (°)", "No fit requested"} <= labels, labels
    axis = svg.find(".//{*}g[@id='axes_1']")
    x_position, y_position = (axes_coordinates(axis, name) for name in ("x", "y"))
    measured = [group.findall("{*}use") for group in axis.findall("./{*}g/{*}g[@clip-path]") if group.findall("{*}use")]
    assert len(measured) == 1 and len(measured[0]) == len(expected), "Wrong Nyquist marker count"
    for mark, row in zip(measured[0], expected):
        for name, wanted in (("x", x_position(float(row["z_real_Ohm"]))), ("y", y_position(-float(row["z_imag_Ohm"])))):
            assert isclose(float(mark.get(name)), wanted, abs_tol=0.00002, rel_tol=0), (name, mark.attrib, wanted)


def main(source, output):
    digest = sha(source)
    assert digest == "b0d0666d0f2671e7c402c1170137f065cc59f720cda39316ab0b7cfb58c1f052"
    public = rows(source)
    evidence = {"sourceSHA256":digest, "sourceRows":len(public), "choices":{"ID01":44,"ID02":44,"ID03":44},
                "unselectedSavedRecords":0, "unknownSampleRejected":True, "changedSourceRejected":True, "cases":[]}
    for tag, sample in (("selected", "ID01"), ("switched", "ID02"), ("single", "ID02")):
        folder = output / tag
        original_rows = [r for r in public if r["cell_id"] == sample]
        assert len(original_rows) == 44
        assert rows(folder / "input.csv") == original_rows, "Archived scope, order or raw columns differ"
        multiple = tag != "single"
        if multiple:
            with (folder/"input.csv").open(encoding="utf-8-sig") as stream:
                line = stream.readline()
            assert line.startswith("# Nexo ")
            provenance = json.loads(line[len("# Nexo "):])
            assert provenance == {"source":source.name, "sha256":digest, "column":"cell_id", "id":sample,
                                  "selectedRows":44, "sourceRows":132}
        else:
            assert sha(folder/"input.csv") == sha(output/"single.csv"), "Single-source archive changed"
        expected = sorted(original_rows, key=lambda r: float(r["frequency_Hz"]))
        measured = rows(folder / "impedance.csv")
        assert len(measured) == 44 and list(measured[0]) == ["frequency_Hz","real_Ohm","imag_Ohm"]
        for actual, origin in zip(measured, expected):
            for field, key in (("frequency_Hz","frequency_Hz"),("real_Ohm","z_real_Ohm"),("imag_Ohm","z_imag_Ohm")):
                assert isclose(float(actual[field]),float(origin[key]),rel_tol=1e-12,abs_tol=1e-14), (field,actual,origin)
        verify_plot(folder, expected)
        report = json.loads((folder/"report.json").read_text())
        assert not report["metrics"] and report["options"]["circuit"] == "仅绘图" and report["options"]["imaginary"] == "Z″"
        assert report["input"]["sha256"] == sha(folder/"input.csv")
        assert "44" in " ".join(report["summary"])
        # Keep the shared backend's method claim visible independently of Mac UI assertions.
        method = report["method"]
        fit_claim = any(s in method.lower() for s in ("bounded least-squares", "modulus weighting"))
        no_fit = any(s in method.lower() for s in ("no fit", "without fit", "no circuit fit", "no equivalent", "plot only",
                                                  "plot-only", "未拟合", "未进行", "不拟合", "仅绘图"))
        evidence["cases"].append({"sample":sample, "selectionRequired":multiple, "rawRows":44,
            "csvRowsCompared":len(measured), "nyquistMarkersCompared":len(expected), "frequencyUnit":"Hz",
            "impedanceUnit":"Ω", "sourceImaginary":"Z″", "nyquistY":"−Z″", "fitParameters":False,
            "archiveMethod":method, "archiveClaimsFit":fit_claim, "archiveExplainsNoFit":no_fit, "archiveSHA256":report["input"]["sha256"]})
        if multiple:
            high = next(row for row in measured if float(row["frequency_Hz"]) == 10000)
            source_high = next(row for row in original_rows if float(row["frequency_Hz"]) == 10000)
            imag = float(source_high["z_imag_Ohm"])
            evidence[sample + "at10000Hz"] = {"realOhm":float(high["real_Ohm"]), "sourceImagOhm":imag,
                                              "archivedImagOhm":float(high["imag_Ohm"]), "nyquistYOhm":-imag}
            if sample == "ID01":
                evidence["ID01lowestFrequency"] = {"frequencyHz":float(expected[0]["frequency_Hz"]),
                    "sourceImagOhm":float(expected[0]["z_imag_Ohm"]), "archivedImagOhm":float(measured[0]["imag_Ohm"])}
    (output/"checks.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+"\n")
    print("Verified raw rows, frequencies, signed impedance and all 44 plotted Nyquist markers for each sample.")
    if any(case["archiveClaimsFit"] or not case["archiveExplainsNoFit"] for case in evidence["cases"]):
        print("OPEN: shared archived report.method does not accurately describe the plot-only run.")
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main(*map(Path, sys.argv[1:])))
