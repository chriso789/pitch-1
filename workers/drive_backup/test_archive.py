import io
import json
import os
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path

from cryptography.exceptions import InvalidTag

from archive import capture, encoded, read_header, recover

COVERAGE = {"version": 1, "tables": {"contacts": ["id", "tenant_id", "name"]},
            "tenant_prefix_buckets": ["documents"]}
A = "00000000-0000-4000-8000-000000000001"
B = "00000000-0000-4000-8000-000000000002"


def fixture(tenant, record_tenant=None):
    stream = io.BytesIO()
    key = os.urandom(32)
    header = {"tenant": tenant, "run": tenant, "schema": 1, "kms_key": "test-key"}
    records = [("record", "contacts", tenant, encoded({"id": tenant, "tenant_id": record_tenant or tenant, "name": tenant}))]
    files = [("documents", tenant + "/sample.pdf", tenant.encode() * 16384)]
    capture(stream, header, key, records, files, "2026-12-10T18:00:00+00:00")
    stream.seek(0)
    return stream, key


class ArchiveTest(unittest.TestCase):
    def test_two_disposable_companies_recover_to_distinct_staging_databases(self):
        with tempfile.TemporaryDirectory() as root:
            for tenant, other in ((A, B), (B, A)):
                stream, key = fixture(tenant)
                db_path = Path(root) / (tenant + ".sqlite")
                started = time.perf_counter()
                report = recover(stream, read_header(stream), key, COVERAGE, set(), db_path)
                duration = time.perf_counter() - started
                self.assertEqual((report["records"], report["files"]), (1, 1))
                with sqlite3.connect(db_path) as db:
                    rows = db.execute("select kind,key,body from recovered").fetchall()
                self.assertEqual(json.loads(rows[0][2])["tenant_id"], tenant)
                self.assertEqual(rows[1][2], tenant.encode() * 16384)
                self.assertNotIn(other, str(rows))
                print(f"fixture: {report['records']} row, {len(rows[1][2])} verified file bytes, staging replay {duration:.4f}s")

    def test_ledger_replay_and_dry_run(self):
        stream, key = fixture(A)
        erasures = {("record", "contacts", A), ("file", "documents", A + "/sample.pdf")}
        self.assertEqual(recover(stream, read_header(stream), key, COVERAGE, erasures)["erased"], 2)

    def test_cross_tenant_and_corrupt_archives_fail_without_staging_artifact(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root) / "restore.sqlite"
            stream, key = fixture(A, record_tenant=B)
            with self.assertRaisesRegex(ValueError, "record_tenant"):
                recover(stream, read_header(stream), key, COVERAGE, set(), target)
            self.assertFalse(target.exists())
            stream, key = fixture(A)
            corrupted = bytearray(stream.getvalue())
            corrupted[-1] ^= 1
            corrupt_stream = io.BytesIO(corrupted)
            with self.assertRaises(InvalidTag):
                recover(corrupt_stream, read_header(corrupt_stream), key, COVERAGE, set(), target)
            self.assertFalse(target.exists())

    def test_interruption_and_wrong_key_fail_closed(self):
        stream, key = fixture(A)
        partial = io.BytesIO(stream.getvalue()[:-24])
        with self.assertRaisesRegex(ValueError, "truncated_archive"):
            recover(partial, read_header(partial), key, COVERAGE, set())
        with self.assertRaises(InvalidTag):
            recover(stream, read_header(stream), os.urandom(32), COVERAGE, set())

    def test_schema_mismatch_and_existing_destination_refused(self):
        stream, key = fixture(A)
        header = read_header(stream)
        with self.assertRaisesRegex(ValueError, "unsupported_schema"):
            recover(stream, header, key, {**COVERAGE, "version": 2}, set())
        with tempfile.TemporaryDirectory() as root:
            target = Path(root) / "existing.sqlite"
            target.write_bytes(b"untouched")
            with self.assertRaises(FileExistsError):
                recover(stream, header, key, COVERAGE, set(), target)
            self.assertEqual(target.read_bytes(), b"untouched")


if __name__ == "__main__":
    unittest.main()
