#!/usr/bin/env python3
"""Run warm Release UI scenarios independently of the regular iOS test plans."""

import argparse
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time

import account_switch
from bench import ACCOUNTS, ROOT, XCODE, Bench
import instruments

SCENARIOS = {"account-switch": account_switch}


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--simulator", metavar="UDID", help="Booted iPhone simulator")
    target.add_argument("--device", metavar="UDID", help="Connected, unlocked iPhone")
    parser.add_argument("--output", type=Path, required=True, help="New results directory")
    parser.add_argument("--scenario", choices=SCENARIOS, default="account-switch")
    app = parser.add_mutually_exclusive_group()
    app.add_argument("--product", type=Path, help="Use a prebuilt UI Bench .app")
    app.add_argument("--foreground", type=int, metavar="PID", help="Use the already running private Switch Bench")
    # Add-on folders are absent from builds that ship without them.
    defaults = list(Path(__file__).parent.glob("*/default-addon.txt"))
    if len(defaults) > 1:
        parser.error("Only one add-on can supply the suite default")
    parser.add_argument("--addon-tab", default=defaults[0].read_text().strip() if defaults else "",
                        help="Required tab alongside Futures. Pass '' to omit.")
    parser.add_argument("--warmups", type=int, default=1)
    parser.add_argument("--passes", type=int, default=2)
    parser.add_argument("--instruments", action="store_true", help="Record Hitches and Time Profiler on iPhone")
    parser.add_argument("--baseline", type=Path, help="Reuse gap and hitch totals from a matching summary.json as budgets")
    parser.add_argument("--max-gaps", type=int, help="Total display-link gaps across measured passes")
    parser.add_argument("--max-interval-ms", type=float, default=100, help="Maximum display-link interval (default 100 ms)")
    parser.add_argument("--max-hitch-ms", type=float, help="Total hitch budget through 900 ms. Enables Instruments.")
    args = parser.parse_args()
    if args.max_hitch_ms is not None:
        args.instruments = True
    if args.instruments and not args.device:
        parser.error("Presentation hitch measurements require --device")
    if args.warmups < 0 or args.passes < 1:
        parser.error("Specify at least one measured pass and a nonnegative warm-up count")
    if args.foreground is not None and args.foreground <= 0:
        parser.error("--foreground requires a positive process ID")
    for value in (args.max_gaps, args.max_interval_ms, args.max_hitch_ms):
        if value is not None and (not math.isfinite(value) or value < 0):
            parser.error("Budgets must be finite and nonnegative")
    return args


def run_pass(bench, scenario, folder, addon, profile):
    folder.mkdir()
    previous = bench.probes()
    log = folder / "xcode.log"
    command = [
        *XCODE, "-scheme", "UIPerformanceTests", "-destination", bench.destination,
        "-parallel-testing-enabled", "NO", "-collect-test-diagnostics", "never",
        "-resultBundlePath", folder / "Run.xcresult", "-only-testing:UIPerformanceTests/" + scenario.TEST, "test",
    ]
    env = {
        **os.environ, "TEST_RUNNER_ACCOUNT_SWITCH_ADDON_TAB": addon,
        "TEST_RUNNER_UI_PERFORMANCE_STANDARD": "1" if bench.standard else "0",
        "TEST_RUNNER_UI_PERFORMANCE_PROFILE": "1" if profile else "0",
    }
    with log.open("w") as stream, subprocess.Popen(
        command, cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT,
    ) as driver:
        if profile:
            with log.open() as progress:
                while driver.poll() is None:
                    if "UIPerformance ready" in progress.read():
                        instruments.record(folder, bench.udid, bench.pid, scenario.TRACE_SECONDS)
                        break
                    time.sleep(0.1)
        if driver.wait() != 0:
            raise RuntimeError(f"UI test failed. See {log}")
    if "UIPerformance ready" not in log.read_text():
        raise ValueError(f"No measured gesture in {log}")
    rows = scenario.measure(bench.collect(previous, folder))
    if profile:
        instruments.export(folder)
        for row, timing in zip(rows, instruments.measure(folder, bench.pid, scenario.COMMIT, len(rows))):
            row.update(timing)
    return rows


def report(rows, args, model, os_version):
    summary = {
        "scenario": args.scenario,
        "revision": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "destination": "iPhone" if args.device else "simulator",
        "model": model, "os": os_version,
        "fixture": "private" if args.foreground else hashlib.sha256(ACCOUNTS.read_bytes()).hexdigest(),
        "addon_tab": args.addon_tab,
        "warmups": args.warmups, "passes": args.passes, "swipes": len(rows),
        "gaps": sum(r["drag_gaps"] + r["callback_gaps"] + r["later_gaps"] for r in rows),
        "peak_interval_ms": max(r["peak_interval_ms"] for r in rows),
    }
    limits = {"gaps": args.max_gaps, "peak_interval_ms": args.max_interval_ms}
    if args.instruments:
        for field in ("hitches", "total_hitch_ms", "later_hitches", "later_hitch_ms", "hangs", "delays"):
            summary[field] = sum(r[field] for r in rows)
        summary["max_hitch_ms"] = max(r["max_hitch_ms"] for r in rows)
        summary["combined_hitch_ms"] = summary["total_hitch_ms"] + summary["later_hitch_ms"]
        limits.update(hangs=0, combined_hitch_ms=args.max_hitch_ms)
    if args.baseline:
        previous = json.loads(args.baseline.read_text())
        profile = ("scenario", "destination", "model", "os", "fixture", "addon_tab", "warmups", "passes", "swipes")
        if previous.get("failures") != [] or any(previous.get(k) != summary[k] for k in profile):
            raise ValueError("Baseline failed or used a different scenario, destination, fixture or pass count")
        if args.instruments != ("combined_hitch_ms" in previous):
            raise ValueError("Use the same Instruments setting as the baseline")
        fields = ["gaps", "combined_hitch_ms"] if args.instruments else ["gaps"]
        summary["delta"] = {}
        for key in fields:
            value = previous[key]
            if not math.isfinite(value) or value < 0:
                raise ValueError(f"Invalid baseline for {key}")
            summary["delta"][key] = summary[key] - value
            if limits[key] is None:
                limits[key] = value
    summary["limits"] = {key: limit for key, limit in limits.items() if limit is not None}
    summary["failures"] = [
        f"{key} was {summary[key]:g}, allowed {limit:g}"
        for key, limit in summary["limits"].items() if summary[key] > limit
    ]
    with (args.output / "swipes.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    text = json.dumps(summary, indent=2, allow_nan=False)
    (args.output / "summary.json").write_text(text + "\n")
    print(text)
    return 1 if summary["failures"] else 0


def main():
    args = parse_args()
    args.output = args.output.resolve()
    args.output.mkdir(mode=0o700, parents=True)
    scenario = SCENARIOS[args.scenario]
    bench = Bench(args.simulator or args.device, bool(args.simulator), args.foreground)
    print("Preparing the Release app", file=sys.stderr)
    model, os_version = bench.model_and_os()
    bench.prepare(args.product, args.output)
    rows = []
    for index in range(-args.warmups, args.passes):
        name = f"warmup-{args.warmups + index + 1}" if index < 0 else f"pass-{index + 1}"
        print(f"{args.scenario} {name}", file=sys.stderr)
        measured = run_pass(bench, scenario, args.output / name, args.addon_tab, args.instruments and index >= 0)
        if index >= 0:
            rows.extend({"pass": index + 1, **row} for row in measured)
    return report(rows, args, model, os_version)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
