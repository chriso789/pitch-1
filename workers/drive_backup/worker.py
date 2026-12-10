"""Operator-only backup runner. Deploy as a supervised job with workload identity."""
import argparse
import hashlib
import os
import sys
import tempfile
import uuid
from pathlib import Path
from urllib.parse import quote, urlparse

import google.auth
import psycopg
import requests
from google.cloud import kms
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload, MediaIoBaseDownload
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from archive import capture, context, encoded, read_header, recover

import json

COVERAGE = json.loads(Path(__file__).with_name("coverage.json").read_text())
MAX_OBJECT = 32 * 1024 * 1024
MAX_ARCHIVE = 1024 * 1024 * 1024
FOLDER = "application/vnd.google-apps.folder"


def required(name):
    return os.environ[name]


def connect():
    return psycopg.connect(required("PITCH_BACKUP_DATABASE_URL"), autocommit=True, row_factory=dict_row)


def hash_file(path):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


class Destination:
    def __init__(self):
        credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/drive",
                                                     "https://www.googleapis.com/auth/cloud-platform"])
        self.drive = build("drive", "v3", credentials=credentials, cache_discovery=False)
        self.kms = kms.KeyManagementServiceClient(credentials=credentials)
        self.key_name = required("PITCH_BACKUP_KMS_KEY")
        self.approved_users = set(required("PITCH_BACKUP_DRIVE_ALLOWED_USERS").lower().split(","))
        self.shared_drive = required("PITCH_BACKUP_SHARED_DRIVE_ID")

    def info(self, identifier):
        try:
            return self.drive.files().get(fileId=identifier, supportsAllDrives=True,
                fields="id,parents,driveId,trashed,mimeType,sha256Checksum,size,appProperties,capabilities(canAddChildren)").execute(num_retries=3)
        except HttpError as error:
            if error.resp.status == 404:
                return None
            raise

    def authorized_folder(self, identifier):
        metadata = self.info(identifier)
        if (not metadata or metadata.get("trashed") or metadata.get("driveId") != self.shared_drive
                or metadata.get("mimeType") != FOLDER or not metadata["capabilities"].get("canAddChildren")):
            raise ValueError("drive_folder_invalid")
        response = self.drive.permissions().list(fileId=identifier, supportsAllDrives=True, pageSize=100,
            fields="nextPageToken,permissions(type,emailAddress,deleted)").execute(num_retries=3)
        if response.get("nextPageToken") or not response.get("permissions"):
            raise ValueError("drive_permissions_unverifiable")
        if any(p.get("type") != "user" or p.get("emailAddress", "").lower() not in self.approved_users
               for p in response["permissions"] if not p.get("deleted")):
            raise ValueError("drive_permissions_not_allowed")
        return metadata

    def reserve(self):
        return self.drive.files().generateIds(count=1, space="drive").execute(num_retries=3)["ids"][0]

    def wrap(self, key, header):
        result = self.kms.encrypt(request={"name": self.key_name, "plaintext": key,
                                           "additional_authenticated_data": context(header)})
        return result.ciphertext.hex()

    def unwrap(self, header):
        if header["kms_key"] != self.key_name:
            raise ValueError("unexpected_kms_key")
        result = self.kms.decrypt(request={"name": self.key_name,
                                           "ciphertext": bytes.fromhex(header["wrapped_key"]),
                                           "additional_authenticated_data": context(header)})
        return result.plaintext


def tenant_folder(conn, remote, job):
    remote.authorized_folder(job["root_id"])
    folder_id = job["folder_id"]
    if not folder_id:
        folder_id = remote.reserve()
        conn.execute("update backup_control.destinations set folder_id=%s where tenant_id=%s", (folder_id, job["tenant_id"]))
    if not remote.info(folder_id):
        remote.drive.files().create(body={"id": folder_id, "name": f"{job['name']} — {job['tenant_id']}",
            "mimeType": FOLDER, "parents": [job["root_id"]], "appProperties": {"pitchTenant": str(job["tenant_id"])}},
            supportsAllDrives=True).execute(num_retries=3)
    folder = remote.authorized_folder(folder_id)
    if folder.get("parents") != [job["root_id"]] or folder.get("appProperties", {}).get("pitchTenant") != str(job["tenant_id"]):
        raise ValueError("drive_folder_tenant_mismatch")
    return folder_id


