"""FRAME.9 native sandbox transport. No arbitrary destination or execution authority."""
import hashlib
import http.client
import json
import os
import re
import ssl
import sys
import tempfile
import hmac
from pathlib import Path

LIMIT = 65536

def require(ok):
    if not ok:
        raise ValueError("FRAME9_DRC_DENIED")

def call(config):
    require(set(config) == {"tls", "endpoint", "wire"})
    tls, endpoint = config["tls"], config["endpoint"]
    require(set(tls) == {"key", "cert", "ca", "workloadId"})
    require(set(endpoint) == {"port", "fingerprint", "workloadId"})
    require(type(endpoint["port"]) is int and 0 < endpoint["port"] < 65536)
    pattern = r"spiffe://[a-z0-9][a-z0-9.-]*/tenant/([a-zA-Z0-9][a-zA-Z0-9._-]*)/role/"
    own = re.fullmatch(pattern + "frame-9", tls["workloadId"])
    peer = re.fullmatch(pattern + "goliath-os", endpoint["workloadId"])
    require(own and peer and own.group(1) == peer.group(1))
    require(re.fullmatch(r"(?:[A-F0-9]{2}:){31}[A-F0-9]{2}", endpoint["fingerprint"]))
    wire = config["wire"].encode("utf-8")
    require(0 < len(wire) <= LIMIT)
    with tempfile.TemporaryDirectory(prefix="frame9-drc-") as directory:
        cert, key = Path(directory, "cert.pem"), Path(directory, "key.pem")
        for path, content in ((cert, tls["cert"]), (key, tls["key"])):
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as stream:
                stream.write(content)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_3
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_REQUIRED
        ctx.load_verify_locations(cadata=tls["ca"])
        ctx.load_cert_chain(cert, key)
        connection = http.client.HTTPSConnection("127.0.0.1", endpoint["port"], context=ctx, timeout=15)
        try:
            connection.connect()
            remote = connection.sock.getpeercert()
            fingerprint = hashlib.sha256(connection.sock.getpeercert(binary_form=True)).hexdigest().upper()
            require(hmac.compare_digest(fingerprint, endpoint["fingerprint"].replace(":", "")))
            require(remote.get("subjectAltName") == (("URI", endpoint["workloadId"]),))
            connection.request("POST", "/v1", body=wire, headers={"Content-Type": "application/json"})
            response = connection.getresponse()
            require(response.status == 200)
            result = response.read(LIMIT + 1)
            require(0 < len(result) <= LIMIT)
            result.decode("utf-8", errors="strict")
            return result
        finally:
            connection.close()

def main():
    try:
        data = sys.stdin.buffer.read(262145)
        require(len(data) <= 262144)
        sys.stdout.buffer.write(call(json.loads(data)))
    except Exception:
        sys.stderr.write("FRAME9_DRC_BLOCKED\n")
        return 1
    return 0

if __name__ == "__main__":
    sys.exit(main())
