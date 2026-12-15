import sys, os, struct, subprocess
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vpk, kv3
V, name, outjson = sys.argv[1], sys.argv[2], sys.argv[3]
e, raw, doff = vpk.read_dir(V)
b = vpk.get(V, e, raw, doff, 'animation/anims/world/rifle/_default_rifle/%s.vnmclip_c' % name)
tmp = outjson + '.bin'; open(tmp, 'wb').write(b)
size, hv, ver, boff, bcnt = struct.unpack_from('<IHHII', b, 0); p = 8 + boff
for i in range(bcnt):
    t = b[p:p+4]; off, ln = struct.unpack_from('<II', b, p+4)
    if t == b'DATA': data = (p+4+off, ln)
    p += 12
import json
json.dump(kv3.parse(tmp, *data), open(outjson, 'w'))
