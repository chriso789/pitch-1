"""Tenant-bound authenticated recovery archive shared by capture and staging restore."""
import hashlib
import json
import os
import sqlite3
import struct
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"PITCHDR1\n"
MAX_FRAME = 40 * 1024 * 1024


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def context(header):
    return encoded({key: header[key] for key in ("tenant", "run", "schema")})


def frame_context(header, index):
    return encoded(header) + struct.pack(">Q", index)


def write_frame(stream, cipher, header, index, payload):
    if len(payload) > MAX_FRAME - 64:
        raise ValueError("archive_frame_limit")
    nonce = os.urandom(12)
    data = nonce + cipher.encrypt(nonce, payload, frame_context(header, index))
    stream.write(struct.pack(">I", len(data)))
    stream.write(data)


def capture(stream, header, key, records, files, recovery_point):
    stream.write(MAGIC + encoded(header) + b"\n")
    cipher = AESGCM(key)
    inventory = []
    counts = {}
    for kind, namespace, key_id, data in records:
        info = {"kind": kind, "namespace": namespace, "key": key_id, "size": len(data), "sha256": digest(data)}
        write_frame(stream, cipher, header, len(inventory), encoded(info) + b"\n" + data)
        inventory.append(info)
        counts[namespace] = counts.get(namespace, 0) + 1
    for bucket, path, data in files:
        if not path.startswith(header["tenant"] + "/"):
            raise ValueError("file_tenant_mismatch")
        info = {"kind": "file", "namespace": bucket, "key": path, "size": len(data), "sha256": digest(data)}
        write_frame(stream, cipher, header, len(inventory), encoded(info) + b"\n" + data)
        inventory.append(info)
    manifest = {
        "kind": "manifest", "tenant": header["tenant"], "run": header["run"], "schema": header["schema"],
        "recovery_point": recovery_point, "record_counts": counts,
        "file_count": sum(entry["kind"] == "file" for entry in inventory),
        "dependencies": [], "entries": inventory,
    }
    write_frame(stream, cipher, header, len(inventory), encoded(manifest))
    return manifest


def read_header(stream):
    if stream.readline(len(MAGIC) + 1) != MAGIC:
        raise ValueError("invalid_archive")
    line = stream.readline(16384)
    if not line.endswith(b"\n"):
        raise ValueError("invalid_header")
    return json.loads(line)


def verified_entries(stream, header, key, coverage):
    cipher = AESGCM(key)
    inventory = []
    counts = {}
    seen = set()
    while size_bytes := stream.read(4):
        if len(size_bytes) != 4:
            raise ValueError("truncated_archive")
        size = struct.unpack(">I", size_bytes)[0]
        if not 28 <= size <= MAX_FRAME:
            raise ValueError("invalid_frame_size")
        data = stream.read(size)
        if len(data) != size:
            raise ValueError("truncated_archive")
        plain = cipher.decrypt(data[:12], data[12:], frame_context(header, len(inventory)))
        head, sep, body = plain.partition(b"\n")
        info = json.loads(head)
        if info["kind"] == "manifest":
            if sep or stream.read(1) or info["entries"] != inventory or info["record_counts"] != counts:
                raise ValueError("manifest_mismatch")
            if info["dependencies"] or info["file_count"] != sum(i["kind"] == "file" for i in inventory):
                raise ValueError("manifest_mismatch")
            if any(info[k] != header[k] for k in ("tenant", "run", "schema")):
                raise ValueError("manifest_binding_mismatch")
            yield info, b""
            return
        if not sep or info["size"] != len(body) or info["sha256"] != digest(body):
            raise ValueError("entry_checksum_mismatch")
        identity = (info["kind"], info["namespace"], info["key"])
        if identity in seen:
            raise ValueError("duplicate_entry")
        seen.add(identity)
        if info["kind"] == "record":
            row = json.loads(body)
            table = info["namespace"]
            expected_tenant = row.get("id" if table == "tenants" else "tenant_id")
            if (table not in coverage["tables"] or set(row) != set(coverage["tables"][table])
                    or expected_tenant != header["tenant"] or row["id"] != info["key"]):
                raise ValueError("record_tenant_or_schema_mismatch")
            counts[table] = counts.get(table, 0) + 1
        elif info["kind"] != "file" or info["namespace"] not in coverage["tenant_prefix_buckets"] or not info["key"].startswith(header["tenant"] + "/"):
            raise ValueError("file_tenant_or_schema_mismatch")
        inventory.append(info)
        yield info, body
    raise ValueError("missing_manifest")


def recover(stream, header, key, coverage, erasures, destination=None):
    """Verify and optionally write a private, isolated SQLite recovery workspace."""
    if header["schema"] != coverage["version"]:
        raise ValueError("unsupported_schema")
    target = Path(destination) if destination else None
    db = None
    created = False
    counts = {"records": 0, "files": 0, "erased": 0}
    try:
        if target:
            if not target.parent.is_dir() or target.parent.stat().st_mode & 0o077:
                raise ValueError("restore_directory_must_be_private")
            fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            created = True
            os.close(fd)
            db = sqlite3.connect(target)
            db.execute("CREATE TABLE recovered(kind TEXT, namespace TEXT, key TEXT, body BLOB, PRIMARY KEY(kind,namespace,key))")
        for info, data in verified_entries(stream, header, key, coverage):
            if info["kind"] == "manifest":
                recovery_point = info["recovery_point"]
                continue
            identity = (info["kind"], info["namespace"], info["key"])
            if identity in erasures:
                counts["erased"] += 1
                continue
            if db is not None:
                db.execute("INSERT INTO recovered VALUES(?,?,?,?)", (*identity, data))
            counts["records" if info["kind"] == "record" else "files"] += 1
        if db is not None:
            db.commit()
        return {**counts, "recovery_point": recovery_point}
    except BaseException:
        if db is not None:
            db.close()
            db = None
        if created:
            target.unlink(missing_ok=True)
        raise
    finally:
        if db is not None:
            db.close()
