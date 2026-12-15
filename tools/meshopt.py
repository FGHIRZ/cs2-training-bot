"""Meshopt vertex / index buffer decoders (ports of zeux/meshoptimizer's vertexcodec / indexcodec as used by CS2).

A VPK resource block such as MVTX holds a meshopt-encoded vertex stream: first byte 0xA0 | version, then the
encoded blocks and a tail. MIDX holds an index stream: first byte 0xE0 | version. CS2 occasionally wraps the
stream in zstd first (very small tool buffers); decompress that with zstandard if it is installed.
"""
import struct


def _align_up(x, a):
    return (x + a - 1) & ~(a - 1)


def _decode_bytes_group(data, buf, off, bits):
    """Decode 16 bytes of one channel group into buf[off:off+16]. Returns bytes consumed."""
    if bits == 0:
        buf[off:off + 16] = b'\0' * 16
        return 0
    if bits == 8:
        buf[off:off + 16] = data[:16]
        return 16
    st = [0, 0]  # rolling byte, next extra-byte index

    def nxt():
        enc = st[0] >> (8 - bits)
        st[0] = (st[0] << bits) & 0xFF
        if enc == (1 << bits) - 1:
            st[1] += 1
            return data[st[1] - 1]
        return enc

    def bitrev8(x):
        return (((x * 0x80200802) & 0x0884422110) * 0x0101010101 >> 32) & 0xFF

    if bits == 1:
        st[1] = 2
        for half in range(2):
            st[0] = bitrev8(data[half])
            for i in range(8):
                buf[off + half * 8 + i] = nxt()
    elif bits == 2:
        st[1] = 4
        for g in range(4):
            st[0] = data[g]
            for i in range(4):
                buf[off + g * 4 + i] = nxt()
    elif bits == 4:
        st[1] = 8
        for g in range(8):
            st[0] = data[g]
            for i in range(2):
                buf[off + g * 2 + i] = nxt()
    else:
        raise ValueError('bad group bits %d' % bits)
    return st[1]


