"""Read Source 2 resources (.vmdl_c, .vmat_c, .vtex_c, .vnmskel_c, .vnmclip_c) straight out of a CS2 VPK install.

No game files are shipped with the duel simulator: the extractor tools read your own install, turn the parts they
need into plain numbers / textures, and write them under src/assets/. Run tools/extract_agents.py.
"""
import os, struct, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vpk, kv3

DEFAULT_CS2 = r"K:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\csgo\pak01_dir.vpk"


class Vpk:
    def __init__(self, dirpath):
        self.dir = dirpath
        self.entries, self.raw, self.dataoff = vpk.read_dir(dirpath)

    def has(self, name):
        return name in self.entries

    def get(self, name):
        return vpk.get(self.dir, self.entries, self.raw, self.dataoff, name)


def blocks_of(b):
    """Resource file -> list of (fourcc bytes, block bytes)."""
    size, hv, ver, boff, bcnt = struct.unpack_from('<IHHII', b, 0)
    p = 8 + boff
    out = []
    for i in range(bcnt):
        t = bytes(b[p:p + 4]); off, ln = struct.unpack_from('<II', b, p + 4)
        out.append((t, bytes(b[p + 4 + off: p + 4 + off + ln])))
        p += 12
    return out


def kv3_block(block):
    """Decode a KV3 block (the block bytes include the 16-byte hash + the KV3 header)."""
    return kv3.parse_bytes(block, 0, len(block))


def resource_kv3(b, fourcc=b'DATA'):
    for t, data in blocks_of(b):
        if t == fourcc:
            return kv3_block(data)
    raise KeyError(fourcc)


def resource_blocks(b):
    return blocks_of(b)


def load_resource(path, vpk_obj=None):
    """Read a resource by VPK path ('agents/models/.../x.vmdl_c') or from disk."""
    if os.path.isfile(path):
        return open(path, 'rb').read()
    return vpk_obj.get(path)
