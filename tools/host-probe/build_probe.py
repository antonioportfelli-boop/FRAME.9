"""Build the reviewed, standard-library-only Linux probe as a reproducible zipapp."""
from __future__ import annotations

import argparse
import hashlib
import io
import os
from pathlib import Path
import tempfile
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


def publish(output: Path, data: bytes) -> None:
    """Publish a complete file without replacing an existing destination."""
    temp = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=output.parent, prefix=".frame9-build-", suffix=".tmp", delete=False,
        ) as stream:
            temp = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temp, output)
    finally:
        if temp is not None:
            temp.unlink()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New .pyz file in an existing local directory")
    args = parser.parse_args()
    if args.output.suffix != ".pyz":
        parser.error("FRAME9_BUILD_EXPECTED_PYZ")
    try:
        data = build(Path(__file__).resolve().parents[2])
        publish(args.output, data)
    except FileExistsError:
        parser.error("FRAME9_BUILD_OUTPUT_EXISTS")
    except (OSError, ValueError):
        parser.error("FRAME9_BUILD_FAILED")
    print(hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    main()
