"""Validate the child archive without extracting or executing application code."""
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import tarfile

PACKAGE_NAME = r"(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*"
NAME = "@nocobase/multi-tenant-sub-app"

def read_manifest(files, name):
    size, body = files.get(name, (0, None))
    if not size or body is None:
        raise ValueError(f"Missing, empty or oversized package manifest: {name}")
    value = json.loads(body)
    if not isinstance(value, dict):
        raise ValueError(f"Package manifest must be an object: {name}")
    return value


def validate_dependencies(metadata, files):
    # Package structure and opaque metadata consistency are not plugin schemas.
    # The source project owns portal parsing, registration and published exports.
    required = metadata.get("dependencies", {})
    optional = metadata.get("optionalDependencies", {})
    if not isinstance(required, dict) or not isinstance(optional, dict):
        raise ValueError("Invalid application dependencies")
    dependencies = 0
    for name, spec in {**required, **optional}.items():
        if not re.fullmatch(PACKAGE_NAME, name) or not isinstance(spec, str):
            raise ValueError("Invalid application dependency")
        candidates = [f"dist/node_modules/{name}/package.json"]
        if spec.startswith("file:"):
            location = spec[5:].removeprefix("./")
            # Both the build and its project checker use the package's own path.
            # Do not let an alternate location hide a dependency from that check.
            if location != f"vendor/{name}":
                raise ValueError(f"Unsafe or noncanonical vendored dependency path: {spec}")
            candidates.append(f"dist/{location}/package.json")
        present = [candidate for candidate in candidates if candidate in files]
        if not present:
            if name in optional:
                continue
            raise ValueError(f"Missing dependency manifest: {name}")
        declarations = []
        for candidate in present:
            manifest = read_manifest(files, candidate)
            if manifest.get("name") != name:
                raise ValueError(f"Wrong dependency identity: {candidate}")
            if not isinstance(manifest.get("nocobase", {}), dict):
                raise ValueError(f"Invalid nocobase metadata: {candidate}")
            # Compare serialized JSON to avoid Python treating true and 1 as equal.
            declarations.append(json.dumps({key: manifest.get(key) for key in
                                ("name", "version", "displayName", "description", "nocobase")},
                                sort_keys=True))
        if any(declaration != declarations[0] for declaration in declarations):
            raise ValueError(f"Conflicting installed and vendored package metadata: {name}")
        dependencies += 1
    return dependencies


def validate_tenant_capabilities(metadata):
    if not isinstance(metadata, dict):
        raise ValueError("Invalid application nocobase metadata")
    # PM-2250 rollout: allow pre-merge branches and the new protocol together.
    # Remove the legacy group after P0 lands and active branches have synchronized.
    groups = (
        {"tenantProtocol": 1, "portalEntitlements": 2, "tenantEnvFile": 1},
        {"finderTenantProtocol": 1, "finderPortalEntitlements": 2, "finderTenantEnvFile": 1},
    )
    present = [group for group in groups if any(key in metadata for key in group)]
    if len(present) != 1:
        raise ValueError("Expected exactly one complete tenant capability field group; mixed groups are not allowed")
    for key, expected in present[0].items():
        value = metadata.get(key)
        # bool is an int subclass in Python, but is not a JSON protocol version.
        if type(value) is not int or value != expected:
            raise ValueError(f"Wrong or missing tenant capability: {key} (expected integer {expected})")


