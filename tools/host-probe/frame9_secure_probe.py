#!/usr/bin/env python3
"""FRAME.9 host capability manifest v1: bounded, read-only local observations.

This probe does not fingerprint a device, start a listener, execute commands,
change host state, contact a network, or grant execution authority. The opaque
host_id is assigned by the trusted supervisor; it is never derived here.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import re
import sys
from typing import Any

SCHEMA_VERSION = "frame9.host-capability-manifest/v1"
PROBE_VERSION = "0.2.0"
MAX_READ_BYTES = 65536
MAX_MEMORY_MIB = 2**53 - 1
HOST_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")
ARCHITECTURES = {
    "x86_64", "amd64", "aarch64", "arm64", "armv7l", "i386", "i686",
    "riscv64", "ppc64le", "s390x",
}


def _read_limited(path: Path) -> str | None:
    try:
        with path.open("rb") as stream:
            return stream.read(MAX_READ_BYTES).decode("utf-8", errors="replace").replace("\x00", "").strip()
    except (OSError, ValueError):
        return None


def _memory_mib(raw: str | None) -> dict[str, int | None]:
    fields: dict[str, int] = {}
    for line in (raw or "").splitlines():
        match = re.fullmatch(r"(MemTotal|MemAvailable):\s*(\d+)\s+kB\s*", line)
        if match:
            value = int(match.group(2)) // 1024
            if value <= MAX_MEMORY_MIB:
                fields[match.group(1)] = value
    total, available = fields.get("MemTotal"), fields.get("MemAvailable")
    if total is not None and available is not None and available > total:
        available = None
    return {"total_mib": total, "available_mib": available}


def _platform_family(system: str) -> str:
    value = system.lower()
    if value == "linux":
        return "android" if os.environ.get("ANDROID_ROOT") else "linux"
    if value == "windows":
        return "windows"
    if value == "darwin":
        return "macos"
    return "unknown"


def _safe_architecture(value: str) -> str:
    normalized = value.lower()
    if normalized in ARCHITECTURES:
        return normalized
    return "unknown"


def valid_host_id(value: object) -> bool:
    if not isinstance(value, str) or not HOST_ID.fullmatch(value):
        return False
    reserved = {"serial", "mac", "ip", "hostname", "imei", "android-id"}
    return value.lower().split(":", 1)[0] not in reserved


def _security_capabilities() -> dict[str, bool | str]:
    return {
        "root_required": False,
        "privileged_probe_used": False,
        "subprocess_used": False,
        "network_used": False,
        "listener_started": False,
        "filesystem_mutation": False,
        "secret_material_collected": False,
        "host_identifier_source": "SUPERVISOR_ASSIGNED",
    }


def _capabilities(procfs_accessible: bool, sysfs_accessible: bool, cpus: int | None) -> list[str]:
    available = []
    if procfs_accessible:
        available.append("host.memory.aggregate.read")
    if sysfs_accessible:
        available.append("host.sysfs.presence.read")
    if cpus is not None:
        available.append("host.cpu.logical-count.read")
    available.append("host.platform.read")
    return sorted(available)


def collect_manifest(
    host_id: str,
    *,
    now: datetime | None = None,
    proc_path: Path = Path("/proc"),
    sys_path: Path = Path("/sys"),
) -> dict[str, Any]:
    """Collect aggregate capability facts without inferring a hardware identity."""
    if not valid_host_id(host_id):
        raise ValueError("FRAME9_HOST_ID_INVALID")

    system = platform.system()
    linux = system.lower() == "linux"
    meminfo = _read_limited(proc_path / "meminfo") if linux else None
    memory = _memory_mib(meminfo)
    procfs_accessible = meminfo is not None
    sysfs_accessible = linux and sys_path.is_dir()
    cpus = os.cpu_count()
    if type(cpus) is not int or cpus < 1 or cpus > 65536:
        cpus = None

    observed = now or datetime.now(timezone.utc)
    if observed.tzinfo is None or observed.utcoffset() is None:
        raise ValueError("FRAME9_CLOCK_MUST_BE_TIMEZONE_AWARE")
    observed_at = observed.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    family = _platform_family(system)
    # The Node runtime is deliberately not probed through a subprocess.
    runtime_versions = {
        "python": platform.python_version(),
        "node": None,
        "node_state": "NOT_PROBED_NO_SUBPROCESS",
    }
    resource_limits = {
        "logical_cpus": cpus,
        "memory": memory,
        "disk": {"available_bytes": None, "state": "NOT_PROBED"},
        "process_file_descriptors": {"soft": None, "hard": None, "state": "NOT_PROBED"},
    }
    return {
        "schema_version": SCHEMA_VERSION,
        "host_id": host_id,
        "platform": family,
        "architecture": _safe_architecture(platform.machine()),
        "runtime_versions": runtime_versions,
        "available_capabilities": _capabilities(procfs_accessible, sysfs_accessible, cpus),
        "resource_limits": resource_limits,
        "security_capabilities": _security_capabilities(),
        "probe_version": PROBE_VERSION,
        "observed_at": observed_at,
        "verification_state": "UNVERIFIED",
        "authority": "NONE",
        "execution_started": False,
    }


def _valid_limits(limits: object, capabilities: object, platform_name: str) -> bool:
    if not isinstance(limits, dict) or set(limits) != {
        "logical_cpus", "memory", "disk", "process_file_descriptors",
    }:
        return False
    if limits["disk"] != {"available_bytes": None, "state": "NOT_PROBED"}:
        return False
    if limits["process_file_descriptors"] != {"soft": None, "hard": None, "state": "NOT_PROBED"}:
        return False
    cpus = limits["logical_cpus"]
    # Booleans are integers in Python, but are never valid measurements.
    if cpus is not None and (type(cpus) is not int or not 1 <= cpus <= 65536):
        return False
    memory = limits["memory"]
    if not isinstance(memory, dict) or set(memory) != {"total_mib", "available_mib"}:
        return False
    total, free = memory["total_mib"], memory["available_mib"]
    if any(n is not None and (type(n) is not int or not 0 <= n <= MAX_MEMORY_MIB) for n in (total, free)):
        return False
    if total is not None and free is not None and free > total:
        return False
    if not isinstance(capabilities, list) or not 1 <= len(capabilities) <= 4:
        return False
    procfs = "host.memory.aggregate.read" in capabilities
    sysfs = "host.sysfs.presence.read" in capabilities
    if (procfs or sysfs) and platform_name not in ("linux", "android"):
        return False
    if not procfs and (total is not None or free is not None):
        return False
    return capabilities == _capabilities(procfs, sysfs, cpus)


def _valid_observed_at(value: object) -> bool:
    if not isinstance(value, str) or not re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", value
    ):
        return False
    try:
        datetime.fromisoformat(value[:-1] + "+00:00")
        return True
    except ValueError:
        return False


def validate_manifest(value: dict[str, Any]) -> bool:
    expected = {
        "schema_version", "host_id", "platform", "architecture", "runtime_versions",
        "available_capabilities", "resource_limits", "security_capabilities",
        "probe_version", "observed_at", "verification_state", "authority", "execution_started",
    }
    if not isinstance(value, dict) or set(value) != expected:
        return False
    if value["schema_version"] != SCHEMA_VERSION or not valid_host_id(value["host_id"]):
        return False
    if value["verification_state"] != "UNVERIFIED" or value["authority"] != "NONE" or value["execution_started"] is not False:
        return False
    if value["probe_version"] != PROBE_VERSION or not _valid_observed_at(value["observed_at"]):
        return False
    if value["platform"] not in ("linux", "android", "windows", "macos", "unknown"):
        return False
    arch = value["architecture"]
    if not isinstance(arch, str) or (arch != "unknown" and arch not in ARCHITECTURES):
        return False
    security = value["security_capabilities"]
    if not isinstance(security, dict) or security != _security_capabilities() or any(
        flag is not False for key, flag in security.items() if key != "host_identifier_source"
    ):
        return False
    runtime = value["runtime_versions"]
    if not isinstance(runtime, dict) or set(runtime) != {"python", "node", "node_state"}:
        return False
    if runtime["node"] is not None or runtime["node_state"] != "NOT_PROBED_NO_SUBPROCESS":
        return False
    if not isinstance(runtime["python"], str) or not re.fullmatch(
        r"[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}(?:(?:a|b|rc)[0-9]{1,3})?", runtime["python"]
    ):
        return False
    return _valid_limits(value["resource_limits"], value["available_capabilities"], value["platform"])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="FRAME.9 read-only host capability manifest")
    parser.add_argument("--host-id", required=True, help="Opaque ID assigned by trusted supervisor; not a device fingerprint")
    args = parser.parse_args(argv)
    try:
        manifest = collect_manifest(args.host_id)
        if not validate_manifest(manifest):
            raise ValueError("FRAME9_MANIFEST_INVALID")
        print(json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=True))
        return 0
    except Exception as error:
        code = str(error) if str(error).startswith("FRAME9_") else "FRAME9_PROBE_BLOCKED"
        print(code, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
