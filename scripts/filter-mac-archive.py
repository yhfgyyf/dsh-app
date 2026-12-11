"""Strip only Finder's empty AppleDouble envelopes that contain one provenance attribute."""
import struct
import subprocess
import sys
import zipfile


def provenance_only(data):
    if len(data) < 50 or data[:8] != b"\x00\x05\x16\x07\x00\x02\x00\x00":
        return False
    if struct.unpack_from(">H", data, 24)[0] != 2:
        return False
    finder_id, start, size, fork_id, fork_offset, fork_size = struct.unpack_from(">6I", data, 26)
    if (finder_id, start, fork_id, fork_size) != (9, 50, 2, 0) or start + size != fork_offset or fork_offset != len(data):
        return False
    attr = (start + 32 + 3) & ~3
    if data[start:attr] != bytes(attr - start) or data[attr:attr + 4] != b"ATTR" or attr + 47 > len(data):
        return False
    total, payload, length = struct.unpack_from(">3I", data, attr + 8)
    flags, count, offset, value_size, entry_flags, name_size = struct.unpack_from(">HHIIHB", data, attr + 32)
    name = data[attr + 47:attr + 47 + name_size]
    return (flags, count, entry_flags, name) == (0, 1, 0, b"com.apple.provenance\x00") and (
        payload == offset and length == value_size and payload + length == total == len(data)
        and attr + 47 + name_size <= payload)


def filter_archive(path):
    with zipfile.ZipFile(path) as archive:
        removable = [entry.filename for entry in archive.infolist()
                     if entry.filename.startswith("__MACOSX/") and entry.filename.rsplit("/", 1)[-1].startswith("._")
                     and entry.file_size <= 4096 and provenance_only(archive.read(entry))]
    if any("\n" in name or "\r" in name for name in removable):
        raise ValueError("Cannot address this ZIP member by line")
    if removable:
        subprocess.run(["/usr/bin/zip", "-q", "-d", "-nw", path, "-@"], input="\n".join(removable)+"\n", text=True, check=True)
    print(f"Removed {len(removable)} provenance-only ZIP members")


if __name__ == "__main__":
    filter_archive(sys.argv[1])
