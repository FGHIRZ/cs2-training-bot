"""Valve texture (.vtex_c) reader: mip 0 -> RGBA image (needs Pillow for the BCn decode; LZ4 mips use lz4b)."""
import os, struct, io, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cs2res
from lz4b import lz4_block

FORMATS = {
    1: 'DXT1', 2: 'DXT5', 3: 'I8', 4: 'RGBA8888', 5: 'R16', 6: 'RG1616', 7: 'RGBA16161616', 8: 'R16F', 9: 'RG1616F',
    10: 'RGBA16161616F', 11: 'R32F', 12: 'RG3232F', 13: 'RGB323232F', 14: 'RGBA32323232F', 15: 'JPEG_RGBA8888',
    16: 'PNG_RGBA8888', 17: 'JPEG_DXT5', 18: 'PNG_DXT5', 19: 'BC6H', 20: 'BC7', 21: 'ATI2N', 22: 'IA88', 23: 'ETC2',
    24: 'ETC2_EAC', 25: 'R11_EAC', 26: 'RG11_EAC', 27: 'ATI1N', 28: 'BGRA8888', 29: 'WEBP_RGBA8888', 30: 'WEBP_DXT5',
    31: 'R32_UINT', 32: 'A8', 33: 'R8_UNORM',
}
BLOCK_BYTES = {'DXT1': 8, 'DXT5': 16, 'BC6H': 16, 'BC7': 16, 'ATI1N': 8, 'ATI2N': 16, 'ETC2': 8, 'ETC2_EAC': 16, 'R11_EAC': 8, 'RG11_EAC': 16}
DXGI = {'BC6H': 95, 'BC7': 98, 'ATI1N': 80, 'ATI2N': 83, 'DXT5': 77}


