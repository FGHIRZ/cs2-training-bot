import json, struct, math
R = 0.70710678118654752440084436210485
def dq(d0, d1, d2, variant):
    if variant == 'C':   # 15/15/15 bits, largest-component index = (d0.bit15 << 1) | d1.bit15
        idx = (((d0 >> 15) & 1) << 1) | ((d1 >> 15) & 1)
        a = (d0 & 0x7FFF) / 32767 * 2*R - R; b = (d1 & 0x7FFF) / 32767 * 2*R - R; c = (d2 & 0x7FFF) / 32767 * 2*R - R
    elif variant == 'A':   # 15/15/16 bits, index in top bits of d0,d1
        idx = ((d0 >> 15) & 1) | (((d1 >> 15) & 1) << 1)
        a = (d0 & 0x7FFF) / 32767 * 2*R - R; b = (d1 & 0x7FFF) / 32767 * 2*R - R; c = d2 / 65535 * 2*R - R
    else:                # B: index in top 2 bits of d2? 16/16/14
        idx = d2 >> 14
        a = d0 / 65535 * 2*R - R; b = d1 / 65535 * 2*R - R; c = (d2 & 0x3FFF) / 16383 * 2*R - R
    s = 1 - a*a - b*b - c*c
    w = math.sqrt(max(s, 0))
    comps = [a, b, c]; comps.insert(idx, w)
    return comps, s
def load(path):
    D = json.load(open(path))
    blob = bytes.fromhex(D['m_compressedPoseData']['_blob_hex']) if '_blob_hex' in D['m_compressedPoseData'] else b''
    return D, blob
def frames(D, blob, order='RT', variant='C'):
    T = D['m_trackCompressionSettings']; offs = D['m_compressedPoseOffsets']; out = []; bad = 0
    for f in range(D['m_nNumFrames']):
        base = offs[f] if offs else 0
        pose = []
        for t in T:
            p = base + t['m_nTrackReadOffset']
            def u(k): return struct.unpack_from('<H', blob, (p + k) * 2)[0]
            k = 0; rot = t['m_constantRotation']
            tr = [t['m_translationRange' + a]['m_flRangeStart'] for a in 'XYZ']
            def readrot():
                nonlocal k, rot, bad
                rot, s = dq(u(k), u(k+1), u(k+2), variant); k += 3
                if s < -1e-3: bad += 1
            def readtr():
                nonlocal k, tr
                tr = [t['m_translationRange' + a]['m_flRangeStart'] + u(k+i) / 65535 * t['m_translationRange' + a]['m_flRangeLength'] for i, a in enumerate('XYZ')]; k += 3
            steps = [('R', not t['m_bIsRotationStatic'], readrot), ('T', not t['m_bIsTranslationStatic'], readtr)]
            if order == 'TR': steps.reverse()
            for _, anim, fn in steps:
                if anim: fn()
            if not t['m_bIsScaleStatic']: k += 1
            pose.append((tr, rot))
        out.append(pose)
    return out, bad
