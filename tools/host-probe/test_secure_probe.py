"""FRAME.9 secure host capability manifest tests: no network or host mutation."""
from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from frame9_secure_probe import collect_manifest, validate_manifest, valid_host_id, SCHEMA_VERSION


class ManifestTests(unittest.TestCase):
    def test_linux_aggregate_snapshot_has_only_minimized_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "proc").mkdir()
            (root / "sys").mkdir()
            (root / "proc/meminfo").write_text(
                "MemTotal: 8192000 kB\nMemAvailable: 4096000 kB\n", encoding="utf-8"
            )
            with patch("frame9_secure_probe.platform.system", return_value="Linux"), \
                 patch("frame9_secure_probe.platform.machine", return_value="x86_64"), \
                 patch("frame9_secure_probe.platform.python_version", return_value="3.11.9"), \
                 patch("frame9_secure_probe.os.cpu_count", return_value=8), \
                 patch.dict("os.environ", {}, clear=True):
                value = collect_manifest(
                    "supervisor-node-01",
                    now=datetime(2026, 12, 19, 12, 0, tzinfo=timezone.utc),
                    proc_path=root / "proc",
                    sys_path=root / "sys",
                )
        self.assertEqual(value["schema_version"], SCHEMA_VERSION)
        self.assertEqual(value["platform"], "linux")
        self.assertEqual(value["architecture"], "x86_64")
        self.assertEqual(value["resource_limits"]["logical_cpus"], 8)
        self.assertEqual(value["resource_limits"]["memory"], {"total_mib": 8000, "available_mib": 4000})
        self.assertEqual(value["runtime_versions"]["node_state"], "NOT_PROBED_NO_SUBPROCESS")
        self.assertEqual(value["verification_state"], "UNVERIFIED")
        self.assertEqual(value["authority"], "NONE")
        self.assertTrue(validate_manifest(value))

    def test_missing_metrics_are_unavailable_not_invented(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with patch("frame9_secure_probe.platform.system", return_value="Linux"), \
                 patch("frame9_secure_probe.platform.machine", return_value="unknown-cpu"), \
                 patch("frame9_secure_probe.os.cpu_count", return_value=None):
                value = collect_manifest(
                    "opaque-host",
                    now=datetime(2026, 12, 19, 12, 0, tzinfo=timezone.utc),
                    proc_path=root / "missing-proc",
                    sys_path=root / "missing-sys",
                )
        self.assertEqual(value["architecture"], "unknown")
        self.assertIsNone(value["resource_limits"]["logical_cpus"])
        self.assertEqual(value["resource_limits"]["memory"], {"total_mib": None, "available_mib": None})
        self.assertNotIn("host.memory.aggregate.read", value["available_capabilities"])
        self.assertTrue(validate_manifest(value))

    def test_host_id_must_be_supervisor_assigned_and_bounded(self):
        for invalid in ("", "host name", "../node", "a" * 65, "serial:1234", "mac:AA:BB"):
            with self.subTest(host_id=invalid), self.assertRaises(ValueError):
                collect_manifest(invalid)

    def test_manifest_has_no_identifiers_or_raw_hardware_labels(self):
        value = collect_manifest(
            "opaque-host",
            now=datetime(2026, 12, 19, 12, 0, tzinfo=timezone.utc),
        )
        serialized = json.dumps(value).lower()
        for forbidden in ("hostname", "serial_number", "mac_address", "ip_address", "cpu_model", "product_model"):
            self.assertNotIn(forbidden, serialized)
        self.assertFalse(value["security_capabilities"]["network_used"])
        self.assertFalse(value["security_capabilities"]["listener_started"])
        self.assertFalse(value["security_capabilities"]["filesystem_mutation"])

    def test_timezone_is_mandatory(self):
        with self.assertRaisesRegex(ValueError, "TIMEZONE"):
            collect_manifest("opaque-host", now=datetime(2026, 12, 19, 12, 0))

    def test_validator_rejects_authority_escalation_and_unknown_fields(self):
        value = collect_manifest("opaque-host")
        elevated = dict(value)
        elevated["authority"] = "ALLOW"
        self.assertFalse(validate_manifest(elevated))
        extra = dict(value)
        extra["hostname"] = "do-not-add"
        self.assertFalse(validate_manifest(extra))

    def assert_rejected(self, changes):
        baseline = collect_manifest("opaque-host")
        for path, replacement in changes:
            with self.subTest(path=path, replacement=replacement):
                value = deepcopy(baseline)
                parts = path.split(".")
                target = value
                for key in parts[:-1]:
                    target = target[key]
                target[parts[-1]] = replacement
                self.assertFalse(validate_manifest(value))

    def test_nested_fields_cannot_carry_identifiers_or_add_probe_permissions(self):
        self.assert_rejected([
            ("security_capabilities.serial_number", "forbidden"),
            ("security_capabilities.host_identifier_source", "DEVICE"),
            ("security_capabilities.root_required", 0),
            ("security_capabilities.network_used", True),
            ("runtime_versions.hostname", "forbidden"),
            ("runtime_versions.node", "unexpected"),
            ("runtime_versions.python", "free text"),
            ("resource_limits.memory.name", "forbidden"),
            ("resource_limits.model", "forbidden"),
            ("resource_limits.disk.available_bytes", 1),
            ("resource_limits.process_file_descriptors.hard", 1),
        ])

    def test_invalid_or_inconsistent_metrics_are_rejected(self):
        self.assert_rejected([
            ("resource_limits.logical_cpus", v) for v in (False, 0, 1.5, 65537, "8")
        ] + [
            ("resource_limits.memory", {"total_mib": 1, "available_mib": 2}),
            ("resource_limits.memory.total_mib", 2**53),
            ("resource_limits.memory.available_mib", -1),
            ("resource_limits.memory.available_mib", True),
            ("resource_limits.memory", None),
        ])

    def test_capabilities_are_exact_sorted_and_consistent(self):
        value = collect_manifest("opaque-host")
        capabilities = value["available_capabilities"]
        cpu = "host.cpu.logical-count.read"
        mismatch = sorted(set(capabilities) ^ {cpu})
        self.assert_rejected([
            ("available_capabilities", capabilities + ["host.unknown"]),
            ("available_capabilities", capabilities * 2),
            ("available_capabilities", mismatch),
            ("available_capabilities", [{}]),
            ("available_capabilities", []),
            ("available_capabilities", None),
        ])
        value["platform"] = "linux"
        value["resource_limits"]["logical_cpus"] = None
        value["resource_limits"]["memory"] = {"total_mib": None, "available_mib": 0}
        value["available_capabilities"] = ["host.platform.read"]
        self.assertFalse(validate_manifest(value))
        value["available_capabilities"].insert(0, "host.memory.aggregate.read")
        self.assertTrue(validate_manifest(value))
        value["available_capabilities"].reverse()
        self.assertFalse(validate_manifest(value))

    def test_version_platform_and_utc_timestamp_are_closed(self):
        self.assert_rejected([
            ("probe_version", "0.3.0"),
            ("architecture", ["x86_64"]),
            ("architecture", "custom-device"),
            ("platform", {}),
            ("platform", "custom-host"),
            ("observed_at", "2026-02-29T12:00:00.000Z"),
            ("observed_at", "2026-12-19T12:00:00Z"),
            ("observed_at", "2026-12-19T12:00:00.000+01:00"),
            ("observed_at", None),
        ])

    def test_valid_missing_facts_round_trip_for_each_supported_family(self):
        for system in ("Windows", "Darwin", "Linux", "Other"):
            with self.subTest(system=system), patch("frame9_secure_probe.platform.system", return_value=system), \
                 patch("frame9_secure_probe._read_limited", return_value=None), \
                 patch("frame9_secure_probe.os.cpu_count", return_value=None):
                value = json.loads(json.dumps(collect_manifest("opaque-host")))
                self.assertTrue(validate_manifest(value))


if __name__ == "__main__":
    unittest.main()
