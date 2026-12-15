def lz4_block(src, out_size=None, out=None, start=0):
    out = bytearray() if out is None else out
    i = start; n = len(src)
    while i < n:
        tok = src[i]; i += 1
        lit = tok >> 4
        if lit == 15:
            while True:
                b = src[i]; i += 1; lit += b
                if b != 255: break
        out += src[i:i+lit]; i += lit
        if i >= n: break
        off = src[i] | (src[i+1] << 8); i += 2
        ml = tok & 15
        if ml == 15:
            while True:
                b = src[i]; i += 1; ml += b
                if b != 255: break
        ml += 4
        p = len(out) - off
        for k in range(ml): out.append(out[p+k])
        if out_size and len(out) >= out_size: break
    return out, i
