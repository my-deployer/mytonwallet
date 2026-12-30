"""Expanded card swipes, measured from the first Home account commit."""

import json
import math

TEST = "AccountSwitchPerformanceTests/testExpandedCardRoundTrip"
TRACE_SECONDS = 26
COMMIT = "HomeVC.commitAccountTransition"
ROUTE = (1, 2, 3, 4, 3, 2, 1)


def duration_ms(events, starts, end, commit):
    """Count synchronous work begun in the first 200 ms, even if it ends later."""
    total = 0.0
    start = None
    for event in events:
        if event["name"] in starts and commit <= event["at_ms"] < commit + 200:
            start = event["at_ms"]
        elif event["name"] == end and start is not None:
            total += event["at_ms"] - start
            start = None
    if start is not None:
        raise ValueError(f"Missing {end} event")
    return round(total, 2)


def measure(files):
    switches = []
    rebuilds = 0
    for path in files:
        probe = json.loads(path.read_text())
        rebuilds += sum(event["name"].endswith(".rebuild") for event in probe["events"])
        previous_end = 0
        samples = probe["frames"]
        if not samples or any(not all(map(math.isfinite, frame)) or frame[1] <= 0 or frame[2] <= 0 for frame in samples):
            raise ValueError("Invalid display-link sample")
        if any(a[0] >= b[0] for a, b in zip(samples, samples[1:])):
            raise ValueError("Frame timestamps are out of order")
        if not probe["commits_ms"]:
            raise ValueError("Unexpected gesture without an account commit")
        for commit in probe["commits_ms"]:
            frames = [f for f in samples if commit <= f[0] < commit + 200]
            if commit < previous_end or not frames or samples[-1][0] < commit + 900:
                raise ValueError("Missing frame data for the 900 ms after an account commit")
            window = [e for e in probe["events"] if commit <= e["at_ms"] < commit + 200]
            events = [e["name"] for e in window]

            def first_ms(name):
                return next((round(e["at_ms"] - commit, 2) for e in window if e["name"] == name), None)

            gaps = [interval - budget for _, interval, budget, _ in frames if interval > 1.5 * budget]
            later_gaps = sum(
                interval > 1.5 * budget for t, interval, budget, _ in samples if commit + 200 <= t < commit + 900
            )
            switches.append({
                "callback_gaps": len(gaps),
                "peak_interval_ms": round(max(f[1] for f in samples if previous_end <= f[0] < commit + 900), 2),
                "max_interval_ms": round(max(f[1] for f in frames), 2),
                "assets_prepared_ms": first_ms("assets.prepared"),
                "first_apply_ms": first_ms("snapshot.applied"),
                "theme_begin_ms": first_ms("theme.begin"),
                "theme_end_ms": first_ms("theme.end"),
                "addon_rebuilds": sum(name.endswith(".rebuild") and name != "futures.rebuild" for name in events),
                "futures_rebuilds": events.count("futures.rebuild"),
                "replacements": events.count("snapshot.replace"),
                "refreshes": events.count("snapshot.refresh"),
                "snapshot_apply_ms": duration_ms(
                    probe["events"], ("snapshot.replace", "snapshot.refresh"), "snapshot.applied", commit,
                ),
                "theme_ms": duration_ms(probe["events"], ("theme.begin",), "theme.end", commit),
                "excess_ms": round(sum(gaps), 2),
                "later_gaps": later_gaps,
                "drag_gaps": sum(
                    interval > 1.5 * budget for t, interval, budget, _ in samples if previous_end <= t < commit
                ),
            })
            previous_end = commit + 900
    if len(switches) != len(ROUTE) - 1:
        raise ValueError(f"Expected six account commits, got {len(switches)}. Check the HomeFrameProbe flag and launch arguments.")
    if rebuilds:
        raise ValueError(f"Detected {rebuilds} hidden trading tab rebuilds during the round trip")
    return [
        {"from": start, "to": end, **row}
        for start, end, row in zip(ROUTE, ROUTE[1:], switches)
    ]