def mip_size(w, h, fmt_name, depth=1):
    bw = max(1, w); bh = max(1, h)
    if fmt_name in BLOCK_BYTES:
        return max(1, (bw + 3) // 4) * max(1, (bh + 3) // 4) * BLOCK_BYTES[fmt_name] * depth
    per = {'RGBA8888': 4, 'BGRA8888': 4, 'I8': 1, 'A8': 1, 'R8_UNORM': 1, 'R16': 2, 'RG1616': 4, 'R16F': 2, 'RG1616F': 4, 'R32F': 4, 'R32_UINT': 4}.get(fmt_name)
    if per is None:
        raise ValueError('unsupported vtex format ' + fmt_name)
    return bw * bh * per * depth


class VTex:
    def __init__(self, res_bytes):
        self.blocks = cs2res.blocks_of(res_bytes)
        data = next(d for t, d in self.blocks if t == b'DATA')
        self.header = data
        ver, flags = struct.unpack_from('<HH', data, 0)
        self.version = ver; self.flags = flags
        self.reflectivity = struct.unpack_from('<4f', data, 4)
        self.width, self.height, self.depth, fmt, self.num_mips, self.picmip = struct.unpack_from('<HHHBBI', data, 20)
        self.fmt = fmt; self.fmt_name = FORMATS.get(fmt, str(fmt))
        self.extra_offset, self.extra_count = struct.unpack_from('<II', data, 32)
        self.mip_method = 0; self.mip_sizes = None
        self.display_w = self.width; self.display_h = self.height
        p = 40 + self.extra_offset - 8
        for i in range(self.extra_count):
            t, off, size = struct.unpack_from('<III', data, p)
            start = p + 12 + (off - 8)
            if t == 3:  # METADATA
                dw, dh = struct.unpack_from('<HH', data, start + 2)
                # a 1x1 display rect on a texture that is not 4x4 is a placeholder, not a real crop
                if dw and dh and self.width >= dw and self.height >= dh and (dw != 1 or self.width == 4) and (dh != 1 or self.height == 4):
                    self.display_w, self.display_h = dw, dh
            elif t == 4:  # COMPRESSED_MIP_SIZE
                method, moff, mips = struct.unpack_from('<III', data, start)
                self.mip_method = method
                so = start + 12 + (moff - 8)
                self.mip_sizes = list(struct.unpack_from('<%di' % mips, data, so))
            p += 12
        # pixel data starts at the end of the resource: last block offset + size == resource data start
        size0, hv, ver0, boff, bcnt = struct.unpack_from('<IHHII', res_bytes, 0)
        self.piece_start = size0  # resource header "file size" == offset where DATA block's payload (pixels) begins
        if self.width == 0:
            raise ValueError('bad vtex')

    def mip_layout(self):
        """[(offset, stored_size, raw_size)] for each mip level (mips are stored smallest first, mip 0 last)."""
        if hasattr(self, '_layout'):
            return self._layout
        out = []
        off = self.piece_start
        for level in range(self.num_mips - 1, -1, -1):
            w = max(1, self.width >> level); h = max(1, self.height >> level)
            d = self.depth if (self.flags & 0x200) else 1  # VOLUME_TEXTURE flag: depth shrinks with mips
            raw_size = mip_size(w, h, self.fmt_name, d)
            stored = raw_size
            if self.mip_method and self.mip_sizes is not None and level < len(self.mip_sizes):
                if self.mip_sizes[level] < raw_size:
                    stored = self.mip_sizes[level]
            out.append((off, stored, raw_size, level))
            off += stored
        self._layout = out
        return out

    def raw_mip0(self):
        raw_size = mip_size(self.width, self.height, self.fmt_name, self.depth)
        ent = next(e for e in self.mip_layout() if e[3] == 0)
        base, stored = ent[0], ent[1]
        if stored < raw_size and self.mip_method:
            comp = self._src[base:base + stored]
            if self.mip_method == 1:  # LZ4 raw block
                out, _ = lz4_block(comp, raw_size)
                if len(out) < raw_size:
                    raise ValueError('lz4 mip short: %d < %d' % (len(out), raw_size))
                return bytes(out[:raw_size])
            elif self.mip_method == 2:
                import zstandard
                return zstandard.ZstdDecompressor().decompress(comp, max_output_size=raw_size)
            raise ValueError('bad mip compression %d' % self.mip_method)
        return self._src[base:base + raw_size]

    def open(self, res_bytes):
        self._src = res_bytes
        return self

    def decode(self):
        """-> PIL RGBA image (top-down rows, DisplayRect cropped)."""
        from PIL import Image
        fmt = self.fmt_name
        if fmt in ('JPEG_RGBA8888', 'JPEG_DXT5'):
            im = Image.open(io.BytesIO(self._src[self.piece_start:]))
            return im.convert('RGBA')
        if fmt in ('PNG_RGBA8888', 'PNG_DXT5'):
            im = Image.open(io.BytesIO(self._src[self.piece_start:]))
            return im.convert('RGBA')
        if fmt in ('WEBP_RGBA8888', 'WEBP_DXT5'):
            im = Image.open(io.BytesIO(self._src[self.piece_start:]))
            return im.convert('RGBA')
        raw = self.raw_mip0()
        w, h = self.width, self.height
        if fmt == 'RGBA8888':
            im = Image.frombytes('RGBA', (w, h), raw)
        elif fmt == 'BGRA8888':
            im = Image.frombytes('RGBA', (w, h), raw, 'raw', 'BGRA')
        elif fmt in ('I8', 'R8_UNORM', 'A8'):
            im = Image.frombytes('L', (w, h), raw).convert('RGBA')
        elif fmt in ('DXT1', 'DXT5'):
            dds = self._dds_header(w, h, fmt) + raw
            im = Image.open(io.BytesIO(dds)).convert('RGBA')
        elif fmt in DXGI:
            dds = self._dds_header(w, h, fmt) + raw
            im = Image.open(io.BytesIO(dds)).convert('RGBA')
        else:
            raise ValueError('cannot decode vtex format ' + fmt)
        if self.display_w != w or self.display_h != h:
            im = im.crop((0, 0, self.display_w, self.display_h))
        return im

    def _dds_header(self, w, h, fmt):
        if fmt in ('DXT1', 'DXT5'):
            fourcc = fmt.encode('ascii')
            out = bytearray(b'DDS ')
            out += struct.pack('<IIIIIII', 124, 0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, h, w, mip_size(w, h, fmt), 0, 1)
            out += b'\0' * 44
            out += struct.pack('<II4sIIIII', 32, 0x4, fourcc, 0, 0, 0, 0, 0)
            out += struct.pack('<IIIII', 0x1000, 0, 0, 0, 0)
            return bytes(out)
        # DX10 header
        out = bytearray(b'DDS ')
        out += struct.pack('<IIIIIII', 124, 0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, h, w, mip_size(w, h, fmt), 0, 1)
        out += b'\0' * 44
        out += struct.pack('<II4sIIIII', 32, 0x4, b'DX10', 0, 0, 0, 0, 0)
        out += struct.pack('<IIIII', 0x1000, 0, 0, 0, 0)
        out += struct.pack('<IIIII', DXGI[fmt], 3, 0, 1, 0)
        return bytes(out)


def info(res_bytes):
    vt = VTex(res_bytes)
    vt._src = res_bytes
    return vt


def decode(res_bytes):
    vt = VTex(res_bytes)
    vt.open(res_bytes)
    # for embedded image formats the image lives right at piece_start
    return vt.decode()
