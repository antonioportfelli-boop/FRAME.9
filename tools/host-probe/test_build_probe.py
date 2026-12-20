"""Exercise the actual packaged CLI in an isolated Python interpreter."""
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

from build_probe import build
from frame9_secure_probe import validate_manifest


ROOT = Path(__file__).resolve().parents[2]
BUILDER = ROOT / "tools/host-probe/build_probe.py"
PROBE = "tools/host-probe/frame9_secure_probe.py"


def run_python(cwd, *args):
    return subprocess.run(
        [sys.executable, "-I", "-B", "-S", *args], cwd=cwd, stdin=subprocess.DEVNULL,
        capture_output=True, timeout=10, check=False,
    )


class PackageTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        (self.root / PROBE).parent.mkdir(parents=True)
        for name in (PROBE, "LICENSE"):
            shutil.copyfile(ROOT / name, self.root / name)

    def test_exact_inputs_only_and_identical_bytes_across_directories(self):
        data = build(self.root)
        self.assertEqual(data, build(ROOT))
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            self.assertEqual(archive.namelist(), ["__main__.py", "LICENSE"])
            self.assertEqual(archive.read("__main__.py"), (ROOT / PROBE).read_bytes())
            self.assertEqual(archive.read("LICENSE"), (ROOT / "LICENSE").read_bytes())
            self.assertIsNone(archive.testzip())

    def test_input_changes_and_symlinks_are_rejected(self):
        for name in (PROBE, "LICENSE"):
            with self.subTest(name=name):
                source = self.root / name
                source.write_bytes(source.read_bytes() + b"\n")
                with self.assertRaisesRegex(ValueError, "INPUT_MISMATCH"):
                    build(self.root)
                source.unlink()
                source.symlink_to(ROOT / name)
                with self.assertRaisesRegex(ValueError, "INVALID_SOURCE"):
                    build(self.root)
                source.unlink()
                shutil.copyfile(ROOT / name, source)

    @unittest.skipUnless(sys.platform == "linux", "requires Linux file-size limits")
    def test_publish_failure_leaves_no_partial_output_and_can_retry(self):
        isolated = self.root / "failed-write"
        isolated.mkdir()
        package = isolated / "probe.pyz"
        limited = (
            "import resource, runpy, signal, sys; "
            "signal.signal(signal.SIGXFSZ, signal.SIG_IGN); "
            "resource.setrlimit(resource.RLIMIT_FSIZE, (4096, 4096)); "
            "sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')"
        )
        result = run_python(isolated, "-c", limited, BUILDER, package)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"FRAME9_BUILD_FAILED", result.stderr)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(list(isolated.iterdir()), [])
        retry = run_python(isolated, BUILDER, package)
        self.assertEqual(retry.returncode, 0)
        self.assertEqual(package.read_bytes(), build(ROOT))
        self.assertEqual(list(isolated.iterdir()), [package])

    def test_cli_build_and_read_only_probe_from_empty_directory(self):
        isolated = self.root / "isolated"
        isolated.mkdir()
        package = isolated / "probe.pyz"
        first = run_python(isolated, BUILDER, package)
        self.assertEqual(first.returncode, 0)
        self.assertEqual(package.read_bytes(), build(ROOT))
        second = run_python(isolated, BUILDER, package)
        self.assertNotEqual(second.returncode, 0)
        self.assertIn(b"OUTPUT_EXISTS", second.stderr)
        result = run_python(isolated, package, "--host-id", "test-only-slot")
        self.assertEqual(result.returncode, 0)
        self.assertTrue(validate_manifest(json.loads(result.stdout)))
        self.assertEqual(result.stderr, b"")
        self.assertEqual(list(isolated.iterdir()), [package])
        invalid = run_python(isolated, package, "--host-id", "serial:invalid")
        self.assertNotEqual(invalid.returncode, 0)
        self.assertEqual(invalid.stdout, b"")
        self.assertEqual(invalid.stderr, b"FRAME9_HOST_ID_INVALID\n")


if __name__ == "__main__":
    unittest.main()
