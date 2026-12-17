import struct, json, sys
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lz4b import lz4_block
class S:
    def __init__(s, b, i, n): s.b, s.i, s.end = b, i, n
def parse(path, data_off, data_len):
    return parse_bytes(open(path,'rb').read(), data_off, data_len)

def parse_bytes(src, data_off, data_len):
    d = bytes(src[data_off:data_off+data_len])
    H = struct.unpack_from('<25I', d, 20)
    nb1, ni1, ne1 = H[2], H[3], H[4]
    u1, c1, u2, c2 = H[13], H[14], H[15], H[16]
    nb2, ns2, ni2, ne2, _ty, nobj = H[17], H[18], H[19], H[20], H[21], H[22]
    start = 120
    comp = H[0]  # 0 = uncompressed, 1 = LZ4, 2 = Zstd
    if comp == 2:
        import zstandard
        zd = zstandard.ZstdDecompressor()
        b1 = zd.decompress(d[start:start+c1], max_output_size=u1) if c1 else d[start:start+u1]
        b2 = zd.decompress(d[start+c1:start+c1+c2], max_output_size=u2) if c2 else d[start+c1:start+c1+u2]
    elif comp == 1:
        b1, _ = lz4_block(d[start:start+c1]); b2, _ = lz4_block(d[start+c1:start+c1+c2])
    else:
        b1 = d[start:start+u1]; b2 = d[start+c1:start+c1+u2]
    assert len(b1) == u1 and len(b2) == u2
    # buffer1: bytes(strings live at end of bytes? find via int count)
    p = (nb1 + 3) & ~3
    ints1 = list(struct.unpack_from('<%di' % ni1, b1, p)); p += ni1*4
    if ne1: p = (p + 7) & ~7
    dbl1_off = p
    nstr = ints1[0]
    # strings: the last part of the bytes region
    strings = []; q = 0
    for _ in range(nstr):
        e = b1.index(0, q); strings.append(bytes(b1[q:e]).decode('utf-8','replace')); q = e + 1
    aux = {'bytes': S(b1, q, nb1), 'ints': S(ints1, 1, ni1), 'dbl': S(b1, dbl1_off, ne1)}
    # buffer2
    p = 0
    objc = list(struct.unpack_from('<%di' % nobj, b2, 0)); p = nobj*4
    bytes2 = S(b2, p, nb2); p += nb2; p = (p+1)&~1
    shorts2 = S(b2, p, 0); p += ns2*2; p = (p+3)&~3
    ints2 = list(struct.unpack_from('<%di' % ni2, b2, p)); p += ni2*4
    if ne2: p = (p+7)&~7
    dbl2 = S(b2, p, ne2); p += ne2*8
    nblk = H[9]
    tail = H[12]  # bytes of u16 compressed-chunk sizes after the trailer
    tend = len(b2) - tail - 4
    blobsz = list(struct.unpack_from('<%dI' % nblk, b2, tend-4*nblk))
    types = S(b2, p, tend-4*nblk)
    blobdata = b''
    if nblk and H[10]:
        if comp == 2:
            import zstandard
            blobdata = zstandard.ZstdDecompressor().decompress(d[start+c1+c2:], max_output_size=H[10])
        elif comp == 1 and tail:
            sizes = struct.unpack_from('<%dH' % (tail//2), b2, len(b2)-tail)
            q = start + c1 + c2; out = bytearray()
            for cs in sizes:
                # large blobs are split into several LZ4 blocks of one stream: the later blocks back-reference
                # the output of the earlier ones, so keep appending into the same output buffer
                lz4_block(d[q:q+cs], out=out); q += cs
            blobdata = bytes(out)
        else:
            blobdata = d[start+c1+c2:start+c1+c2+H[10]]
    blobpos = [0]
    blobs = S(blobsz, 0, nblk)
    main = {'shorts': shorts2, 'bytes': bytes2, 'ints': S(ints2, 0, ni2), 'dbl': dbl2}
    oc = S(objc, 0, nobj)
    def rtype():
        t = types.b[types.i]; types.i += 1
        if t & 0x80: types.i += 1; t &= 0x7f
        return t
    def rb(st): v = st['bytes'].b[st['bytes'].i]; st['bytes'].i += 1; return v
    def ri(st): v = st['ints'].b[st['ints'].i]; st['ints'].i += 1; return v
    def rd(st, fmt='<d'): s = st['dbl']; v = struct.unpack_from(fmt, s.b, s.i)[0]; s.i += 8; return v
    def val(t, st):
        if t == 1: return None
        if t == 2: return bool(rb(st))
        if t == 3: return rd(st, '<q')
        if t == 4: return rd(st, '<Q')
        if t == 5: return rd(st)
        if t == 6:
            k = ri(st); return '' if k == -1 else strings[k]
        if t == 7:
            n = blobs.b[blobs.i]; blobs.i += 1; o = blobpos[0]; blobpos[0] += n; return {'_blob_hex': blobdata[o:o+n].hex()}
        if t == 8: return [val(rtype(), st) for _ in range(ri(st))]
        if t == 9:
            n = oc.b[oc.i]; oc.i += 1; o = {}
            for _ in range(n):
                k = strings[ri(st)]; o[k] = val(rtype(), st)
            return o
        if t == 10:
            n = ri(st); sub = rtype(); return [val(sub, st) for _ in range(n)]
        if t in (11, 12): return ri(st)
        if t == 13: return True
        if t == 14: return False
        if t == 15: return 0
        if t == 16: return 1
        if t == 17: return 0.0
        if t == 18: return 1.0
        if t == 19: return struct.unpack('<f', struct.pack('<i', ri(st)))[0]
        if t in (20, 21):
            sh = st['shorts']; v = struct.unpack_from('<h' if t == 20 else '<H', sh.b, sh.i)[0]; sh.i += 2; return v
        if t == 22:
            v = rb(st); return v - 256 if v > 127 else v
        if t == 23: return rb(st)
        if t == 26: return 0  # UINT32_ZERO
        if t == 27: return 1  # UINT32_ONE
        if t == 24:
            n = rb(st); sub = rtype(); return [val(sub, st) for _ in range(n)]
        if t == 25:
            n = rb(st); sub = rtype(); return [val(sub, aux) for _ in range(n)]
        raise ValueError('type %d at %d' % (t, types.i))
    root = val(rtype(), main)
    print('consumed: types', types.i - p, 'of', len(b2)-4-p, 'ints', main['ints'].i, '/', ni2, 'dbl', (dbl2.i-dbl2.end) , 'objc', oc.i, '/', nobj, file=sys.stderr)
    return root
if __name__ == '__main__':
    r = parse(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
    json.dump(r, open(sys.argv[4], 'w'), indent=1)
