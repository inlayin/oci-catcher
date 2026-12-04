#!/usr/bin/env python3
"""Validate release metadata and collect Tauri packages using the standard library."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SEMVER = re.compile(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?")


def project_version(root: Path) -> str:
    package = json.loads((root / "pc/package.json").read_text(encoding="utf-8"))
    lock = json.loads((root / "pc/package-lock.json").read_text(encoding="utf-8"))
    tauri = json.loads((root / "pc/src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    cargo = tomllib.loads((root / "pc/src-tauri/Cargo.toml").read_text(encoding="utf-8"))
    cargo_lock = tomllib.loads((root / "pc/src-tauri/Cargo.lock").read_text(encoding="utf-8"))
    own_crate = next(p for p in cargo_lock["package"] if p["name"] == cargo["package"]["name"])
    versions = {
        "package.json": package["version"], "package-lock.json": lock["version"],
        "package-lock.json packages[root]": lock["packages"][""]["version"],
        "tauri.conf.json": tauri["version"], "Cargo.toml": cargo["package"]["version"],
        "Cargo.lock": own_crate["version"],
    }
    if len(set(versions.values())) != 1:
        raise ValueError(f"Version files disagree: {versions}")
    version = package["version"]
    if not SEMVER.fullmatch(version):
        raise ValueError(f"Not a semantic version: {version}")
    return version


def metadata(root: Path, tag: str | None = None) -> dict[str, str]:
    version = project_version(root)
    expected = f"v{version}"
    if tag is not None and tag != expected:
        raise ValueError(f"Tag {tag!r} must match the application version: {expected}")
    return {"version": version, "tag": expected, "prerelease": str("-" in version.split("+")[0]).lower()}


def checksum_manifest(directory: Path, name: str = "SHA256SUMS.txt") -> Path:
    files = sorted(p for p in directory.iterdir() if p.is_file() and not p.name.startswith("SHA256SUMS"))
    if not files:
        raise ValueError(f"No release artifacts found in {directory}")
    manifest = directory / name
    lines = []
    for path in files:
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        lines.append(f"{digest}  {path.name}\n")
    manifest.write_text("".join(lines), encoding="utf-8", newline="\n")
    return manifest


def unique_bundle(target: Path, folder: str, pattern: str) -> Path:
    matches = sorted((target / "bundle" / folder).glob(pattern))
    if len(matches) != 1 or not matches[0].is_file() or matches[0].stat().st_size == 0:
        raise ValueError(f"Expected exactly one nonempty bundle/{folder}/{pattern}, got {matches}")
    return matches[0]


def package_artifacts(root: Path, target: Path, output: Path, platform: str, arch: str = "x64") -> list[Path]:
    if platform not in {"windows", "linux", "macos"} or arch not in {"x64", "arm64"}:
        raise ValueError("Unsupported platform or architecture")
    if platform != "macos" and arch != "x64":
        raise ValueError("Windows and Linux builds currently require x64")
    version = project_version(root)
    if output.exists() and any(output.iterdir()):
        raise ValueError(f"Output directory must be empty: {output}")
    output.mkdir(parents=True, exist_ok=True)
    prefix = f"OCI-Arm-Catcher_{version}_{platform}-{arch}"
    if platform == "windows":
        binaries = [(unique_bundle(target, "nsis", "*.exe"), f"{prefix}-setup.exe"),
                    (unique_bundle(target, "msi", "*.msi"), f"{prefix}-setup.msi")]
        executable = target / "oci-arm-catcher-pc.exe"
        if not executable.is_file() or executable.stat().st_size == 0:
            raise ValueError(f"Missing Windows executable: {executable}")
        portable = output / f"{prefix}-portable.zip"
        with zipfile.ZipFile(portable, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.write(executable, "OCI-Arm-Catcher.exe")
            archive.write(root / "README.md", "README.md")
            archive.write(root / "LICENSE", "LICENSE")
            archive.writestr("START-HERE.txt", (
                f"OCI Arm Catcher {version} - Windows x64\n\n"
                "Extract the ZIP before opening OCI-Arm-Catcher.exe.\n"
                "Requires Windows 10/11 and Microsoft Edge WebView2 Runtime.\n"
                "WebView2: https://developer.microsoft.com/microsoft-edge/webview2/\n"
                "No app installer is required. Settings and OCI credentials remain in\n"
                "your user profile, not inside this folder. See README.md for setup.\n"
            ))
    elif platform == "macos":
        binaries = [(unique_bundle(target, "dmg", "*.dmg"), f"{prefix}.dmg")]
    else:
        binaries = [(unique_bundle(target, "deb", "*.deb"), f"{prefix}.deb"),
                    (unique_bundle(target, "rpm", "*.rpm"), f"{prefix}.rpm"),
                    (unique_bundle(target, "appimage", "*.AppImage"), f"{prefix}.AppImage")]
    for source, name in binaries:
        shutil.copy2(source, output / name)
    checksum_manifest(output, f"SHA256SUMS-{platform}-{arch}.txt")
    return sorted(output.iterdir())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    meta = sub.add_parser("metadata")
    meta.add_argument("--tag")
    meta.add_argument("--github-output", action="store_true")
    package = sub.add_parser("package")
    package.add_argument("--platform", required=True, choices=["windows", "linux", "macos"])
    package.add_argument("--arch", choices=["x64", "arm64"], default="x64")
    package.add_argument("--target-dir", type=Path, default=ROOT / "pc/src-tauri/target/release")
    package.add_argument("--output-dir", type=Path, default=ROOT / "release-artifacts")
    checksum = sub.add_parser("checksums")
    checksum.add_argument("--directory", type=Path, default=ROOT / "release-artifacts")
    args = parser.parse_args()
    if args.command == "metadata":
        result = metadata(ROOT, args.tag)
        if args.github_output:
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.writelines(f"{key}={value}\n" for key, value in result.items())
        print(json.dumps(result, indent=2))
    elif args.command == "package":
        for path in package_artifacts(ROOT, args.target_dir, args.output_dir, args.platform, args.arch):
            print(path)
    else:
        print(checksum_manifest(args.directory))


if __name__ == "__main__":
    main()