def _decode_bytes(data, buf, off, length, table):
    """length is a multiple of 16. table maps the 2-bit per-group header selectors to bit widths."""
    ngroups = length // 16
    header_size = (ngroups + 3) // 4
    header = data[:header_size]
    pos = header_size
    for gi in range(ngroups):
        bits = table[(header[gi // 4] >> ((gi % 4) * 2)) & 3]
        pos += _decode_bytes_group(data[pos:], buf, off + gi * 16, bits)
    return pos


def _decode_deltas(size, buf, transposed, toff, vertex_count, vertex_size, last, lpos, rot):
    for k in range(0, 4, size):
        voff = toff + k
        p = int.from_bytes(last[lpos + k:lpos + k + size], 'little')
        base = k * vertex_count
        for i in range(vertex_count):
            v = 0
            for j in range(size):
                v |= buf[base + i + vertex_count * j] << (8 * j)
            if size == 1:
                v = (((0 - (v & 1)) ^ (v >> 1)) + p) & 0xFF
            elif size == 2:
                v = (((0 - (v & 1)) ^ (v >> 1)) + p) & 0xFFFF
            else:
                r = rot & 31
                if r:
                    v = (((v << r) | (v >> (32 - r))) & 0xFFFFFFFF) ^ p
                else:
                    v = (v ^ p) & 0xFFFFFFFF
            for j in range(size):
                transposed[voff + j] = (v >> (8 * j)) & 0xFF
            p = v
            voff += vertex_size


def _decode_vertex_block(data, out, vertex_count, vertex_size, last, channels, version):
    aligned = _align_up(vertex_count, 16)
    control_size = 0 if version == 0 else vertex_size // 4
    control = data[:control_size]
    pos = control_size
    buffer = bytearray(1024)
    transposed = bytearray(vertex_size * vertex_count)
    for k in range(0, vertex_size, 4):
        ctrl_byte = 0 if version == 0 else control[k // 4]
        for j in range(4):
            ctrl = (ctrl_byte >> (2 * j)) & 3
            off = j * vertex_count
            if ctrl == 3:
                buffer[off:off + vertex_count] = data[pos:pos + vertex_count]
                pos += vertex_count
            elif ctrl == 2:
                buffer[off:off + aligned] = b'\0' * aligned
            elif version == 0:
                pos += _decode_bytes(data[pos:], buffer, off, aligned, [0, 2, 4, 8])
            else:
                table = [0, 1, 2, 4] if ctrl == 0 else [1, 2, 4, 8]
                pos += _decode_bytes(data[pos:], buffer, off, aligned, table)
        channel = 0 if version == 0 else channels[k // 4]
        ch = channel & 3
        if ch == 0:
            _decode_deltas(1, buffer, transposed, k, vertex_count, vertex_size, last, k, 0)
        elif ch == 1:
            _decode_deltas(2, buffer, transposed, k, vertex_count, vertex_size, last, k, 0)
        elif ch == 2:
            _decode_deltas(4, buffer, transposed, k, vertex_count, vertex_size, last, k, (32 - (channel >> 4)) & 31)
        else:
            raise ValueError('invalid channel type %d' % ch)
    out[:vertex_count * vertex_size] = transposed
    last[:vertex_size] = transposed[vertex_size * (vertex_count - 1): vertex_size * vertex_count]
    return pos


def decode_vertex_buffer(vertex_count, vertex_size, data):
    if vertex_size <= 0 or vertex_size > 256 or vertex_size % 4 != 0:
        raise ValueError('bad vertex size %d' % vertex_size)
    if (data[0] & 0xF0) != 0xA0:
        raise ValueError('bad vertex buffer header %02x' % data[0])
    version = data[0] & 0x0F
    if version > 1:
        raise ValueError('bad vertex buffer version %d' % version)
    buf = data[1:]
    tail_size = vertex_size + (0 if version == 0 else vertex_size // 4)
    tail_min = 32 if version == 0 else 24
    tail_pad = max(tail_size, tail_min)
    if len(buf) < tail_pad:
        raise ValueError('vertex buffer tail too small')
    last = bytearray(buf[len(buf) - tail_size: len(buf) - tail_size + vertex_size])
    channels = buf[len(buf) - tail_size + vertex_size: len(buf) - tail_size + vertex_size + vertex_size // 4] if version else None
    block = min(256, (8192 // vertex_size) & ~15)
    out = bytearray(vertex_count * vertex_size)
    pos = 0
    voff = 0
    while voff < vertex_count:
        n = min(block, vertex_count - voff)
        pos += _decode_vertex_block(buf[pos:], memoryview(out)[voff * vertex_size:], n, vertex_size, last, channels, version)
        voff += n
    if len(buf) - pos != tail_pad:
        raise ValueError('vertex buffer tail size mismatch: left %d, expected %d' % (len(buf) - pos, tail_pad))
    return bytes(out)


def _decode_vbyte(data, pos):
    lead = data[pos]; pos += 1
    if lead < 128:
        return lead, pos
    result = lead & 127
    shift = 7
    for _ in range(4):
        g = data[pos]; pos += 1
        result |= (g & 127) << shift
        shift += 7
        if g < 128:
            break
    return result, pos


def _decode_index(data, last, pos):
    v, pos = _decode_vbyte(data, pos)
    d = (v >> 1) ^ (-(v & 1))
    return (last + d) & 0xFFFFFFFF, pos


def decode_index_buffer(index_count, index_size, data):
    if index_count % 3 != 0 or index_size not in (2, 4):
        raise ValueError('bad index count/size')
    if (data[0] & 0xF0) != 0xE0:
        raise ValueError('bad index buffer header %02x' % data[0])
    version = data[0] & 0x0F
    if version > 1:
        raise ValueError('bad index version %d' % version)
    data_offset = 1 + index_count // 3
    if len(data) < data_offset + 16:
        raise ValueError('index buffer too short')
    code = data[1:data_offset]
    body = data[data_offset:]
    data_safe_end = len(body) - 16
    codeaux_table = body[data_safe_end:]
    edge_fifo = [(0, 0)] * 16
    vertex_fifo = [0] * 16
    edge_off = 0
    vert_off = 0
    nxt = 0
    last = 0
    fecmax = 13 if version >= 1 else 15
    pos = 0
    out = bytearray()

    def push_edge(a, b):
        nonlocal edge_off
        edge_fifo[edge_off] = (a, b); edge_off = (edge_off + 1) & 15

    def push_vert(v, cond=True):
        nonlocal vert_off
        vertex_fifo[vert_off] = v
        if cond:
            vert_off = (vert_off + 1) & 15

    fmt = '<3H' if index_size == 2 else '<3I'
    for codetri in code:
        if codetri < 0xF0:
            fe = codetri >> 4
            a, b = edge_fifo[(edge_off - 1 - fe) & 15]
            fec = codetri & 15
            if fec < fecmax:
                cf = vertex_fifo[(vert_off - 1 - fec) & 15]
                if fec == 0:
                    c = nxt; nxt = (nxt + 1) & 0xFFFFFFFF
                    push_vert(c, True)
                else:
                    c = cf
                    push_vert(c, False)
            else:
                if pos > data_safe_end:
                    raise ValueError('index data truncated')
                if fec != 15:
                    last = (last + (fec * 2 - 27)) & 0xFFFFFFFF
                    c = last
                else:
                    c, pos = _decode_index(body, last, pos)
                    last = c
                push_vert(c)
            push_edge(c, b); push_edge(a, c)
            out.extend(struct.pack(fmt, a & 0xFFFF if index_size == 2 else a, b, c))
        elif codetri < 0xFE:
            codeaux = codeaux_table[codetri & 15]
            feb = codeaux >> 4
            fec = codeaux & 15
            a = nxt; nxt = (nxt + 1) & 0xFFFFFFFF
            if feb == 0:
                b = nxt; nxt = (nxt + 1) & 0xFFFFFFFF
            else:
                b = vertex_fifo[(vert_off - feb) & 15]
            if fec == 0:
                c = nxt; nxt = (nxt + 1) & 0xFFFFFFFF
            else:
                c = vertex_fifo[(vert_off - fec) & 15]
            out.extend(struct.pack(fmt, a & 0xFFFF if index_size == 2 else a, b, c))
            push_vert(a)
            push_vert(b, feb == 0)
            push_vert(c, fec == 0)
            push_edge(b, a); push_edge(c, b); push_edge(a, c)
        else:
            if pos > data_safe_end:
                raise ValueError('index data truncated')
            codeaux = body[pos]; pos += 1
            fea = 0 if codetri == 0xFE else 15
            feb = codeaux >> 4
            fec = codeaux & 15
            if codeaux == 0:
                nxt = 0
            if fea == 0:
                a = nxt; nxt = (nxt + 1) & 0xFFFFFFFF
            else:
                a = 0
            if feb == 0:
                b = nxt; nxt = (nxt + 1) & 0xFFFFFFFF
            else:
                b = vertex_fifo[(vert_off - feb) & 15]
            if fec == 0:
                c = nxt; nxt = (nxt + 1) & 0xFFFFFFFF
            else:
                c = vertex_fifo[(vert_off - fec) & 15]
            if fea == 15:
                a, pos = _decode_index(body, last, pos); last = a
            if feb == 15:
                b, pos = _decode_index(body, last, pos); last = b
            if fec == 15:
                c, pos = _decode_index(body, last, pos); last = c
            out.extend(struct.pack(fmt, a & 0xFFFF if index_size == 2 else a, b, c))
            push_vert(a)
            push_vert(b, feb == 0 or feb == 15)
            push_vert(c, fec == 0 or fec == 15)
            push_edge(b, a); push_edge(c, b); push_edge(a, c)
    if pos != data_safe_end:
        raise ValueError('index buffer malformed: read %d of %d' % (pos, data_safe_end))
    return bytes(out)
