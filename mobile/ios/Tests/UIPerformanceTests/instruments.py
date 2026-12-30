"""Measure presentation hitches from a physical iPhone's Time Profiler recording."""

import json
import os
import re
import subprocess
import xml.etree.ElementTree as ET

MS = 1_000_000  # Instruments exports nanoseconds.
TABLES = ("hitches", "time-profile", "potential-hangs")


def xctrace(*args, folder):
    env = os.environ.copy()
    if "INSTRUMENTS_DEVELOPER_DIR" in env:
        env["DEVELOPER_DIR"] = env["INSTRUMENTS_DEVELOPER_DIR"]
    with (folder / "instruments.log").open("a") as log:
        subprocess.run(["xcrun", "xctrace", *args], check=True, stdout=log, stderr=subprocess.STDOUT, env=env)


def record(folder, udid, pid, seconds):
    options = folder / "recording-options.json"
    options.write_text(json.dumps({"Hangs": {"detectPriorityInversions": False, "hangsThreshold": 33}}))
    xctrace("record", "--device", udid, "--attach", str(pid), "--template", "Time Profiler",
            "--instrument", "Hitches", "--time-limit", f"{seconds}s", "--recording-options", options,
            "--output", folder / "capture.trace", "--no-prompt", folder=folder)


def export(folder):
    source = folder / "capture.trace"
    xctrace("export", "--input", source, "--toc", "--output", folder / "toc.xml", folder=folder)
    selector = " or ".join(f'@schema="{name}"' for name in TABLES)
    xctrace("export", "--input", source, "--xpath", f'/trace-toc/run[@number="1"]/data/table[{selector}]',
            "--output", folder / "samples.xml", folder=folder)


def measure(folder, pid, commit_symbol, expected):
    toc = ET.parse(folder / "toc.xml")
    target = toc.find("run/info/target/process")
    if target is None or target.get("pid") != str(pid):
        raise ValueError("Instruments attached to a different process")
    tables = [t.get("schema") for t in toc.findall("run/data/table")]
    samples = ET.parse(folder / "samples.xml")
    # Composite exports identify each table by its one-based index in the table of contents.
    data = {}
    for node in samples.findall("node"):
        index = int(re.search(r"table\[(\d+)\]", node.attrib["xpath"])[1])
        data[tables[index - 1]] = node.findall("row")
    if not all(name in data for name in TABLES):
        raise ValueError("Incomplete Instruments export. Check Time Profiler, Hitches and Hangs.")
    refs = {el.get("id"): el for el in samples.iter() if el.get("id")}

    def resolve(el):
        return refs[el.get("ref")] if "ref" in el.attrib else el

    def number(el):
        return int(resolve(el).text)

    def label(el):
        return resolve(el).get("fmt", "")

    def is_app(el):
        return label(el).endswith(f"({pid})")

    commits = []
    last = 0
    for row in data["time-profile"]:
        if not is_app(row[2]):
            continue
        stack = [resolve(frame).get("name", "") for frame in resolve(row[6])]
        if "Main Thread" not in label(row[1]) and not any("UIApplicationMain" in f for f in stack):
            continue
        last = max(last, number(row[0]))
        if any(commit_symbol in frame for frame in stack):
            commits.append(number(row[0]))
    # Adjacent samples of one synchronous call belong to the same gesture.
    commits.sort()
    starts = [t for i, t in enumerate(commits) if i == 0 or t - commits[i - 1] > 600 * MS]
    if len(starts) != expected or last < starts[-1] + 900 * MS:
        raise ValueError(f"Expected {expected} complete {commit_symbol} windows, found {len(starts)} starts. Check trace duration and symbols.")
    # In the Hitches table the fourth column is "Is System". Only count app frames.
    hitches = [(number(r[0]), number(r[1])) for r in data["hitches"] if is_app(r[2]) and number(r[3]) == 0]
    delays = [(number(r[0]), number(r[1]), label(r[2])) for r in data["potential-hangs"] if is_app(r[4])]
    rows = []
    for start in starts:
        end = start + 200 * MS
        durations = [d for t, d in hitches if start <= t < end]
        later = [d for t, d in hitches if end <= t < start + 900 * MS]
        rows.append({
            "hitches": len(durations), "total_hitch_ms": sum(durations) / MS,
            "max_hitch_ms": max(durations, default=0) / MS,
            "later_hitches": len(later), "later_hitch_ms": sum(later) / MS,
            "hangs": sum("Hang" in kind for t, d, kind in delays if t < start + 900 * MS and t + d > start),
            "delays": sum("Delay" in kind or "Unresponsiveness" in kind for t, d, kind in delays if t < end and t + d > start),
        })
    return rows
