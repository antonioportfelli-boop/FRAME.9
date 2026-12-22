"""Build the reviewed, standard-library-only Linux probe as a reproducible zipapp."""
from __future__ import annotations

import argparse
import hashlib
import io
import os
import secrets
import stat
from pathlib import Path
import zipfile


# The reviewed inputs from FRAME.9 commit 69bc8d44dc236ebc5bf361a0f0d8f96866f6a543.
# Update these pins explicitly when changing the CLI or its license.
INPUTS = (
    ("__main__.py", "tools/host-probe/frame9_secure_probe.py",
     "c6101d1fd43d7bed80fce0e14b1596616310e8bfda886de3a21c65e596805ff7"),
    ("LICENSE", "LICENSE",
     "40be38e15e9dedf1ece5b9033db6ccf5991608c3c5de3ba830cfb54d34a3dd71"),
)


def build(root: Path) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, relative, expected in INPUTS:
            source = root / relative
            if source.resolve() != source or not source.is_file():
                raise ValueError("FRAME9_BUILD_INVALID_SOURCE")
            with source.open("rb") as stream:
                data = stream.read(65537)
            if len(data) > 65536 or hashlib.sha256(data).hexdigest() != expected:
                raise ValueError("FRAME9_BUILD_INPUT_MISMATCH")
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
    return output.getvalue()


MAX_PACKAGE_BYTES = 2 * 65536 + 4096


class PublicationUnconfirmed(OSError):
    """The complete output was linked, but its durability/readback is unconfirmed."""


def verify_archive(data: bytes) -> None:
    if not data or len(data) > MAX_PACKAGE_BYTES:
        raise ValueError("FRAME9_BUILD_INVALID_ARCHIVE")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            if [entry.filename for entry in entries] != [row[0] for row in INPUTS]:
                raise ValueError("FRAME9_BUILD_INVALID_ARCHIVE")
            for entry, (_, _, expected) in zip(entries, INPUTS):
                if (entry.compress_type != zipfile.ZIP_STORED
                        or entry.flag_bits != 0
                        or not 0 < entry.file_size <= 65536
                        or entry.compress_size != entry.file_size
                        or entry.date_time != (1980, 1, 1, 0, 0, 0)
                        or entry.create_system != 3
                        or entry.external_attr != 0o100644 << 16
                        or hashlib.sha256(archive.read(entry)).hexdigest() != expected):
                    raise ValueError("FRAME9_BUILD_INVALID_ARCHIVE")
    except zipfile.BadZipFile as exc:
        raise ValueError("FRAME9_BUILD_INVALID_ARCHIVE") from exc


def open_parent(parent: Path) -> int:
    """Open each directory component without following symlinks (Linux)."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    if ".." in parent.parts:
        raise ValueError("FRAME9_BUILD_INVALID_DESTINATION")
    absolute = parent.absolute()
    if absolute.anchor != "/":
        raise ValueError("FRAME9_BUILD_INVALID_DESTINATION")
    fd = os.open("/", flags)
    try:
        for name in absolute.parts[1:]:
            child = os.open(name, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        info = os.fstat(fd)
        if info.st_uid != os.geteuid() or info.st_mode & 0o022:
            raise ValueError("FRAME9_BUILD_UNTRUSTED_DESTINATION")
        return fd
    except BaseException:
        os.close(fd)
        raise


def check_parent(parent: Path, fd: int) -> None:
    current = open_parent(parent)
    try:
        if not os.path.samestat(os.fstat(fd), os.fstat(current)):
            raise ValueError("FRAME9_BUILD_DESTINATION_CHANGED")
    finally:
        os.close(current)


def check_bytes(fd: int, expected: bytes) -> None:
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_size != len(expected):
        raise ValueError("FRAME9_BUILD_READBACK_MISMATCH")
    with os.fdopen(os.dup(fd), "rb") as stream:
        stream.seek(0)
        if stream.read(len(expected) + 1) != expected:
            raise ValueError("FRAME9_BUILD_READBACK_MISMATCH")


def publish(output: Path, data: bytes) -> None:
    """Publish to a trusted local directory; never replace existing output."""
    verify_archive(data)
    fd = open_parent(output.parent)
    stage = ".frame9-build-" + secrets.token_hex(16) + ".tmp"
    own_stage = linked = False
    try:
        # Refuse filesystems that reject directory sync before creating output.
        os.fsync(fd)
        raw = os.open(stage, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                      0o600, dir_fd=fd)
        own_stage = True
        with os.fdopen(raw, "w+b") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
            check_bytes(stream.fileno(), data)
            check_parent(output.parent, fd)
            os.link(stage, output.name, src_dir_fd=fd, dst_dir_fd=fd,
                    follow_symlinks=False)
            linked = True
            os.unlink(stage, dir_fd=fd)
            own_stage = False
            os.fsync(fd)
            final_fd = os.open(output.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                               dir_fd=fd)
            try:
                if not os.path.samestat(os.fstat(stream.fileno()), os.fstat(final_fd)):
                    raise ValueError("FRAME9_BUILD_READBACK_MISMATCH")
                check_bytes(final_fd, data)
            finally:
                os.close(final_fd)
            check_parent(output.parent, fd)
    except (OSError, ValueError) as exc:
        if linked:
            # Never unlink a final name after an ambiguous post-link failure.
            raise PublicationUnconfirmed("FRAME9_BUILD_PUBLICATION_UNCONFIRMED") from exc
        raise
    finally:
        try:
            if own_stage and not linked:
                os.unlink(stage, dir_fd=fd)
        finally:
            os.close(fd)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New .pyz file in an existing local directory")
    args = parser.parse_args()
    if args.output.suffix != ".pyz":
        parser.error("FRAME9_BUILD_EXPECTED_PYZ")
    try:
        data = build(Path(__file__).resolve().parents[2])
        publish(args.output, data)
    except PublicationUnconfirmed:
        parser.error("FRAME9_BUILD_PUBLICATION_UNCONFIRMED")
    except FileExistsError:
        parser.error("FRAME9_BUILD_OUTPUT_EXISTS")
    except (OSError, ValueError):
        parser.error("FRAME9_BUILD_FAILED")
    print(hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    main()
