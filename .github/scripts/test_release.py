import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

import release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "pc/src-tauri").mkdir(parents=True)
        self.write_versions("1.2.3")
        (self.root / "README.md").write_text("Fixture documentation", encoding="utf-8")
        (self.root / "LICENSE").write_text("MIT", encoding="utf-8")
        self.target = self.root / "target/release"
        self.output = self.root / "artifacts"

    def write_versions(self, version):
        (self.root / "pc/package.json").write_text(json.dumps({"version": version}))
        (self.root / "pc/package-lock.json").write_text(json.dumps({"version": version, "packages": {"": {"version": version}}}))
        (self.root / "pc/src-tauri/tauri.conf.json").write_text(json.dumps({"version": version}))
        (self.root / "pc/src-tauri/Cargo.toml").write_text(f'[package]\nname = "oci-arm-catcher-pc"\nversion = "{version}"\n')
        (self.root / "pc/src-tauri/Cargo.lock").write_text(f'[[package]]\nname = "oci-arm-catcher-pc"\nversion = "{version}"\n')

    def bundle(self, folder, name, data=b"test-installer"):
        directory = self.target / "bundle" / folder
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / name
        path.write_bytes(data)
        return path

    def test_tag_must_match_all_version_files(self):
        self.assertEqual(release.metadata(self.root, "v1.2.3")["prerelease"], "false")
        with self.assertRaises(ValueError):
            release.metadata(self.root, "v1.2.4")
        (self.root / "pc/package.json").write_text('{"version":"1.2.4"}')
        with self.assertRaises(ValueError):
            release.metadata(self.root)

    def test_prerelease_is_detected(self):
        self.write_versions("1.2.3-rc.1")
        self.assertEqual(release.metadata(self.root)["prerelease"], "true")

    def test_windows_zip_contains_app_and_instructions_not_the_installer(self):
        self.bundle("nsis", "setup.exe")
        self.bundle("msi", "setup.msi")
        (self.target / "oci-arm-catcher-pc.exe").write_bytes(b"executable")
        files = release.package_artifacts(self.root, self.target, self.output, "windows")
        self.assertEqual(len(files), 4)
        archive = next(self.output.glob("*.zip"))
        with zipfile.ZipFile(archive) as package:
            self.assertEqual(set(package.namelist()), {"OCI-Arm-Catcher.exe", "README.md", "LICENSE", "START-HERE.txt"})
            self.assertEqual(package.read("OCI-Arm-Catcher.exe"), b"executable")
            self.assertIn(b"WebView2", package.read("START-HERE.txt"))
        self.verify_manifest(self.output / "SHA256SUMS-windows-x64.txt")

    def test_missing_package_fails_instead_of_uploading_incomplete_release(self):
        self.bundle("nsis", "setup.exe")
        with self.assertRaises(ValueError):
            release.package_artifacts(self.root, self.target, self.output, "windows")

    def test_ambiguous_or_empty_bundles_are_rejected(self):
        self.bundle("deb", "first.deb")
        self.bundle("deb", "second.deb")
        with self.assertRaises(ValueError):
            release.unique_bundle(self.target, "deb", "*.deb")
        self.bundle("rpm", "empty.rpm", b"")
        with self.assertRaises(ValueError):
            release.unique_bundle(self.target, "rpm", "*.rpm")

    def test_linux_collects_all_three_formats(self):
        for folder, name in [("deb", "test.deb"), ("rpm", "test.rpm"), ("appimage", "test.AppImage")]:
            self.bundle(folder, name)
        release.package_artifacts(self.root, self.target, self.output, "linux")
        self.assertTrue((self.output / "OCI-Arm-Catcher_1.2.3_linux-x64.AppImage").exists())
        self.verify_manifest(self.output / "SHA256SUMS-linux-x64.txt")
        combined = release.checksum_manifest(self.output)
        self.assertEqual(len(combined.read_text().splitlines()), 3)
        self.assertNotIn("SHA256SUMS-linux", combined.read_text())

    def test_macos_collects_dmg_for_both_architectures_without_name_collisions(self):
        self.bundle("dmg", "OCI Arm Catcher.dmg")
        for arch in ["x64", "arm64"]:
            output = self.output / arch
            release.package_artifacts(self.root, self.target, output, "macos", arch)
            self.assertTrue((output / f"OCI-Arm-Catcher_1.2.3_macos-{arch}.dmg").exists())
            self.verify_manifest(output / f"SHA256SUMS-macos-{arch}.txt")

    def test_macos_requires_a_dmg_and_rejects_unknown_architectures(self):
        with self.assertRaises(ValueError):
            release.package_artifacts(self.root, self.target, self.output, "macos", "arm64")
        with self.assertRaises(ValueError):
            release.package_artifacts(self.root, self.target, self.output, "macos", "universal")
        with self.assertRaises(ValueError):
            release.package_artifacts(self.root, self.target, self.output, "linux", "arm64")

    def test_existing_output_is_not_silently_overwritten(self):
        self.output.mkdir()
        (self.output / "keep.txt").write_text("keep")
        with self.assertRaises(ValueError):
            release.package_artifacts(self.root, self.target, self.output, "linux")
        self.assertEqual((self.output / "keep.txt").read_text(), "keep")

    def test_empty_checksum_directory_fails(self):
        self.output.mkdir()
        with self.assertRaises(ValueError):
            release.checksum_manifest(self.output)

    def verify_manifest(self, manifest):
        for line in manifest.read_text().splitlines():
            expected, name = line.split("  ", 1)
            self.assertEqual(expected, hashlib.sha256((manifest.parent / name).read_bytes()).hexdigest())


if __name__ == "__main__":
    unittest.main()
