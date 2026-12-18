"""One-shot W03 sandbox HTTPS adapter for the read-only Linux host probe."""
import base64
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
import tempfile
import time
import unicodedata
from http.server import HTTPServer

_spec = importlib.util.spec_from_file_location('frame9_host_probe', Path(__file__).with_name('frame9_host_probe.py'))
probe = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(probe)
LIMIT = 65536
KIND = 'w03-host-observation'
SCOPE = 'w03.sandbox.observe'
FIELDS = {'tenantId', 'sourceIdentity', 'sourceCommit', 'correlationId', 'causationId',
          'authorityScope', 'artifactDigest', 'keyId'}
HEX = r'[0-9a-f]'


def require(ok):
    if not ok:
        raise ValueError('FRAME9_SECURE_PROBE_DENIED')


def profile(value, depth=0):
    require(depth <= 24)
    if value is None or type(value) is bool:
        return value
    if type(value) is int:
        require(abs(value) <= 9007199254740991)
        return value
    if type(value) is str:
        require(unicodedata.is_normalized('NFC', value))
        value.encode('utf-8', 'strict')
        return value
    if type(value) is list:
        return [profile(v, depth+1) for v in value]
    require(type(value) is dict and all(type(k) is str for k in value))
    return {profile(k, depth+1): profile(value[k], depth+1)
            for k in sorted(value, key=lambda s: s.encode('utf-16-be'))}


def canonical(kind, body):
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}', kind))
    value = profile({'domain': 'sovereign-cia/v1', 'kind': kind, 'body': body})
    raw = json.dumps(value, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
    require(len(raw) <= LIMIT)
    return raw


def unique(pairs):
    require(len(dict(pairs)) == len(pairs))
    return dict(pairs)


def minimize(snapshot):
    require(snapshot['support'] == 'available' and not any(snapshot['privacy'].values()))
    hw = snapshot['hardware']
    # Preserve the v1 producer shape. Remove model, kernel release, distro and uptime.
    reduced = {key: snapshot[key] for key in ('schema_version', 'collected_at', 'agent',
               'support', 'privacy', 'kernel_interfaces')}
    arch = snapshot['kernel']['architecture']
    reduced.update(os={'family': 'Linux', 'distribution': None},
                   kernel={'name': 'Linux', 'release': None, 'architecture': arch if arch in
                           ('x86_64','aarch64','arm64','armv7l','i386','i686','riscv64','ppc64le','s390x') else 'unknown'},
                   hardware={'product_model': None, 'cpu_model': None, 'logical_cpus': hw['logical_cpus'],
                             'memory': hw['memory']}, runtime={})
    return reduced


def signals(reduced, root=Path('/sys'), dev=Path('/dev')):
    hw = reduced['hardware']
    m = hw['memory']
    ratio = (100 * m['available_mib'] // m['total_mib']
             if m['available_mib'] is not None and m['total_mib'] else None)
    # A render node is an observation only. Do not infer a GPU backend or permission.
    render = any((dev / 'dri' / ('renderD' + str(i))).is_char_device() for i in range(128, 144))
    temps = []
    for i in range(16):
        raw = probe.read_limited(root / 'class' / 'thermal' / ('thermal_zone' + str(i)) / 'temp')
        if raw and re.fullmatch(r'-?[0-9]{1,6}', raw) and -40000 <= int(raw) <= 150000:
            temps.append(int(raw))
    return {'cpu': 'DETECTED' if hw['logical_cpus'] else 'UNKNOWN',
            'gpu': 'RENDER_NODE_PRESENT' if render else 'UNKNOWN',
            'computeBackend': 'UNKNOWN', 'python': 'RUNNING',
            'maxThermalMilliC': max(temps, default=None),
            'memoryPressure': 'UNKNOWN' if ratio is None else ('LOW_HEADROOM' if ratio < 10 else 'HEADROOM'),
            'confidence': 'OS_REPORTED', 'authority': 'NONE'}


def observation(binding, key, work):
    require(set(binding) == FIELDS and binding['authorityScope'] == SCOPE)
    require(binding['sourceIdentity'] == 'github.com:1408364881')
    require(re.fullmatch(HEX+'{40}', binding['sourceCommit']))
    require(re.fullmatch('sha256:'+HEX+'{64}', binding['artifactDigest']))
    require(re.fullmatch(HEX+'{64}', binding['causationId']))
    for k in ('tenantId', 'keyId', 'correlationId'):
        require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}', binding[k]))
    snapshot = minimize(probe.collect_snapshot())
    data = {'snapshot': snapshot, 'signals': signals(snapshot)}
    now = time.time_ns() // 1000000
    body = dict(binding, schemaVersion='w03-host/v1', issuedAt=now, expiresAt=now+30000,
                payloadDigest='sha256:'+hashlib.sha256(canonical('w03-host-payload', data)).hexdigest())
    # Ed25519 one-shot input must be seekable. No key or observation in argv or logs.
    raw = work / 'observation'
    raw.write_bytes(canonical(KIND, body))
    signature = subprocess.run(['openssl', 'pkeyutl', '-sign', '-rawin', '-inkey', str(key),
                                '-in', str(raw)], capture_output=True, check=True, timeout=3).stdout
    require(len(signature) == 64)
    proof = {'body': body, 'signature': base64.urlsafe_b64encode(signature).decode().rstrip('=')}
    return {'data': data, 'proof': proof}


