import struct, sys, os, re
def read_dir(path):
    f = open(path,'rb'); data = f.read()
    sig, ver, tree = struct.unpack_from('<III', data, 0)
    assert sig == 0x55aa1234, hex(sig)
    hdr = 28 if ver == 2 else 12
    p = hdr; end = hdr + tree; entries = {}
    def cstr():
        nonlocal p
        e = data.index(b'\0', p); s = data[p:e].decode('utf-8','replace'); p = e+1; return s
    while p < end:
        ext = cstr()
        if not ext: break
        while True:
            d = cstr()
            if not d: break
            while True:
                n = cstr()
                if not n: break
                crc, pre, arc, off, ln, term = struct.unpack_from('<IHHIIH', data, p); p += 18
                preload = data[p:p+pre]; p += pre
                full = (d + '/' if d != ' ' else '') + n + '.' + ext
                entries[full] = (arc, off, ln, preload)
    return entries, data, hdr+tree
def get(dirpath, entries, raw, dataoff, name):
    arc, off, ln, pre = entries[name]
    if arc == 0x7fff:
        body = raw[dataoff+off: dataoff+off+ln]
    else:
        ap = dirpath.replace('_dir.vpk', '_%03d.vpk' % arc)
        with open(ap,'rb') as a: a.seek(off); body = a.read(ln)
    return pre + body
if __name__ == '__main__':
    dirpath, cmd = sys.argv[1], sys.argv[2]
    e, raw, doff = read_dir(dirpath)
    if cmd == 'ls':
        pat = re.compile(sys.argv[3])
        for k,v in e.items():
            if pat.search(k): print(k, v[0], v[2]+len(v[3]))
    elif cmd == 'get':
        out = sys.argv[4]
        b = get(dirpath, e, raw, doff, sys.argv[3]); open(out,'wb').write(b); print(len(b), 'bytes ->', out)