def snapshot_records(conn, tenant):
    for table, columns in COVERAGE["tables"].items():
        tenant_field = "id" if table == "tenants" else "tenant_id"
        statement = sql.SQL("select to_jsonb(r) as row from (select {} from public.{} where {}=%s order by id) r").format(
            sql.SQL(",").join(map(sql.Identifier, columns)), sql.Identifier(table), sql.Identifier(tenant_field))
        with conn.cursor(name=f"backup_{table}") as cursor:
            cursor.execute(statement, (tenant,))
            for result in cursor:
                row = result["row"]
                yield "record", table, row["id"], encoded(row)


def storage_inventory(conn, tenant):
    return conn.execute("""select id, bucket_id, name, version, updated_at
        from storage.objects where bucket_id=any(%s) and starts_with(name,%s)
        order by bucket_id, name""", (COVERAGE["tenant_prefix_buckets"], str(tenant) + "/")).fetchall()


def storage_bytes(objects):
    origin = required("PITCH_BACKUP_SUPABASE_URL").rstrip("/")
    parsed = urlparse(origin)
    if parsed.scheme != "https" or not parsed.hostname or not parsed.hostname.endswith(".supabase.co") or parsed.path:
        raise ValueError("invalid_storage_origin")
    with requests.Session() as client:
        client.headers.update({"Authorization": f"Bearer {required('PITCH_BACKUP_STORAGE_TOKEN')}"})
        for item in objects:
            url = f"{origin}/storage/v1/object/authenticated/{quote(item['bucket_id'], safe='')}/{quote(item['name'], safe='/')}"
            with client.get(url, stream=True, timeout=(10, 90), allow_redirects=False) as response:
                if response.status_code != 200:
                    raise ValueError("storage_download_failed")
                payload = bytearray()
                for chunk in response.iter_content(1024 * 1024):
                    payload.extend(chunk)
                    if len(payload) > MAX_OBJECT:
                        raise ValueError("storage_object_exceeds_limit")
                yield item["bucket_id"], item["name"], bytes(payload)


def run_backup(conn, remote, job):
    tenant, run = str(job["tenant_id"]), str(job["id"])
    folder = tenant_folder(conn, remote, job)
    file_id = job["drive_file_id"]
    if not file_id:
        file_id = remote.reserve()
        conn.execute("update backup_control.runs set drive_file_id=%s where id=%s", (file_id, run))
    expected = job["envelope_sha256"]
    recovery_point = job["recovery_point"]
    captured_version = job["captured_version"]
    with tempfile.TemporaryDirectory(prefix="pitch-backup-") as directory:
        path = Path(directory) / "encrypted.pdr"
        if not remote.info(file_id):
            header = {"tenant": tenant, "run": run, "schema": COVERAGE["version"], "kms_key": remote.key_name}
            key = os.urandom(32)
            header["wrapped_key"] = remote.wrap(key, header)
            with conn.transaction():
                conn.execute("set transaction isolation level repeatable read read only")
                recovery_point = conn.execute("select transaction_timestamp() as captured").fetchone()["captured"]
                captured_version = conn.execute(
                    "select change_version from backup_control.destinations where tenant_id=%s",
                    (tenant,),
                ).fetchone()["change_version"]
                inventory = storage_inventory(conn, tenant)
                with path.open("wb") as out:
                    class BoundedStream:
                        def write(self, data):
                            if out.tell() + len(data) > MAX_ARCHIVE:
                                raise ValueError("archive_exceeds_limit")
                            return out.write(data)
                    capture(BoundedStream(), header, key, snapshot_records(conn, tenant), storage_bytes(inventory),
                            recovery_point.isoformat())
            if storage_inventory(conn, tenant) != inventory:
                raise ValueError("storage_changed_during_capture")
            expected = hash_file(path)
            conn.execute("update backup_control.runs set envelope_sha256=%s,recovery_point=%s,captured_version=%s where id=%s",
                         (expected, recovery_point, captured_version, run))
            upload = remote.drive.files().create(
                body={"id": file_id, "name": f"{run}.pdr", "parents": [folder],
                      "appProperties": {"pitchTenant": tenant, "pitchBackup": run}},
                media_body=MediaFileUpload(str(path), mimetype="application/octet-stream", resumable=True,
                                           chunksize=8 * 1024 * 1024),
                supportsAllDrives=True, fields="id",
            )
            result = None
            while result is None:
                _, result = upload.next_chunk(num_retries=3)
        verify_remote(remote, file_id, folder, tenant, run, expected, path)
        with path.open("rb") as stream:
            header = read_header(stream)
            if (header["tenant"], header["run"]) != (tenant, run):
                raise ValueError("archive_tenant_mismatch")
            summary = recover(stream, header, remote.unwrap(header), COVERAGE, set())
        summary["bytes"] = path.stat().st_size
        with conn.transaction():
            conn.execute("""update backup_control.runs set state='verified',finished_at=now(),metrics=%s,error_code=null
                where id=%s""", (Jsonb(summary), run))
            if captured_version is not None:
                conn.execute("""update backup_control.destinations
                    set verified_version=greatest(verified_version,%s) where tenant_id=%s""",
                    (captured_version, tenant))


