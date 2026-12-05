"""Validate Tauri bundles and prepare the allowlisted Shop TNS desktop assets."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import struct
import subprocess
import tempfile
import tomllib


FRONTEND = Path(__file__).resolve().parents[1]
TAURI = FRONTEND / "src-tauri"
PRODUCT = "Shop TNS Admin"
BINARY = "shop-tns-admin"
TARGETS = {
    "windows-x64": ("x86_64-pc-windows-msvc", ("windows-x64.exe",)),
    "macos-arm64": ("aarch64-apple-darwin", ("macos-arm64.dmg",)),
    "macos-x64": ("x86_64-apple-darwin", ("macos-x64.dmg",)),
    "ubuntu-amd64": ("x86_64-unknown-linux-gnu", ("ubuntu-amd64.deb", "linux-x64.AppImage")),
}
SUMS = "SHA256SUMS.txt"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def release_version():
    package = read_json(FRONTEND / "package.json")
    lock = read_json(FRONTEND / "package-lock.json")
    config = read_json(TAURI / "tauri.conf.json")
    cargo = tomllib.loads((TAURI / "Cargo.toml").read_text(encoding="utf-8"))["package"]
    cargo_lock = tomllib.loads((TAURI / "Cargo.lock").read_text(encoding="utf-8"))
    locked = [item["version"] for item in cargo_lock["package"] if item["name"] == cargo["name"]]
    version = package["version"]
    require(re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version),
            "Desktop release versions must use X.Y.Z.")
    require([version] * 5 == [
        lock["version"], lock["packages"][""]["version"], config["version"], cargo["version"], *locked,
    ], "Frontend and Rust manifests, locks, and Tauri must agree on the desktop version.")
    require(config["productName"] == PRODUCT and cargo["name"] == BINARY,
            "Unexpected product or binary name.")
    ref_type = os.environ.get("GITHUB_REF_TYPE")
    if os.environ.get("PREPARE_DRAFT") == "true":
        require(ref_type == "tag", "Draft preparation requires an existing desktop version tag.")
    if ref_type == "tag":
        require(os.environ.get("GITHUB_REF_NAME") == f"desktop-v{version}",
                f"The dispatch tag must be desktop-v{version}.")
    return version


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def asset_names(platform, version):
    return [f"Shop-TNS-Admin_{version}_{suffix}" for suffix in TARGETS[platform][1]]


def find_package(directory, pattern, version):
    matches = list(directory.glob(pattern))
    require(len(matches) == 1, f"Expected one {pattern} in {directory}.")
    package = matches[0]
    require(f"_{version}_" in package.name and package.is_file() and package.stat().st_size > 0,
            f"Unexpected name or empty package: {package}")
    return package


def run(*args, cwd=None, env=None):
    return subprocess.check_output(args, cwd=cwd, env=env, text=True, encoding="utf-8", errors="replace").strip()


def check_private_paths(directory):
    for path in directory.rglob("*"):
        name = path.name.lower()
        require(not (name == ".env" or name.startswith(".env.") or name in {
            "backend-origin.txt", "load-env.ps1", "pg_version", "docker-compose.yml",
        } or path.suffix.lower() in {".pem", ".key", ".pfx", ".p12", ".sql", ".dump", ".backup"}),
            f"Unexpected private file in package inputs or payload: {path.relative_to(directory)}")


def check_web_assets():
    config = read_json(TAURI / "tauri.conf.json")
    require(config["build"]["frontendDist"] == "../dist", "Unexpected desktop asset root.")
    for path in TAURI.glob("tauri*.conf.json"):
        require(not read_json(path).get("bundle", {}).get("resources"),
                f"Review additional bundle resources in {path.name} before packaging.")
    dist = FRONTEND / "dist"
    require((dist / "index.html").is_file(), "The packaged frontend is missing index.html.")
    check_private_paths(dist)
    secret_marker = re.compile(
        rb"-----BEGIN [A-Z ]*PRIVATE KEY-----"
        rb"|(?:postgres(?:ql)?):\/\/[^/@\s]+:[^/@\s]+@"
        rb"|(?:DATABASE_DIRECT_URL|DATABASE_URL|GITHUB_TOKEN)\s*=\s*[^\s]+",
        re.I,
    )
    for path in dist.rglob("*"):
        require(not path.is_symlink(), f"Unexpected asset symlink: {path.relative_to(dist)}")
        if path.suffix.lower() in {".js", ".css", ".html", ".json", ".svg", ".txt", ".map"}:
            require(not secret_marker.search(path.read_bytes()),
                    f"Potential secret in {path.relative_to(dist)}.")


def verify_windows(bundle, work, version):
    installer = find_package(bundle / "nsis", "*_x64-setup.exe", version)
    product_version = run(
        "powershell.exe", "-NoProfile", "-Command",
        "(Get-Item -LiteralPath $env:SHOP_TNS_INSTALLER).VersionInfo.ProductVersion",
        env={**os.environ, "SHOP_TNS_INSTALLER": str(installer)},
    )
    require(product_version == version, "Unexpected Windows installer product version.")
    seven_zip = shutil.which("7z") or Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "7-Zip/7z.exe"
    description = run(seven_zip, "l", "-slt", installer)
    require(re.search(r"^Type = Nsis$", description, re.M), "The Windows installer is not NSIS.")
    payload = work / "nsis"
    run(seven_zip, "x", "-y", f"-o{payload}", installer)
    check_private_paths(payload)
    executables = list(payload.rglob(f"{BINARY}.exe"))
    require(len(executables) == 1, "Expected one Shop TNS executable inside NSIS.")
    executable = executables[0]
    with executable.open("rb") as file:
        header = file.read(64)
        require(header[:2] == b"MZ", "Unexpected Windows executable format.")
        file.seek(struct.unpack_from("<I", header, 60)[0])
        require(file.read(6) == b"PE\0\0\x64\x86", "Packaged Windows executable is not x64 PE.")
    # Tauri patches its bundle type marker in the packaged copy.
    unbundled = (bundle.parent / f"{BINARY}.exe").read_bytes()
    require(executable.read_bytes() == unbundled.replace(b"__TAURI_BUNDLE_TYPE_VAR_UNK",
                                                         b"__TAURI_BUNDLE_TYPE_VAR_NSS", 1),
            "The NSIS payload differs beyond Tauri's bundle type marker.")
    print("NSIS verified with an x64 PE payload.")
    return [installer]


def verify_mac_app(app, arch, version):
    check_private_paths(app)
    with (app / "Contents/Info.plist").open("rb") as file:
        metadata = plistlib.load(file)
    config = read_json(TAURI / "tauri.macos.conf.json")["bundle"]["macOS"]
    require(metadata["CFBundleIdentifier"] == "com.shoptns.admin"
            and metadata["CFBundleShortVersionString"] == version
            and metadata["LSMinimumSystemVersion"] == config["minimumSystemVersion"],
            "Unexpected macOS application metadata.")
    executable = app / "Contents/MacOS" / metadata["CFBundleExecutable"]
    require(run("lipo", "-archs", executable) == arch, f"Expected a thin {arch} Mach-O.")
    require(re.search(rf"^\s*minos\s+{re.escape(config['minimumSystemVersion'])}(?:\.0)?\s*$",
                      run("vtool", "-show-build", executable), re.M),
            "Unexpected Mach-O minimum macOS deployment target.")
    run("codesign", "--verify", "--deep", "--strict", app)
    signature = subprocess.run(
        ["codesign", "-dv", "--verbose=4", app], check=True, capture_output=True, text=True,
    ).stderr
    require("Signature=adhoc" in signature, "Expected an ad-hoc macOS application signature.")
    return sha256(executable)


def verify_macos(bundle, work, version, arch, review, platform):
    app = bundle / "macos" / f"{PRODUCT}.app"
    dmg_arch = "aarch64" if arch == "arm64" else "x64"
    dmg = find_package(bundle / "dmg", f"*_{dmg_arch}.dmg", version)
    expected = verify_mac_app(app, arch, version)
    run("hdiutil", "verify", dmg)
    mount = work / "dmg"
    mount.mkdir()
    run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg)
    try:
        require(verify_mac_app(mount / app.name, arch, version) == expected,
                "The application inside the DMG differs from the verified .app.")
    finally:
        run("hdiutil", "detach", mount)
    review.mkdir(parents=True, exist_ok=True)
    archive = review / f"Shop-TNS-Admin_{version}_{platform}.app.zip"
    run("ditto", "-c", "-k", "--keepParent", app, archive)
    require(archive.stat().st_size > 0, "Empty app archive.")
    print(f"DMG and {arch} ad-hoc-signed app verified: {archive.stat().st_size} bytes, SHA-256 {sha256(archive)}")
    return [dmg]


def require_elf_x64(path):
    with path.open("rb") as file:
        header = file.read(20)
    require(header[:6] == b"\x7fELF\x02\x01" and header[18:20] == b"\x3e\x00",
            f"Expected an x86-64 ELF at {path.name}.")


def elf_build_id(path):
    match = re.search(r"^\s*Build ID: ([0-9a-f]+)\s*$", run("readelf", "-n", path), re.M)
    require(match, f"Missing ELF build ID: {path.name}.")
    return match[1]


def verify_linux(bundle, work, version):
    deb = find_package(bundle / "deb", "*_amd64.deb", version)
    require(run("dpkg-deb", "-f", deb, "Architecture") == "amd64"
            and run("dpkg-deb", "-f", deb, "Version") == version
            and "libwebkit2gtk-4.1-0" in run("dpkg-deb", "-f", deb, "Depends"),
            "Unexpected Debian version, architecture or WebKitGTK dependency.")
    deb_contents = work / "deb"
    run("dpkg-deb", "-x", deb, deb_contents)
    check_private_paths(deb_contents)
    deb_app = deb_contents / "usr/bin" / BINARY
    require_elf_x64(deb_app)
    appimage = find_package(bundle / "appimage", "*_amd64.AppImage", version)
    require_elf_x64(appimage)
    with appimage.open("rb") as file:
        file.seek(8)
        require(file.read(3) == b"AI\x02", "Unexpected AppImage magic.")
    run(appimage, "--appimage-extract", cwd=work)
    contents = work / "squashfs-root"
    check_private_paths(contents)
    appimage_app = contents / "usr/bin" / BINARY
    require_elf_x64(appimage_app)
    build_id = elf_build_id(deb_app)
    require(build_id == elf_build_id(appimage_app) == elf_build_id(bundle.parent / BINARY),
            "The Debian and AppImage payloads must come from the same built executable.")
    print(f"Debian and AppImage x86-64 payloads verified with ELF build ID {build_id}.")
    return [deb, appimage]


def package(platform, version, target_dir):
    target = TARGETS[platform][0]
    bundle = target_dir / target / "release/bundle"
    destination = target_dir / "desktop-release" / platform
    release = destination / "release"
    check_web_assets()
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        if platform == "windows-x64":
            bundles = verify_windows(bundle, work, version)
        elif platform == "ubuntu-amd64":
            bundles = verify_linux(bundle, work, version)
        else:
            arch = "arm64" if platform == "macos-arm64" else "x86_64"
            bundles = verify_macos(bundle, work, version, arch, destination / "review", platform)
        release.mkdir(parents=True, exist_ok=True)
        names = asset_names(platform, version)
        require({path.name for path in release.iterdir()} <= {*names, SUMS},
                f"Review unexpected files in {release} before preparing this version.")
        lines = []
        for source, name in zip(bundles, names, strict=True):
            asset = release / name
            shutil.copy2(source, asset)
            digest = sha256(asset)
            lines.append(f"{digest}  {name}\n")
            print(f"{name}: {asset.stat().st_size} bytes, SHA-256 {digest}")
        (release / SUMS).write_text("".join(lines), encoding="ascii", newline="\n")


def artifact_checks(directory, names):
    require({path.name for path in directory.iterdir()} == {*names, SUMS},
            f"Unexpected assets in {directory}.")
    lines = []
    for name in names:
        path = directory / name
        require(path.is_file() and not path.is_symlink() and path.stat().st_size > 0,
                f"Missing, linked or empty package: {name}")
        lines.append(f"{sha256(path)}  {name}\n")
    require((directory / SUMS).read_text(encoding="ascii") == "".join(lines),
            f"Checksum mismatch in {directory}.")
    return lines


def assemble(source, destination, version):
    lines = []
    assets = []
    expected = {f"desktop-package-{platform}" for platform in TARGETS}
    require({path.name for path in source.iterdir()} == expected, "The desktop matrix is incomplete.")
    for platform in TARGETS:
        directory = source / f"desktop-package-{platform}"
        names = asset_names(platform, version)
        lines.extend(artifact_checks(directory, names))
        assets.extend(directory / name for name in names)
    destination.mkdir()
    for asset in assets:
        shutil.copy2(asset, destination / asset.name)
    (destination / SUMS).write_text("".join(sorted(lines, key=lambda line: line.split(maxsplit=1)[1])),
                                   encoding="ascii", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version")
    package_parser = commands.add_parser("package")
    package_parser.add_argument("platform", choices=TARGETS)
    package_parser.add_argument("--target-dir", type=Path, default=TAURI / "target")
    assemble_parser = commands.add_parser("assemble")
    assemble_parser.add_argument("source", type=Path)
    assemble_parser.add_argument("destination", type=Path)
    verify_parser = commands.add_parser("verify")
    verify_parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    version = release_version()
    if args.command == "version":
        print(version)
    elif args.command == "package":
        package(args.platform, version, args.target_dir.resolve())
    elif args.command == "assemble":
        assemble(args.source, args.destination, version)
    else:
        names = sorted(name for platform in TARGETS for name in asset_names(platform, version))
        artifact_checks(args.directory, names)
        print(f"Verified all {len(names)} desktop release assets for {version}.")


if __name__ == "__main__":
    main()
