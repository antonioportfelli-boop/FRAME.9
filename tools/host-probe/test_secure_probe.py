import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from frame9_secure_probe import canonical, unique, signals, minimize, probe


class SecureProbeTest(unittest.TestCase):
    def test_minimized(self):
        raw = probe.collect_snapshot()
        raw['hardware']['product_model'] = 'do-not-publish'
        raw['runtime']['uptime_seconds'] = 'do-not-publish'
        data = minimize(raw)
        self.assertNotIn('do-not-publish', json.dumps(data))
        with TemporaryDirectory() as name:
            facts = signals(data, Path(name), Path(name))
            self.assertEqual(facts['authority'], 'NONE')
            self.assertIsNone(facts['maxThermalMilliC'])
            self.assertEqual(facts['gpu'], 'UNKNOWN')
        with self.assertRaises(ValueError):
            minimize(probe.collect_snapshot(include_hostname=True))

    def test_cia_profile(self):
        obj = {'õ': 'TÖEPÄRA', 'z': [9007199254740991, True, None, -1]}
        self.assertEqual(canonical('test', obj).decode(),
          '{"body":{"z":[9007199254740991,true,null,-1],"õ":"TÖEPÄRA"},"domain":"sovereign-cia/v1","kind":"test"}')
        for bad in (9007199254740992, 1.5, 'o\u0308', '\ud800', 'x'*65536):
            with self.assertRaises(ValueError):
                canonical('test', bad)
        with self.assertRaises(ValueError):
            json.loads('{"x":0,"x":1}', object_pairs_hook=unique)