def serve(config):
    require(set(config) == {'tls', 'peer', 'token', 'binding', 'signingKey'})
    tls, peer, binding = config['tls'], config['peer'], config['binding']
    require(set(peer) == {'fingerprint', 'workloadId'} and
            re.fullmatch(r'(?:[A-F0-9]{2}:){31}[A-F0-9]{2}', peer['fingerprint']))
    prefix = 'spiffe://sandbox.3xtrinity.test/tenant/'+binding['tenantId']+'/role/'
    require(tls['workloadId'] == prefix+'frame-9' and peer['workloadId'] == prefix+'kratt-prime')
    require(re.fullmatch(r'[A-Za-z0-9_-]{32,128}', config['token']))
    with tempfile.TemporaryDirectory(prefix='w03-frame-') as name:
        work = Path(name)
        for label, content in [('cert', tls['cert']), ('key', tls['key']), ('sign', config['signingKey'])]:
            with os.fdopen(os.open(work / label, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w') as stream:
                stream.write(content)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_3
        ctx.verify_mode = ssl.CERT_REQUIRED
        ctx.load_verify_locations(cadata=tls['ca'])
        ctx.load_cert_chain(work / 'cert', work / 'key')

        class Handler(probe.make_handler(config['token'], lambda: observation(binding, work/'sign', work))):
            def do_GET(self):
                sock = self.connection
                fp = hashlib.sha256(sock.getpeercert(binary_form=True)).hexdigest().upper()
                require(hmac.compare_digest(fp, peer['fingerprint'].replace(':', '')))
                require(sock.getpeercert()['subjectAltName'] == (('URI', peer['workloadId']),))
                require(self.path == '/v1/snapshot' and len(self.headers.get_all('Authorization', [])) == 1)
                super().do_GET()

        class Server(HTTPServer):
            def get_request(self):
                conn, addr = super().get_request()
                conn.settimeout(4)
                try:
                    return ctx.wrap_socket(conn, server_side=True), addr
                except Exception:
                    conn.close()
                    raise

            def handle_error(self, request, client_address):
                self.failed = True

        with Server(('127.0.0.1', 0), Handler) as server:
            server.timeout = 10
            print(json.dumps({'port': server.server_port, 'pid': os.getpid()}), flush=True)
            server.handle_request()
            require(not getattr(server, 'failed', False))


if __name__ == '__main__':
    try:
        raw = sys.stdin.buffer.read(LIMIT+1)
        require(0 < len(raw) <= LIMIT)
        serve(json.loads(raw.decode('utf-8'), object_pairs_hook=unique))
    except Exception:
        sys.exit('FRAME9_SECURE_PROBE_BLOCKED')
