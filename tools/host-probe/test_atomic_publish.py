"""Local defensive regression tests; no package execution or external access."""
import errno
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import build_probe as builder

ROOT = Path(__file__).resolve().parents[2]
BUILD = Path(builder.__file__).resolve()


class AtomicPublishTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.parent = Path(tmp.name)
        self.output = self.parent / "probe.pyz"
        self.data = builder.build(ROOT)

    def test_concurrent_builders_one_publisher(self):
        cmd = [sys.executable, "-I", "-B", "-S", str(BUILD), str(self.output)]
        children = []
        try:
            for _ in range(3):
                children.append(subprocess.Popen(cmd, stdout=subprocess.PIPE,
                                                 stderr=subprocess.PIPE))
            results = [(p.communicate(timeout=5), p.returncode) for p in children]
        finally:
            for p in children:
                if p.poll() is None:
                    p.kill()
                p.communicate()
        self.assertEqual(sorted(code for _, code in results), [0, 2, 2])
        self.assertTrue(all(b"OUTPUT_EXISTS" in err and not out
                            for (out, err), code in results if code))
        self.assertEqual(self.output.read_bytes(), self.data)
        self.assertEqual(list(self.parent.iterdir()), [self.output])

    def test_conflicting_file_is_unchanged(self):
        self.output.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            builder.publish(self.output, self.data)
        self.assertEqual(self.output.read_bytes(), b"existing")
        self.assertEqual(list(self.parent.iterdir()), [self.output])

    def test_destination_symlink_is_not_followed(self):
        target = self.parent / "other"
        self.output.symlink_to(target)
        with self.assertRaises(FileExistsError):
            builder.publish(self.output, self.data)
        self.assertTrue(self.output.is_symlink())
        self.assertFalse(target.exists())

    def test_symlink_parent_is_not_followed(self):
        folder = self.parent / "original"
        folder.mkdir()
        alias = self.parent / "alias"
        alias.symlink_to(folder, target_is_directory=True)
        with self.assertRaises(OSError):
            builder.publish(alias / "probe.pyz", self.data)
        self.assertEqual(list(folder.iterdir()), [])

    def test_invalid_archive_has_no_output(self):
        for payload in (b"not ZIP", self.data.replace(b"__main__.py", b"renamed_.py")):
            with self.assertRaisesRegex(ValueError, "INVALID_ARCHIVE"):
                builder.publish(self.output, payload)
        self.assertEqual(list(self.parent.iterdir()), [])

    def test_permission_policy_refuses_shared_directory(self):
        self.parent.chmod(0o777)
        with self.assertRaisesRegex(ValueError, "UNTRUSTED_DESTINATION"):
            builder.publish(self.output, self.data)
        self.assertEqual(list(self.parent.iterdir()), [])

    def test_unsupported_directory_sync_fails_before_publication(self):
        with patch.object(builder.os, "fsync", side_effect=OSError(errno.EINVAL, "fsync")):
            with self.assertRaises(OSError):
                builder.publish(self.output, self.data)
        self.assertEqual(list(self.parent.iterdir()), [])

    def test_no_space_during_staging_sync(self):
        real = os.fsync

        def sync(fd):
            if os.path.samestat(os.fstat(fd), self.parent.stat()):
                return real(fd)
            raise OSError(errno.ENOSPC, "simulated staging flush")

        with patch.object(builder.os, "fsync", side_effect=sync):
            with self.assertRaises(OSError) as error:
                builder.publish(self.output, self.data)
        self.assertEqual(error.exception.errno, errno.ENOSPC)
        self.assertEqual(list(self.parent.iterdir()), [])

    def test_final_readback_error_reports_unconfirmed(self):
        with patch.object(builder, "check_bytes", side_effect=[None, ValueError("readback")]):
            with self.assertRaisesRegex(builder.PublicationUnconfirmed, "UNCONFIRMED"):
                builder.publish(self.output, self.data)
        self.assertEqual(self.output.read_bytes(), self.data)

    def test_replaced_directory_before_link_is_not_published(self):
        out = self.parent / "out"
        out.mkdir()
        original = self.parent / "original"
        real = builder.check_parent

        def moved(parent, fd):
            parent.rename(original)
            parent.mkdir()
            return real(parent, fd)

        with patch.object(builder, "check_parent", side_effect=moved):
            with self.assertRaisesRegex(ValueError, "DESTINATION_CHANGED"):
                builder.publish(out / "probe.pyz", self.data)
        self.assertEqual(list(out.iterdir()), [])
        self.assertEqual(list(original.iterdir()), [])

    def test_process_death_immediately_before_link_and_retry(self):
        self._interrupt(False)
        self.assertFalse(self.output.exists())
        abandoned = list(self.parent.glob(".frame9-build-*.tmp"))
        self.assertEqual(len(abandoned), 1)
        builder.publish(self.output, self.data)
        self.assertEqual(self.output.read_bytes(), self.data)
        self.assertTrue(abandoned[0].exists())

    def test_process_death_immediately_after_link(self):
        self._interrupt(True)
        self.assertEqual(self.output.read_bytes(), self.data)
        with self.assertRaises(FileExistsError):
            builder.publish(self.output, self.data)
        self.assertEqual(self.output.read_bytes(), self.data)

    def _interrupt(self, after):
        code = """
import os, runpy, signal, sys
link = os.link
after = sys.argv[1] == "True"
def interrupted(*args, **kwargs):
    if after:
        link(*args, **kwargs)
    os.kill(os.getpid(), signal.SIGKILL)
os.link = interrupted
script = sys.argv[2]
sys.argv = sys.argv[2:]
runpy.run_path(script, run_name="__main__")
"""
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-S", "-c", code, str(after), str(BUILD),
             str(self.output)], capture_output=True, timeout=5, check=False,
        )
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertEqual(result.stdout, b"")


if __name__ == "__main__":
    unittest.main()
