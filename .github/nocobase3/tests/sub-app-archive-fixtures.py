import gzip
import importlib.util
import io
import itertools
import json
import os
import subprocess
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("validator", Path(__file__).parents[1] / "validate-sub-app-archive.py")
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)

class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "app"
        (self.root / "storage/exports").mkdir(parents=True)
        self.archive = self.root / "storage/exports/dist.tar.gz"
        self.meta = {"name": "@nocobase/finder-smart-lab", "version": "0.2.3", "nocobase": {
            "tenantProtocol": 1, "portalEntitlements": 2, "tenantEnvFile": 1, "relocatable": True,
            "buildTarget": {"platform": "linux", "arch": "x64", "libc": "glibc", "nodeMajor": 24}}}
        (self.root / "package.json").write_text(json.dumps(self.meta))
        self.files = {path: b"fixture" for path in ["dist/server/standalone.js", "dist/cli/index.js",
                      "dist/client/index.html", "dist/variables.json", "config.example.yml",
                      "Dockerfile", "Dockerfile.dockerignore"]}
        self.portal_name = "@customer/meeting-room"
        self.portal_prefix = self.add_portal(self.portal_name)

    def add_portal(self, name, installed=False):
        prefix = f"dist/{'node_modules' if installed else 'vendor'}/{name}"
        self.meta.setdefault("dependencies", {})[name] = "1.0.0" if installed else f"file:./vendor/{name}"
        manifest = {"name": name, "version": "1.0.0", "nocobase": {
            "title": {"en-US": "Meeting"}, "portal": {"key": "meeting", "icon": "LayoutGrid", "tone": 1}},
            "exports": {entry: {"types": f"./lib/{file}.d.ts", "import": f"./lib/{file}.js"}
                        for entry, file in [("./server", "backend"), ("./client", "frontend"), ("./portal", "portal")]}}
        self.files[f"{prefix}/package.json"] = json.dumps(manifest).encode()
        for file in ["backend", "frontend", "portal"]:
            self.files[f"{prefix}/lib/{file}.js"] = b"throw new Error('must not execute');"
        return prefix

    def update_portal(self, transform):
        key = f"{self.portal_prefix}/package.json"
        manifest = json.loads(self.files[key])
        transform(manifest)
        self.files[key] = json.dumps(manifest).encode()

    def pack(self, extra=None):
        files = {**self.files, "dist/package.json": json.dumps(self.meta).encode()}
        with tarfile.open(self.archive, "w:gz") as bundle:
            for path, body in files.items():
                entry = tarfile.TarInfo(path)
                entry.size = len(body)
                bundle.addfile(entry, io.BytesIO(body))
            if extra is not None:
                bundle.addfile(extra)

    def test_complete(self):
        self.pack()
        result = validator.validate_archive(self.root)
        self.assertEqual(result["dependencies"], 1)
        self.assertEqual(result["name"], "@nocobase/finder-smart-lab")
        self.assertEqual(result["version"], "0.2.3")
        self.assertEqual(len(result["sha256"]), 64)

    def test_rejects_other_package_identities_in_source_and_archive(self):
        expected = "@nocobase/finder-smart-lab"
        for other in ["@nocobase/multi-tenant-sub-app", "@nocobase/multi-tenant-platform-app"]:
            for source_name, archive_name in [(other, expected), (expected, other), (other, other)]:
                with self.subTest(source=source_name, archive=archive_name):
                    (self.root / "package.json").write_text(json.dumps({"name": source_name, "version": "0.2.3"}))
                    self.meta["name"] = archive_name
                    self.pack()
                    with self.assertRaisesRegex(ValueError, "Wrong child archive name or version"):
                        validator.validate_archive(self.root)

    def test_rejects_source_archive_version_mismatch(self):
        (self.root / "package.json").write_text(json.dumps({"name": self.meta["name"], "version": "0.2.4"}))
        self.pack()
        with self.assertRaisesRegex(ValueError, "Wrong child archive name or version"):
            validator.validate_archive(self.root)

    def test_accepts_complete_legacy_capabilities_during_rollout(self):
        for new, old in [("tenantProtocol", "finderTenantProtocol"),
                         ("portalEntitlements", "finderPortalEntitlements"),
                         ("tenantEnvFile", "finderTenantEnvFile")]:
            self.meta["nocobase"][old] = self.meta["nocobase"].pop(new)
        self.pack()
        self.assertEqual(validator.validate_archive(self.root)["version"], "0.2.3")
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_rejects_incomplete_and_mixed_capability_groups(self):
        groups = [{"tenantProtocol": 1, "portalEntitlements": 2, "tenantEnvFile": 1},
                  {"finderTenantProtocol": 1, "finderPortalEntitlements": 2, "finderTenantEnvFile": 1}]
        fields = {**groups[0], **groups[1]}
        base = {key: value for key, value in self.meta["nocobase"].items() if key not in fields}
        # Exhaust every subset, including both complete groups and one stray alias.
        for selected in itertools.product((False, True), repeat=len(fields)):
            group = {key: value for (key, value), include in zip(fields.items(), selected) if include}
            if group in groups:
                continue
            with self.subTest(fields=list(group)):
                self.meta["nocobase"] = {**base, **group}
                self.pack()
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)

    def test_rejects_wrong_capability_versions_and_types_in_both_groups(self):
        groups = [{"tenantProtocol": 1, "portalEntitlements": 2, "tenantEnvFile": 1},
                  {"finderTenantProtocol": 1, "finderPortalEntitlements": 2, "finderTenantEnvFile": 1}]
        base = {key: value for key, value in self.meta["nocobase"].items() if key not in groups[0]}
        for group in groups:
            for key, expected in group.items():
                for value in [None, True, False, str(expected), 0, 7, 1.5, [], {}]:
                    with self.subTest(key=key, value=value):
                        self.meta["nocobase"] = {**base, **group, key: value}
                        self.pack()
                        with self.assertRaisesRegex(ValueError, "Wrong or missing tenant capability"):
                            validator.validate_archive(self.root)

    def test_rejects_invalid_application_nocobase_metadata(self):
        for value in [None, [], "metadata", 1, True]:
            with self.subTest(value=value):
                self.meta["nocobase"] = value
                self.pack()
                with self.assertRaisesRegex(ValueError, "Invalid application nocobase metadata"):
                    validator.validate_archive(self.root)
        del self.meta["nocobase"]
        self.pack()
        with self.assertRaises(ValueError):
            validator.validate_archive(self.root)

    def test_gate_rejects_mixed_capabilities_before_running_project_code(self):
        self.meta["nocobase"]["finderTenantProtocol"] = 1
        self.pack()
        result = self.run_gate()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "project-check-called").exists())

    def test_accepts_zero_portals_and_ignores_unreferenced_packages(self):
        self.meta["dependencies"] = {}
        self.pack()
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 0)
        self.files = {name: body for name, body in self.files.items() if not name.startswith("dist/vendor/")}
        self.pack()
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 0)

    def test_counts_declared_packages_not_names_or_legacy_ids(self):
        self.add_portal("@nocobase/app-portal-equipment")
        self.add_portal("custom-dashboard", installed=True)
        self.meta["nocobase"]["portals"] = [{"key": "not-a-package"}]
        self.meta["dependencies"]["@nocobase/app-portal-kit"] = "1.0.0"
        self.files["dist/node_modules/@nocobase/app-portal-kit/package.json"] = b'{"name":"@nocobase/app-portal-kit"}'
        self.pack()
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 4)

    def test_accepts_equipment_as_only_portal(self):
        self.meta["dependencies"] = {}
        self.files = {name: body for name, body in self.files.items() if not name.startswith("dist/vendor/")}
        self.add_portal("@nocobase/app-portal-equipment")
        self.pack()
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 1)

    def test_validates_portal_hardlinks(self):
        key = f"{self.portal_prefix}/lib/backend.js"
        del self.files[key]
        link = tarfile.TarInfo(key)
        link.type = tarfile.LNKTYPE
        link.linkname = f"{self.portal_prefix}/lib/frontend.js"
        self.pack(link)
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 1)
        installed = f"dist/node_modules/{self.portal_name}/package.json"
        link.name = installed
        link.linkname = f"{self.portal_prefix}/package.json"
        self.files[key] = b"fixture"
        for file in ["backend", "frontend", "portal"]:
            self.files[f"dist/node_modules/{self.portal_name}/lib/{file}.js"] = b"fixture"
        self.pack(link)
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 1)

    def test_rejects_missing_empty_and_oversized_manifests(self):
        key = f"{self.portal_prefix}/package.json"
        for body in [None, b"", b" " * (1024 * 1024 + 1), b"[]", b"invalid"]:
            with self.subTest(body_size=len(body) if body is not None else None):
                self.files.pop(key, None)
                if body is not None:
                    self.files[key] = body
                self.pack()
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)

    def test_leaves_plugin_schema_and_exports_to_the_required_project_check(self):
        # This is not protocol acceptance: the complete gate also runs the project.
        for portal in [None, [], {}, {"key": "meeting", "icon": "LayoutGrid", "tone": 1},
                       {"futurePluginContract": {"revision": 7}}]:
            with self.subTest(portal=portal):
                self.update_portal(lambda manifest: manifest.update(nocobase={"portal": portal}, exports={}))
                self.pack()
                self.assertEqual(validator.validate_archive(self.root)["dependencies"], 1)

    def test_rejects_conflicting_installed_and_vendor_declarations(self):
        key = f"dist/node_modules/{self.portal_name}/package.json"
        self.files[key] = json.dumps({"name": self.portal_name}).encode()
        self.pack()
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            validator.validate_archive(self.root)

    def test_rejects_opaque_metadata_conflicts_without_interpreting_plugin_fields(self):
        original = json.loads(self.files[f"{self.portal_prefix}/package.json"])
        installed = f"dist/node_modules/{self.portal_name}/package.json"
        for field, value in [("version", "2.0.0"), ("displayName", "Different"),
                             ("description", "Different"), ("nocobase", {"futureField": 1}),
                             ("nocobase", {**original["nocobase"], "portal": {
                                 **original["nocobase"]["portal"], "tone": True}})]:
            with self.subTest(field=field, value=value):
                self.files[installed] = json.dumps({**original, field: value}).encode()
                self.pack()
                with self.assertRaisesRegex(ValueError, "Conflicting"):
                    validator.validate_archive(self.root)

    def test_rejects_nonobject_package_metadata(self):
        for value in [None, [], "metadata", 1]:
            with self.subTest(value=value):
                self.update_portal(lambda manifest: manifest.update(nocobase=value))
                self.pack()
                with self.assertRaisesRegex(ValueError, "Invalid nocobase metadata"):
                    validator.validate_archive(self.root)

    def test_rejects_alternate_vendor_paths_that_the_project_does_not_scan(self):
        alternate = "dist/vendor/@customer/alias"
        for name, body in list(self.files.items()):
            if name.startswith(self.portal_prefix + "/"):
                self.files[name.replace(self.portal_prefix, alternate, 1)] = body
                del self.files[name]
        self.meta["dependencies"][self.portal_name] = "file:vendor/@customer/alias"
        self.pack()
        with self.assertRaisesRegex(ValueError, "noncanonical vendored dependency path"):
            validator.validate_archive(self.root)

    def test_rejects_bad_dependency_paths_and_types(self):
        for name, spec in [("../escape", "1.0.0"), (self.portal_name, None),
                           (self.portal_name, "file:/host"), (self.portal_name, "file:../host"),
                           (self.portal_name, "file:vendor/../../host")]:
            with self.subTest(name=name, spec=spec):
                self.meta["dependencies"] = {name: spec}
                self.pack()
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)

    def test_validates_optional_dependencies_when_present(self):
        self.meta["optionalDependencies"] = {"optional-native-addon": "1.0.0"}
        self.pack()
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 1)
        prefix = self.add_portal("@customer/optional", installed=True)
        self.meta["optionalDependencies"]["@customer/optional"] = self.meta["dependencies"].pop("@customer/optional")
        self.pack()
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 2)
        self.files[f"{prefix}/package.json"] = b"invalid"
        self.pack()
        with self.assertRaises(ValueError):
            validator.validate_archive(self.root)

    def test_rejects_directory_in_place_of_dependency_manifest(self):
        key = f"{self.portal_prefix}/package.json"
        del self.files[key]
        directory = tarfile.TarInfo(key)
        directory.type = tarfile.DIRTYPE
        self.pack(directory)
        with self.assertRaises(ValueError):
            validator.validate_archive(self.root)

    def test_accepts_only_safe_prior_regular_hardlinks(self):
        self.files["dist/shared"] = b"shared inode fixture"
        link = tarfile.TarInfo("dist/link")
        link.type = tarfile.LNKTYPE
        link.linkname = "dist/shared"
        self.pack(link)
        self.assertEqual(validator.validate_archive(self.root)["dependencies"], 1)
        for target in ["dist/link", "Dockerfile", "dist/missing", "../escape", "/host-secret", "dist/./shared"]:
            with self.subTest(target=target):
                link.linkname = target
                self.pack(link)
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)

    def test_rejects_bad_metadata(self):
        for key, value in [("name", "@nocobase/multi-tenant-platform-app"), ("version", "9.0.0")]:
            with self.subTest(key=key):
                old = self.meta[key]
                self.meta[key] = value
                self.pack()
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)
                self.meta[key] = old
        for key, value in [("platform", "darwin"), ("arch", "arm64"), ("libc", "musl"), ("nodeMajor", 22)]:
            with self.subTest(key=key):
                target = self.meta["nocobase"]["buildTarget"]
                old = target[key]
                target[key] = value
                self.pack()
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)
                target[key] = old

    def test_rejects_wrong_dependency_identity_without_plugin_metadata(self):
        self.update_portal(lambda manifest: manifest.update(name="wrong", nocobase={}))
        self.pack()
        with self.assertRaisesRegex(ValueError, "Wrong dependency identity"):
            validator.validate_archive(self.root)

    def test_paths_links_specials_duplicates_and_runtime_state(self):
        for name in ["dist/./client/index.html", "dist//client/index.html", "../escape", "/absolute", "dist/../../escape", "dist\\escape", "dist/.env", "dist/config.yml", "dist/storage/db"]:
            with self.subTest(path=name):
                self.pack(tarfile.TarInfo(name))
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)
        for kind in [tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE]:
            with self.subTest(kind=kind):
                link = tarfile.TarInfo("dist/link")
                link.type = kind
                link.linkname = "/host-secret"
                self.pack(link)
                with self.assertRaises(ValueError):
                    validator.validate_archive(self.root)
        self.pack(tarfile.TarInfo("dist/client/index.html"))
        with self.assertRaises(ValueError):
            validator.validate_archive(self.root)

    def test_rejects_path_symlinks_and_truncation(self):
        self.pack()
        raw = self.archive.read_bytes()
        self.archive.unlink()
        outside = Path(self.temp.name) / "outside"
        outside.write_bytes(raw)
        self.archive.symlink_to(outside)
        with self.assertRaises(ValueError):
            validator.validate_archive(self.root)
        self.archive.unlink()
        self.archive.write_bytes(raw[:-12])
        with self.assertRaises((ValueError, EOFError, gzip.BadGzipFile, tarfile.TarError)):
            validator.validate_archive(self.root)

    def run_gate(self, command="exit 0"):
        # A process double verifies orchestration, not the application's schema.
        bin_dir = Path(self.temp.name) / "bin"
        bin_dir.mkdir(exist_ok=True)
        pnpm = bin_dir / "pnpm"
        pnpm.write_text("#!/usr/bin/env bash\nset -euo pipefail\n"
                        "test \"$*\" = 'run check:portal-archive storage/exports/dist.tar.gz'\n"
                        "test -f package.json\ntest -f storage/exports/dist.tar.gz\n"
                        "printf '%s\\n' \"$PWD\" > project-check-called\n" + command + "\n")
        pnpm.chmod(0o700)
        env = {**os.environ, "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"}
        return subprocess.run(
            ["bash", str(Path(__file__).parents[1] / "check-sub-app-archive.sh"), str(self.root)],
            env=env, text=True, capture_output=True, timeout=15)

    def test_gate_runs_project_command_on_the_archive_in_the_source_checkout(self):
        self.pack()
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(Path((self.root / "project-check-called").read_text().strip()).resolve(), self.root.resolve())
        self.assertIn('"sha256":', result.stdout)

    def test_gate_propagates_missing_or_failing_project_command(self):
        self.pack()
        for status in (1, 23, 127):
            with self.subTest(status=status):
                result = self.run_gate(f"exit {status}")
                self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                self.assertNotIn('"sha256":', result.stdout)

    def test_gate_checks_generic_safety_before_running_project_code(self):
        self.pack(tarfile.TarInfo("../escape"))
        result = self.run_gate()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "project-check-called").exists())

    def test_gate_rejects_archive_mutation_by_a_successful_project_command(self):
        self.pack()
        result = self.run_gate("printf 'not an archive' > storage/exports/dist.tar.gz")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Child archive validation failed", result.stderr)

    def test_gate_rejects_swapping_to_another_generically_valid_archive(self):
        self.pack()
        replacement = self.archive.read_bytes()
        self.files["dist/another-file"] = b"another valid build"
        self.pack()
        (self.root / "replacement.tar.gz").write_bytes(replacement)
        result = self.run_gate("cp replacement.tar.gz storage/exports/dist.tar.gz")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("project archive check changed the archive", result.stderr)

if __name__ == "__main__":
    unittest.main()