def validate_archive(source_root):
    if Path(source_root).is_symlink():
        raise ValueError("Source root must not be a symlink")
    root = Path(source_root).resolve(strict=True)
    archive = root / "storage/exports/dist.tar.gz"
    for entry in (root / "storage", root / "storage/exports", archive):
        if entry.is_symlink():
            raise ValueError("Archive path must not contain symlinks")
    if not stat.S_ISREG(archive.lstat().st_mode):
        raise ValueError("Archive must be a regular file")
    if not archive.resolve(strict=True).is_relative_to(root):
        raise ValueError("Archive escapes the application directory")
    source = json.loads((root / "package.json").read_text())
    required = {"dist/package.json", "dist/server/standalone.js", "dist/cli/index.js",
                "dist/client/index.html", "dist/variables.json", "config.example.yml",
                "Dockerfile", "Dockerfile.dockerignore"}
    seen = set()
    regular = {}
    files = {}
    with gzip.open(archive, "rb") as stream:
        with tarfile.open(fileobj=stream, mode="r|") as bundle:
            for member in bundle:
                name = member.name.removeprefix("./").rstrip("/")
                parts = PurePosixPath(name).parts
                if not name or name.startswith("/") or "\\" in name or ".." in parts or PurePosixPath(name).as_posix() != name:
                    raise ValueError("Unsafe or noncanonical archive path")
                if name in seen or not (member.isfile() or member.isdir() or member.islnk()):
                    raise ValueError("Duplicate entry, symlink or special file in archive")
                if (member.isdir() or member.islnk()) and member.size != 0:
                    raise ValueError("Unexpected directory or hardlink payload")
                seen.add(name)
                if name not in {"Dockerfile", "Dockerfile.dockerignore", "config.example.yml", "dist"} and not name.startswith("dist/"):
                    raise ValueError("Unexpected archive root")
                if len(parts) > 1 and parts[0] == "dist" and (parts[1].startswith(".env") or parts[1] in {"config.yml", "config.yaml", "storage"}):
                    raise ValueError("Runtime state in archive")
                size = member.size
                manifest = None
                if member.islnk():
                    # pnpm's hoisted production install can share inodes. Permit only a
                    # direct link to an earlier regular dist file, never a link chain.
                    target = member.linkname
                    if not target.startswith("dist/") or PurePosixPath(target).as_posix() != target or ".." in PurePosixPath(target).parts or "\\" in target or target not in regular:
                        raise ValueError("Unsafe, unresolved or chained hardlink")
                    size, manifest = regular[target]
                elif member.isfile():
                    if name.endswith("/package.json") and member.size <= 1024 * 1024:
                        manifest = bundle.extractfile(member).read()
                    regular[name] = (size, manifest)
                if name in required:
                    if not (member.isfile() or member.islnk()) or size == 0:
                        raise ValueError("Required archive entry must be a nonempty file")
                    required.remove(name)
                if member.isfile() or member.islnk():
                    files[name] = (size, manifest)
        # Read through gzip's trailer, detecting truncation and CRC failures too.
        while stream.read(1024 * 1024):
            pass
    if required:
        raise ValueError("Required application files are missing")
    metadata = read_manifest(files, "dist/package.json")
    capabilities = metadata.get("nocobase")
    validate_tenant_capabilities(capabilities)
    target = capabilities.get("buildTarget", {})
    if source.get("name") != NAME or metadata.get("name") != NAME or metadata.get("version") != source.get("version"):
        raise ValueError("Wrong child archive name or version")
    if any(target.get(key) != value for key, value in {"platform": "linux", "arch": "x64", "libc": "glibc", "nodeMajor": 24}.items()):
        raise ValueError("Wrong Linux x64 / glibc / Node 24 target")
    if metadata.get("nocobase", {}).get("relocatable") is not True:
        raise ValueError("Archive must be relocatable")
    dependencies = validate_dependencies(metadata, files)
    with archive.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"name": NAME, "version": metadata["version"], "target": {key: target[key] for key in ("platform", "arch", "libc", "nodeMajor")},
            "entries": len(seen), "bytes": archive.stat().st_size, "sha256": digest, "dependencies": dependencies}

if __name__ == "__main__":
    try:
        print(json.dumps(validate_archive(sys.argv[1]), sort_keys=True))
    except Exception as error:
        print(f"::error::Child archive validation failed: {error}", file=sys.stderr)
        sys.exit(1)