def verify_remote(remote, file_id, folder, tenant, run, expected, path):
    metadata = remote.info(file_id)
    if (not expected or not metadata or metadata.get("trashed") or metadata.get("parents") != [folder]
            or metadata.get("driveId") != remote.shared_drive or metadata.get("sha256Checksum") != expected
            or int(metadata.get("size", 0)) > MAX_ARCHIVE
            or metadata.get("appProperties") != {"pitchTenant": tenant, "pitchBackup": run}):
        raise ValueError("drive_integrity_or_binding_mismatch")
    with path.open("wb") as out:
        downloader = MediaIoBaseDownload(out, remote.drive.files().get_media(fileId=file_id, supportsAllDrives=True),
                                        chunksize=8 * 1024 * 1024)
        done = False
        while not done:
            _, done = downloader.next_chunk(num_retries=3)
            if out.tell() > MAX_ARCHIVE:
                raise ValueError("archive_exceeds_limit")
    if hash_file(path) != expected:
        raise ValueError("drive_ciphertext_checksum_mismatch")


def run_scheduled(conn, remote):
    root = required("PITCH_BACKUP_ROOT_ID")
    remote.authorized_folder(root)
    conn.execute("""insert into backup_control.drive_root (root_id) values (%s)
        on conflict (singleton) do update set root_id=excluded.root_id
        where backup_control.drive_root.root_id is distinct from excluded.root_id""", (root,))
    conn.execute("""with destinations as (
        insert into backup_control.destinations (tenant_id,root_id,enabled)
        select id,%s,true from public.tenants
        on conflict (tenant_id) do update set enabled=true
        where not backup_control.destinations.enabled
        returning tenant_id
    )
    insert into backup_control.runs (tenant_id,schedule_key)
    select tenant_id,'initial' from destinations
    on conflict (tenant_id,schedule_key) do nothing""", (root,))
    conn.execute("""update backup_control.runs set state='failed',error_code='retry_limit'
        where state='running' and attempts>=5 and lease_until<now()""")
    conn.execute("""insert into backup_control.runs(tenant_id,schedule_key)
        select tenant_id, 'nightly:' || (now() at time zone 'UTC')::date::text
        from backup_control.destinations d where enabled
          and not exists (select from backup_control.runs r where r.tenant_id=d.tenant_id
            and r.schedule_key='initial' and r.state in ('pending','running'))
        on conflict (tenant_id,schedule_key) do nothing""")
    conn.execute("""insert into backup_control.runs(tenant_id,schedule_key)
        select d.tenant_id, 'change:' || d.change_version::text
        from backup_control.destinations d
        where d.enabled and d.change_version>d.verified_version
          and not exists (select from backup_control.runs r
            where r.tenant_id=d.tenant_id and r.state in ('pending','running'))
        on conflict (tenant_id,schedule_key) do nothing""")
    candidates = conn.execute("""select r.*,d.folder_id,d.root_id,t.name
        from backup_control.runs r join backup_control.destinations d using (tenant_id)
        join public.tenants t on t.id=r.tenant_id
        where d.enabled and r.next_attempt_at<=now() and r.attempts<5
          and (r.state='pending' or (r.state='running' and r.lease_until<now()))
        order by r.requested_at limit 25""").fetchall()
    for job in candidates:
        lock = f"pitch-drive-backup:{job['tenant_id']}"
        if not conn.execute("select pg_try_advisory_lock(hashtextextended(%s,0)) as locked", (lock,)).fetchone()["locked"]:
            continue
        try:
            claimed = conn.execute("""update backup_control.runs
                set state='running',attempts=attempts+1,lease_until=now()+interval '15 minutes'
                where id=%s and next_attempt_at<=now() and attempts<5
                and (state='pending' or (state='running' and lease_until<now()))
                returning attempts,drive_file_id,envelope_sha256,recovery_point,captured_version""", (job["id"],)).fetchone()
            if not claimed:
                continue
            job.update(claimed)
            destination = conn.execute("select folder_id,root_id,enabled from backup_control.destinations where tenant_id=%s",
                                       (job["tenant_id"],)).fetchone()
            if not destination["enabled"]:
                conn.execute("update backup_control.runs set state='pending',attempts=attempts-1 where id=%s", (job["id"],))
                continue
            job.update(destination)
            try:
                run_backup(conn, remote, job)
            except Exception as error:
                # Exception text from providers can contain paths, contact names or secrets.
                code = f"drive_http_{error.resp.status}" if isinstance(error, HttpError) else type(error).__name__
                attempts = claimed["attempts"]
                conn.execute("""update backup_control.runs set state=%s,error_code=%s,
                    next_attempt_at=now()+make_interval(mins=>%s) where id=%s""",
                    ("failed" if attempts >= 5 else "pending", code, 2 ** attempts, job["id"]))
                print(f"backup {job['id']} {code}", file=sys.stderr)
        finally:
            conn.execute("select pg_advisory_unlock(hashtextextended(%s,0))", (lock,))


