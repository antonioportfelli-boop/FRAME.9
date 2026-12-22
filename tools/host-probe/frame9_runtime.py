"""One isolated W03 engineering session. Only inherited, connected AF_UNIX fds."""
import base64
import hashlib
import json
import os
from pathlib import Path
import socket
import ssl
import sys
import time

from frame9_secure_probe import collect_manifest, validate_manifest, valid_host_id

ABI = "osrf/1"
LIMIT = 65536
OPS = ("describe", "negotiate", "initialize", "health", "observe", "checkpoint", "drain", "shutdown")
URI = "spiffe://sandbox.3xtrinity.test/tenant/local/role/"


def require(value, code):
    if not value:
        raise ValueError(code)


def encode(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("ascii")


def exact_read(stream, size, deadline):
    require(0 < size <= LIMIT, "LIMIT")
    data = bytearray()
    while len(data) < size:
        remaining = deadline - time.monotonic()
        require(remaining > 0, "TIMEOUT")
        stream.settimeout(remaining)
        chunk = stream.recv(size - len(data))
        require(chunk, "TRUNCATED")
        data.extend(chunk)
    return bytes(data)


def request(stream, op, seq):
    deadline = time.monotonic() + 2
    size = int.from_bytes(exact_read(stream, 4, deadline), "big")
    data = exact_read(stream, size, deadline)
    # The empty request body profile admits exactly one UTF-8 encoding per step.
    require(data == encode(dict(abi=ABI, op=op, seq=seq)), "CONTRACT")


def session(stream, host_id):
    require(valid_host_id(host_id) and sys.platform == "linux", "HOST")
    snapshot = None
    for seq, op in enumerate(OPS, 1):
        request(stream, op, seq)
        if op == "describe":
            result = {"component": "frame-9", "version": "0.2.0"}
        elif op == "negotiate":
            result = {"selected": ABI}
        elif op == "initialize":
            result = {"initialized": True}
        elif op == "health":
            result = {"liveness": True, "verification": "UNVERIFIED"}
        elif op == "observe":
            m = collect_manifest(host_id)
            require(validate_manifest(m) and m["platform"] == "linux", "MANIFEST")
            snapshot = encode(m) + b"\n"
            require(len(snapshot) <= 32768, "LIMIT")
            result = {"manifest": base64.b64encode(snapshot).decode("ascii")}
        elif op == "checkpoint":
            result = {"sha256": hashlib.sha256(snapshot).hexdigest()}
        elif op == "drain":
            result = {"pending": 0}
        else:
            result = {"stopping": True}
        raw = encode(dict(abi=ABI, op=op, result=result, seq=seq))
        require(len(raw) <= LIMIT, "LIMIT")
        stream.settimeout(2)
        stream.sendall(len(raw).to_bytes(4, "big") + raw)


def serve(fd, directory, peer_pin, host_id):
    require(directory.is_dir() and directory.stat().st_mode & 0o077 == 0 and
            directory.stat().st_uid == os.geteuid(), "CONFIG")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ctx.maximum_version = ssl.TLSVersion.TLSv1_3
    ctx.num_tickets = 0
    ctx.verify_mode = ssl.CERT_REQUIRED
    ctx.load_verify_locations(cafile=directory/"ca.pem")
    ctx.load_cert_chain(directory/"frame.pem", directory/"frame.key")
    with socket.socket(fileno=fd) as sock:
        require(sock.family == socket.AF_UNIX and sock.type == socket.SOCK_STREAM, "TRANSPORT")
        sock.settimeout(3)
        with ctx.wrap_socket(sock, server_side=True) as stream:
            require(stream.getpeercert().get("subjectAltName") ==
                    (("URI", URI+"kratt-prime"),), "PEER")
            digest = hashlib.sha256(stream.getpeercert(True)).hexdigest()
            require(digest == peer_pin and digest not in os.listdir(directory/"revoked"), "PEER")
            session(stream, host_id)


if __name__ == "__main__":
    try:
        serve(int(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4])
    except Exception:
        print('{"code":"FRAME9_SESSION_DENIED"}', file=sys.stderr)
        raise SystemExit(2)
