"""Small worked examples for the same analysis used by live runs."""

import contextlib
import csv
import io
import json
from pathlib import Path
import plistlib
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import account_switch
import bench
import instruments
import run


class PerformanceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def test_prebuilt_app_may_only_access_its_own_groups(self):
        (self.folder / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": bench.BUNDLE}))
        own = "TEAM.org.mytonwallet.qa.uiperformance"
        shared = "TEAM.org.mytonwallet.app"
        with patch("subprocess.run") as codesign:
            for signed in [{}, {"application-identifier": own, "keychain-access-groups": [own]}]:
                codesign.return_value.stdout = plistlib.dumps(signed)
                bench.verify_product(self.folder)
            for signed in [
                {"com.apple.security.application-groups": ["group.org.mytonwallet.app"]},
                {"keychain-access-groups": [shared]},
                {"application-identifier": own, "keychain-access-groups": [own, shared]},
                {"application-identifier": shared, "keychain-access-groups": [shared]},
            ]:
                codesign.return_value.stdout = plistlib.dumps(signed)
                with self.assertRaises(ValueError):
                    bench.verify_product(self.folder)

    def test_standard_fixture_has_four_distinct_view_wallets(self):
        accounts = json.loads(Path(__file__).with_name("accounts.json").read_text())
        self.assertEqual([a["name"] for a in accounts], ["Wallet 1", "Wallet 2", "Wallet 3", "Wallet 4"])
        self.assertEqual(len({a["accentColorIndex"] for a in accounts}), 4)
        addresses = set()
        for account in accounts:
            self.assertEqual(set(account), {"name", "addressByChain", "accentColorIndex"})
            wallet = set(account["addressByChain"].values())
            self.assertTrue(wallet and all(wallet))
            self.assertTrue(addresses.isdisjoint(wallet))
            addresses.update(wallet)

    def probes(self, events=(), end=1000):
        # The commit is at 100. A gap exactly at 300 belongs to the later window.
        probe = {
            "commits_ms": [100],
            "frames": [[60, 20, 10, 0], [100, 15, 10, 0], [150, 30, 10, 0], [300, 20, 10, 0], [end, 10, 10, 0]],
            "events": [{"name": event, "at_ms": t} for event, t in events],
        }
        paths = []
        for i in range(6):
            path = self.folder / f"{i}.json"
            path.write_text(json.dumps(probe))
            paths.append(path)
        return paths

    def test_round_trip_and_timing_windows(self):
        rows = account_switch.measure(self.probes([
            ("assets.prepared", 105), ("theme.begin", 115), ("theme.end", 120),
            ("snapshot.replace", 125), ("snapshot.applied", 135),
            ("snapshot.refresh", 290), ("snapshot.applied", 302),
        ]))
        self.assertEqual([(r["from"], r["to"]) for r in rows], [(1, 2), (2, 3), (3, 4), (4, 3), (3, 2), (2, 1)])
        row = rows[0]
        self.assertEqual((row["drag_gaps"], row["callback_gaps"], row["later_gaps"]), (1, 1, 1))
        self.assertEqual(row["excess_ms"], 20)
        self.assertEqual(row["snapshot_apply_ms"], 22)
        self.assertEqual(row["first_apply_ms"], 35)
        self.assertEqual(row["theme_ms"], 5)

    def test_incomplete_or_invalid_run_fails(self):
        with self.assertRaisesRegex(ValueError, "six account commits"):
            account_switch.measure(self.probes()[:5])
        with self.assertRaisesRegex(ValueError, "900 ms"):
            account_switch.measure(self.probes(end=999))
        with self.assertRaisesRegex(ValueError, "snapshot.applied"):
            account_switch.measure(self.probes([("snapshot.replace", 120)]))
        with self.assertRaisesRegex(ValueError, "hidden trading"):
            account_switch.measure(self.probes([("futures.rebuild", 500)]))

    def test_budget_counts_all_windows_and_preserves_results_on_failure(self):
        args = SimpleNamespace(scenario="account-switch", device=None, foreground=None, addon_tab="trading",
                               warmups=1, passes=1, baseline=None, max_gaps=18, max_interval_ms=30, instruments=False, output=self.folder)
        rows = account_switch.measure(self.probes())
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(run.report(rows, args, "iPhone18,3", "27.3"), 0)
            args.max_gaps = 17
            self.assertEqual(run.report(rows, args, "iPhone18,3", "27.3"), 1)
        result = json.loads((self.folder / "summary.json").read_text())
        self.assertEqual(result["gaps"], 18)
        self.assertNotIn("total_hitch_ms", result)
        with (self.folder / "swipes.csv").open() as stream:
            self.assertEqual(len(list(csv.DictReader(stream))), 6)

    def test_baseline_requires_matching_runs_and_charges_deferred_hitches(self):
        args = SimpleNamespace(scenario="account-switch", device="phone", foreground=None, addon_tab="trading",
                               warmups=1, passes=1, baseline=None, max_gaps=None, max_interval_ms=100,
                               instruments=True, max_hitch_ms=None, output=self.folder)
        self.trace()
        timing, = instruments.measure(self.folder, 42, account_switch.COMMIT, 1)
        rows = [{**r, **timing} for r in account_switch.measure(self.probes())]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(run.report(rows, args, "iPhone18,3", "27.3"), 0)
            args.baseline = self.folder / "before.json"
            (self.folder / "summary.json").rename(args.baseline)
            with self.assertRaisesRegex(ValueError, "different scenario"):
                run.report(rows, args, "iPhone18,3", "27.1")
            rows[-1]["later_hitch_ms"] = 24
            self.assertEqual(run.report(rows, args, "iPhone18,3", "27.3"), 1)
            result = json.loads((self.folder / "summary.json").read_text())
            self.assertEqual(result["limits"]["combined_hitch_ms"], 144)
            self.assertEqual(result["delta"]["combined_hitch_ms"], 8)
            args.max_hitch_ms = 152
            self.assertEqual(run.report(rows, args, "iPhone18,3", "27.3"), 0)

    def trace(self, last=1_900_000_000):
        (self.folder / "toc.xml").write_text("""
        <trace-toc><run><info><target><process pid="42"/></target></info><data>
          <table schema="time-profile"/><table schema="hitches"/><table schema="potential-hangs"/>
        </data></run></trace-toc>""")
        (self.folder / "samples.xml").write_text(f"""
        <trace-query-result>
          <node xpath="/data/table[1]">
            <row><t>1000000000</t><thread id="1" fmt="Main Thread"/><process id="2" fmt="App (42)"/>
              <core/><state/><weight/><bt id="3"><frame name="HomeVC.commitAccountTransition()"/></bt></row>
            <row><t>1001000000</t><thread ref="1"/><process ref="2"/><core/><state/><weight/><bt ref="3"/></row>
            <row><t>{last}</t><thread ref="1"/><process ref="2"/><core/><state/><weight/><bt/></row>
          </node>
          <node xpath="/data/table[2]">
            <row><t>999000000</t><d>20000000</d><process ref="2"/><flag>0</flag></row>
            <row><t>1000000000</t><d>30000000</d><process fmt="Other (142)"/><flag>0</flag></row>
            <row><t>1199000000</t><d>8000000</d><process ref="2"/><flag>0</flag></row>
            <row><t>1200000000</t><d>16000000</d><process ref="2"/><flag>0</flag></row>
          </node>
          <node xpath="/data/table[3]">
            <row><t>990000000</t><d>35000000</d><kind fmt="Potential Interaction Delay"/><thread ref="1"/><process ref="2"/></row>
          </node>
        </trace-query-result>""")

    def test_trace_counts_full_app_hitches_once(self):
        self.trace()
        row, = instruments.measure(self.folder, 42, account_switch.COMMIT, 1)
        self.assertEqual((row["hitches"], row["total_hitch_ms"], row["later_hitch_ms"]), (1, 8, 16))
        self.assertEqual((row["delays"], row["hangs"]), (1, 0))
        with self.assertRaisesRegex(ValueError, "different process"):
            instruments.measure(self.folder, 43, account_switch.COMMIT, 1)
        with self.assertRaisesRegex(ValueError, "complete"):
            instruments.measure(self.folder, 42, account_switch.COMMIT, 6)

    def test_trace_cannot_pass_as_zero_if_truncated_or_missing_hitches(self):
        self.trace(last=1_899_000_000)
        with self.assertRaisesRegex(ValueError, "complete"):
            instruments.measure(self.folder, 42, account_switch.COMMIT, 1)
        self.trace()
        toc = self.folder / "toc.xml"
        toc.write_text(toc.read_text().replace('schema="hitches"', 'schema="other"'))
        with self.assertRaisesRegex(ValueError, "Incomplete Instruments"):
            instruments.measure(self.folder, 42, account_switch.COMMIT, 1)