def restore(conn, remote, args):
    job = conn.execute("""select r.*,d.folder_id,d.root_id,t.name
        from backup_control.runs r join backup_control.destinations d using(tenant_id)
        join public.tenants t on t.id=r.tenant_id
        where r.id=%s and r.tenant_id=%s and r.state='verified'""", (args.run, args.tenant)).fetchone()
    if not job:
        raise ValueError("verified_backup_not_found")
    folder = tenant_folder(conn, remote, job)
    with tempfile.TemporaryDirectory(prefix="pitch-restore-") as directory:
        encrypted = Path(directory) / "encrypted.pdr"
        verify_remote(remote, job["drive_file_id"], folder, str(args.tenant), str(args.run),
                      job["envelope_sha256"], encrypted)
        with conn.transaction():
            # Blocks ledger writes for the private staging replay. Production import is unsupported.
            conn.execute("lock table backup_control.erasures in share mode")
            instructions = conn.execute("""select target_kind,namespace,target_key
                from backup_control.erasures where tenant_id=%s""", (args.tenant,)).fetchall()
            erasures = {(row["target_kind"], row["namespace"], row["target_key"]) for row in instructions}
            with encrypted.open("rb") as stream:
                header = read_header(stream)
                if (header["tenant"], header["run"]) != (str(args.tenant), str(args.run)):
                    raise ValueError("archive_tenant_mismatch")
                print(json.dumps(recover(stream, header, remote.unwrap(header), COVERAGE,
                                         erasures, args.destination)))


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run")
    check = commands.add_parser("verify-destination")
    check.add_argument("root_id")
    manual = commands.add_parser("enqueue")
    manual.add_argument("tenant", type=uuid.UUID)
    recovery = commands.add_parser("restore")
    recovery.add_argument("tenant", type=uuid.UUID)
    recovery.add_argument("run", type=uuid.UUID)
    recovery.add_argument("--destination", help="Private, non-existing staging SQLite path; omit for dry run")
    args = parser.parse_args()
    try:
        if args.command == "verify-destination":
            Destination().authorized_folder(args.root_id)
            print("Drive destination verified")
            return
        with connect() as conn:
            if args.command == "enqueue":
                with conn.transaction():
                    enabled = conn.execute("select enabled from backup_control.destinations where tenant_id=%s for update",
                                           (args.tenant,)).fetchone()
                    if not enabled or not enabled["enabled"]:
                        raise ValueError("destination_not_enabled")
                    row = conn.execute("""select id from backup_control.runs where tenant_id=%s
                        and state in ('pending','running') order by requested_at limit 1""", (args.tenant,)).fetchone()
                    if not row:
                        row = conn.execute("""insert into backup_control.runs(tenant_id,schedule_key)
                            values (%s,'manual:'||gen_random_uuid()) returning id""", (args.tenant,)).fetchone()
                    print(row["id"])
            elif args.command == "run":
                run_scheduled(conn, Destination())
            else:
                restore(conn, Destination(), args)
    except Exception as error:
        print(f"drive-backup: {type(error).__name__}", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
