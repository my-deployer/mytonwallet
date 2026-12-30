"""Install, seed and read the isolated Release app on either kind of destination."""

import json
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import time

ROOT = Path(__file__).resolve().parents[4]
ACCOUNTS = Path(__file__).with_name("accounts.json")
BUNDLE = "org.mytonwallet.qa.uiperformance"
LEGACY_BUNDLE = "org.mytonwallet.qa.switchbench"
XCODE = [
    "dev/iosXcodebuild.sh", "-workspace", "mobile/ios/App/App.xcworkspace",
    "-configuration", "Release", "-skipMacroValidation", "-skipPackageUpdates",
]


def capture(*args):
    return subprocess.check_output(["xcrun", *args], text=True).strip()


def build(destination, simulator, output):
    # Keep the regular app's URL schemes and shared containers out of the test install.
    info = plistlib.loads((ROOT / "mobile/ios/App/App/Resources/MyWallet/MyWallet_AirOnly-Info.plist").read_bytes())
    info["CFBundleDisplayName"] = "UI Bench"
    info.pop("CFBundleURLTypes", None)
    (output / "Info.plist").write_bytes(plistlib.dumps(info))
    (output / "Empty.entitlements").write_bytes(plistlib.dumps({}))
    log = output / "build.log"
    with log.open("w") as stream:
        result = subprocess.run([
            *XCODE, "-scheme", "MyWallet_AirOnly", "-destination", destination,
            f"AIR_ONLY_BUNDLE_ID={BUNDLE}", f"CODE_SIGN_ENTITLEMENTS={output / 'Empty.entitlements'}",
            f"AIR_ONLY_INFOPLIST_FILE={output / 'Info.plist'}", "SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) HOME_FRAME_PROBE",
            "DEBUG_INFORMATION_FORMAT=dwarf-with-dsym", "build",
        ], cwd=ROOT, stdout=stream, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(f"Release build failed. See {log}")
    with log.open() as stream:
        derived = next(line.split(": ", 1)[1].strip() for line in stream if line.startswith("DerivedData: "))
    platform = "iphonesimulator" if simulator else "iphoneos"
    return Path(derived) / "Build/Products" / f"Release-{platform}" / "My Wallet_AirOnly.app"


def verify_product(product):
    info = plistlib.loads((product / "Info.plist").read_bytes())
    if info["CFBundleIdentifier"] != BUNDLE or info.get("CFBundleURLTypes"):
        raise ValueError("Expected the dedicated UI Bench build")
    # Inspect the signed product, including builds supplied with --product.
    subprocess.run(["codesign", "--verify", product], check=True)
    signed = subprocess.run(["codesign", "--display", "--entitlements", "-", "--xml", product],
                            check=True, capture_output=True)
    entitlements = plistlib.loads(signed.stdout)
    app_id = entitlements.get("application-identifier")
    if app_id and app_id.partition(".")[2] != BUNDLE:
        raise ValueError("Unexpected UI Bench signing identifier")
    groups = entitlements.get("keychain-access-groups", [])
    if entitlements.get("com.apple.security.application-groups") or (groups and (not app_id or groups != [app_id])):
        raise ValueError("UI Bench must not share app or keychain groups")


class Bench:
    def __init__(self, udid, simulator, foreground):
        self.udid = udid
        self.simulator = simulator
        self.standard = foreground is None
        self.bundle = BUNDLE if self.standard else LEGACY_BUNDLE
        self.destination = f"platform={'iOS Simulator' if simulator else 'iOS'},id={udid}"
        self.domain = ["--device", udid, "--domain-type", "appDataContainer", "--domain-identifier", self.bundle]
        self.pid = foreground

    def model_and_os(self):
        if self.simulator:
            return (capture("simctl", "getenv", self.udid, "SIMULATOR_MODEL_IDENTIFIER"),
                    capture("simctl", "getenv", self.udid, "SIMULATOR_RUNTIME_VERSION"))
        info = json.loads(capture("devicectl", "device", "info", "details", "--quiet", "--device", self.udid, "--json-output", "-"))
        device = info["result"]
        return device["hardwareProperties"]["productType"], device["deviceProperties"]["osVersionNumber"]

    def prepare(self, product, output):
        if not self.standard:
            return
        if product is None:
            product = build(self.destination, self.simulator, output)
        verify_product(product)
        flags = ["-HomeFrameProbe", "YES", "-HomeTrace", "NO", "-walletCardTopLine", "wallet-name"]
        if self.simulator:
            capture("simctl", "install", self.udid, product)
            destination = self.container() / "Documents/views.json"
            shutil.copyfile(ACCOUNTS, destination)
            result = capture("simctl", "launch", "--terminate-running-process", self.udid, self.bundle, *flags)
            self.pid = int(result.rsplit(":", 1)[1])
        else:
            capture("devicectl", "device", "install", "app", "--device", self.udid, product)
            capture("devicectl", "device", "copy", "to", *self.domain, "--source", ACCOUNTS, "--destination", "Documents/views.json")
            launch = output / "launch.json"
            capture("devicectl", "device", "process", "launch", "--device", self.udid, "--terminate-existing",
                    "--json-output", launch, self.bundle, *flags)
            self.pid = json.loads(launch.read_text())["result"]["process"]["processIdentifier"]
        # The app consumes the request only after verifying all four view accounts.
        deadline = time.monotonic() + 60
        while "views.json" in self.files("Documents"):
            if time.monotonic() >= deadline:
                raise RuntimeError("UI Bench could not verify the accounts. Check connectivity and the test container.")
            time.sleep(1)
        time.sleep(5)  # Let startup and the initial Home probe settle before XCTest.

    def container(self):
        return Path(capture("simctl", "get_app_container", self.udid, self.bundle, "data"))

    def files(self, folder):
        if self.simulator:
            return {p.name for p in (self.container() / folder).iterdir()}
        listing = capture("devicectl", "device", "info", "files", "--quiet", *self.domain, "--subdirectory", folder,
                          "--no-recurse", "--json-output", "-")
        return {f["name"] for f in json.loads(listing)["result"]["files"]}

    def probes(self):
        return {name for name in self.files("tmp") if re.fullmatch(rf"home-frames-{self.pid}-\d+\.json", name)}

    def collect(self, previous, folder):
        files = []
        for name in sorted(self.probes() - previous, key=lambda n: int(Path(n).stem.split("-")[-1])):
            path = folder / name
            if self.simulator:
                shutil.copyfile(self.container() / "tmp" / name, path)
            else:
                capture("devicectl", "device", "copy", "from", *self.domain, "--source", "tmp/" + name, "--destination", path)
            files.append(path)
        return files
