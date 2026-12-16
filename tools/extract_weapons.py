"""Extract the default AK-47, M4A4 and knife skins (world models, textures) and the knife first-person viewmodel
skeleton + clips (src/assets/weapons/knife/vm.json, vm.bin) from your CS2 install into src/assets/weapons/, for the
first-person viewmodel and the weapons the agents hold.

    python tools/extract_weapons.py [--cs2 "<CS2>/game/csgo/pak01_dir.vpk"] [--out src/assets/weapons]

The extracted meshes are put in the weapon-bone frame of the agents' `wpn` bone (barrel / blade along +X, z up), so
the simulator can hang them straight on that bone. Needs Pillow and numpy (shared with extract_agents.py).
"""
import os, sys, json, argparse, re, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cs2res, meshopt, vtex
from nmclip import frames as nm_frames
try:
    import numpy as np
    from PIL import Image
except ImportError as e:
    sys.exit('tools/extract_weapons.py needs Pillow and numpy: pip install pillow numpy (%s)' % e)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEAPONS = {
    'ak47': ('weapons/models/ak47/weapon_rif_ak47', 'AK-47'),
    'm4a4': ('weapons/models/m4a4/weapon_rif_m4a4', 'M4A4'),
    'deagle': ('weapons/models/deagle/weapon_pist_deagle', 'Desert Eagle'),
    'knife': ('weapons/models/knife/knife_default_ct/weapon_knife_default_ct', 'Knife'),
}


def decompress_normals(packed):
    """CS2 packed tangent frame (R32_UINT) -> normals (VRF DecompressNormalTangents2)."""
    p = packed.astype(np.uint64)
    xb = ((p >> 12) & 0x3FF).astype(np.float32) / 1023.0 * 2.0 - 1.0
    yb = ((p >> 22) & 0x3FF).astype(np.float32) / 1023.0 * 2.0 - 1.0
    z = 1.0 - np.abs(xb) - np.abs(yb)
    neg = np.clip(-z, 0.0, 1.0)
    xp = (xb >= 0).astype(np.float32); yp = (yb >= 0).astype(np.float32)
    x = xb + neg * (1.0 - xp) - neg * xp
    y = yb + neg * (1.0 - yp) - neg * yp
    n = np.stack([x, y, z], axis=1)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    return n.astype(np.float32)


def decode_stream(vb_def, bl, origin):
    raw = bl[vb_def['m_nBlockIndex']][1]
    count = vb_def['m_nElementCount']; stride = vb_def['m_nElementSizeInBytes']
    if vb_def.get('m_bCompressedZSTD'):
        import zstandard
        raw = zstandard.ZstdDecompressor().decompress(raw, max_output_size=count * stride + 256)
    if vb_def.get('m_bMeshoptCompressed'):
        raw = meshopt.decode_vertex_buffer(count, stride, raw)
    fields = {}
    for f in vb_def['m_inputLayoutFields']:
        fields.setdefault((f['m_pSemanticName'].upper(), f['m_nSemanticIndex']), f)
    pos_f = fields[('POSITION', 0)]
    pos = np.frombuffer(raw, dtype='<f4', count=count * stride // 4, offset=pos_f['m_nOffset']).reshape(count, stride // 4)[:, :3].copy().astype(np.float64)
    pos -= np.asarray(origin, dtype=np.float64)
    uv_f = fields[('TEXCOORD', 0)]
    if uv_f['m_Format'] == 37:   # R16G16_SNORM
        o = uv_f['m_nOffset'] // 2
        row16 = np.frombuffer(raw, dtype='<i2', count=count * stride // 2).reshape(count, stride // 2)
        uv = row16[:, o:o + 2].astype(np.float32) / 32767.0
    elif uv_f['m_Format'] == 34:  # R16G16_FLOAT
        o = uv_f['m_nOffset'] // 2
        row16 = np.frombuffer(raw, dtype='<f2', count=count * stride // 2).reshape(count, stride // 2)
        uv = row16[:, o:o + 2].astype(np.float32)
    else:
        raise ValueError('unsupported TEXCOORD format %s' % uv_f)
    nf = fields[('NORMAL', 0)]
    row32 = np.frombuffer(raw, dtype='<u4', count=count * stride // 4).reshape(count, stride // 4)
    if nf['m_Format'] == 42:
        normal = decompress_normals(row32[:, nf['m_nOffset'] // 4])
    elif nf['m_Format'] == 6:
        o = nf['m_nOffset'] // 4
        normal = row32[:, o:o + 3].view('<f4').astype(np.float32)
        normal /= np.linalg.norm(normal, axis=1, keepdims=True)
    else:
        raise ValueError('unsupported NORMAL format %s' % nf)
    # rigid skin joint (BLENDINDICES byte, mesh-local; remapped to model skeleton indices in extract_weapon)
    bf = next((f for (n, i), f in fields.items() if n.startswith('BLENDINDICES')), None)
    if bf is not None and bf['m_Format'] == 30:  # R8G8B8A8_UINT: one bone per vertex (4 equal bytes)
        row8 = np.frombuffer(raw, dtype=np.uint8, count=count * stride).reshape(count, stride)
        joints = row8[:, bf['m_nOffset']].astype(np.int32)
    else:
        joints = np.zeros(count, dtype=np.int32)
    return pos.astype(np.float32), normal, uv.astype(np.float32), joints


def decode_indices(ib_def, bl):
    raw = bl[ib_def['m_nBlockIndex']][1]
    count = ib_def['m_nElementCount']; size = ib_def['m_nElementSizeInBytes']
    if ib_def.get('m_bCompressedZSTD'):
        import zstandard
        raw = zstandard.ZstdDecompressor().decompress(raw, max_output_size=count * size + 256)
    if ib_def.get('m_bMeshoptCompressed'):
        raw = meshopt.decode_index_buffer(count, size, raw)
    return np.frombuffer(raw, dtype='<u2' if size == 2 else '<u4', count=count).astype(np.uint32)


def resize_max(im, maxdim):
    w, h = im.size
    s = min(1.0, maxdim / float(max(w, h)))
    return im.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS) if s < 1.0 else im


def build_weapon_material(V, mat_path, texdir, key, cache):
    mp = mat_path if mat_path.endswith('.vmat') else mat_path + '.vmat'
    vmat_bytes = cache.get(('wmatbytes', mp))
    if vmat_bytes is None:
        vmat_bytes = V.get(mp + '_c')
        cache[('wmatbytes', mp)] = vmat_bytes
    # The M4A4 material is a KV3 v4 block; instead of parsing it, pick its texture paths by role from the strings.
    # Default skins use one color / normal / AO / rough(metal) texture each, all under weapons/models/...
    paths = []
    for m in re.finditer(rb'[A-Za-z0-9_/\-\.]+\.vtex', vmat_bytes):
        p = m.group().decode('ascii')
        if p not in paths:
            paths.append(p)
    roles = {}
    for p in paths:
        low = p.lower()
        if 'sticker' in low or not (low.startswith('weapons/') or low.startswith('materials/models/')):
            continue
        name = low.rsplit('/', 1)[-1]
        if '_color' in name: roles.setdefault('color', p)
        elif '_normal' in name: roles.setdefault('normal', p)
        elif '_ao' in name: roles.setdefault('ao', p)
        elif '_rough' in name or '_metal' in name: roles.setdefault('rough', p)
    def grab(path):
        if not path: return None
        res = cache.get(('wtex', path))
        if res is None:
            b = V.get(path + '_c'); vt = vtex.VTex(b); vt.open(b)
            res = (vt, vt.decode())
            cache[('wtex', path)] = res
            print('    decoded', path.rsplit('/', 1)[-1], vt.fmt_name, '%dx%d' % (vt.width, vt.height))
        return res[1]
    desc = {'maps': {}}
    cim = grab(roles.get('color'))
    if cim is not None:
        img = resize_max(cim.convert('RGB'), 2048)
        fn = key + '_color.jpg'; img.save(os.path.join(texdir, fn), quality=86, optimize=True)
        desc['maps']['map'] = 'textures/' + fn
    nim = grab(roles.get('normal'))
    if nim is not None:
        a = np.asarray(nim.convert('RGB'), dtype=np.float32) / 255.0
        r = a[:, :, 0]; g = a[:, :, 1]
        ex = r + g - 1.003922; ey = r - g
        ez = 1.0 - np.abs(ex) - np.abs(ey)
        il = 1.0 / np.sqrt(ex * ex + ey * ey + ez * ez + 1e-12)
        nx = ex * il; ny = -ey * il; nz = ez * il
        nrgb = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, nz * 0.5 + 0.5], axis=2)
        img = resize_max(Image.fromarray(np.clip(nrgb * 255.0 + 0.5, 0, 255).astype(np.uint8), 'RGB'), 2048)
        fn = key + '_normal.jpg'; img.save(os.path.join(texdir, fn), quality=90, optimize=True)
        desc['maps']['normalMap'] = 'textures/' + fn
    rim = grab(roles.get('rough'))
    aim = grab(roles.get('ao'))
    if rim is not None or aim is not None:
        base = rim if rim is not None else aim
        dims = resize_max(base, 1024).size
        def ch(im, c, fill):
            if im is None: return np.full((dims[1], dims[0]), fill, dtype=np.uint8)
            return np.asarray(resize_max(im, 1024).resize(dims, Image.BILINEAR).getchannel(c), dtype=np.uint8)
        ao = ch(aim, 'R', 255)
        rough = ch(rim, 'R', 150)
        metal = ch(rim, 'G', 0)
        orm = np.stack([ao, rough, metal], axis=2)
        fn = key + '_orm.jpg'; Image.fromarray(orm, 'RGB').save(os.path.join(texdir, fn), quality=90, optimize=True)
        desc['maps']['ormMap'] = 'textures/' + fn
    return desc


def extract_weapon(V, wid, res_path, name, outdir, cache):
    t0 = time.time()
    res = V.get(res_path + '.vmdl_c')
    bl = cs2res.blocks_of(res)
    data = cs2res.resource_kv3(res)
    ctrl = cs2res.kv3_block(next(d for t, d in bl if t == b'CTRL'))
    sk = data['m_modelSkeleton']
    origin = sk['m_bonePosParent'][0]  # the `weapon` bone: model root attached to the agent's wpn bone
    assert sk['m_boneName'][0] == 'weapon'
    assert max(abs(x) for x in sk['m_boneRotParent'][0][:3]) < 1e-4, 'expected identity weapon bone rotation'
    dflt = data['m_nDefaultMeshGroupMask']; groups = data['m_refMeshGroupMasks']
    remap_all = data.get('m_remappingTable', []); remap_starts = data.get('m_remappingTableStarts', [])
    # Knife models are authored with the blade along +Z; turn them +90° about Y so the blade points along +X like
    # the guns' barrels (still the weapon-bone frame: origin at the grip, y left, z up).
    knife_rot = '/knife/' in res_path
    wdir = os.path.join(outdir, wid)
    os.makedirs(os.path.join(wdir, 'textures'), exist_ok=True)
    out = bytearray(); streams = []; prims = []; mats = {}
    for em in ctrl['embedded_meshes']:
        mi = em['m_nMeshIndex']; mask = groups[mi] if mi < len(groups) else 0
        if mi < len(groups) and (mask & dflt) == 0:
            continue
        mdat = cs2res.kv3_block(bl[em['m_nDataBlock']][1])
        stream_ids = []
        rstart = remap_starts[mi] if mi < len(remap_starts) else 0
        rend = remap_starts[mi + 1] if mi + 1 < len(remap_starts) else len(remap_all)
        remap = remap_all[rstart:rend]
        for vb in em['m_vertexBuffers']:
            pos, normal, uv, joints = decode_stream(vb, bl, origin)
            if knife_rot:
                pos = np.stack([pos[:, 2], pos[:, 1], -pos[:, 0]], axis=1)
                normal = np.stack([normal[:, 2], normal[:, 1], -normal[:, 0]], axis=1)
            if remap:  # mesh-local joint index -> model skeleton bone index (weapon bones: weapon, bolt, clip...)
                nj = np.zeros_like(joints)
                for lj in range(len(remap)): nj[joints == lj] = remap[lj]
                nj[(joints < 0) | (joints >= len(remap))] = remap[0]
                joints = nj
            n = len(pos)
            def put(arr, dt='<f4'):
                nonlocal out
                while len(out) % 4: out += b'\0'
                off = len(out); out += np.ascontiguousarray(arr).astype(dt).tobytes(); return off
            desc = {'count': n, 'pos': put(pos), 'normal': put(normal), 'uv': put(uv), 'joint': put(joints, '<u2')}
            streams.append(desc); stream_ids.append(len(streams) - 1)
        ibs = em['m_indexBuffers']
        for so in mdat['m_sceneObjects']:
            for dc in so['m_drawCalls']:
                mat_path = dc['m_material']
                if 'sticker' in mat_path.lower():
                    continue  # sticker-gap helper patches: no stickers on the default skins
                sid = stream_ids[dc['m_vertexBuffers'][0]['m_hBuffer']]
                idx = decode_indices(ibs[dc['m_indexBuffer']['m_hBuffer']], bl).astype(np.int64)
                part = idx[dc['m_nStartIndex']: dc['m_nStartIndex'] + dc['m_nIndexCount']] + dc['m_nBaseVertex']
                st = streams[sid]
                p = np.frombuffer(bytes(out[st['pos']:st['pos'] + st['count'] * 12]), dtype='<f4').reshape(-1, 3)
                nn = np.frombuffer(bytes(out[st['normal']:st['normal'] + st['count'] * 12]), dtype='<f4').reshape(-1, 3)
                tri = part.reshape(-1, 3)
                g = np.cross(p[tri[:, 1]] - p[tri[:, 0]], p[tri[:, 2]] - p[tri[:, 0]])
                ok = np.linalg.norm(g, axis=1) > 1e-9
                dots = (g[ok] * (nn[tri[:, 0]] + nn[tri[:, 1]] + nn[tri[:, 2]])[ok]).sum(axis=1)
                frac = float((dots > 0).mean())
                if frac < 0.5:
                    part = tri[:, [0, 2, 1]].reshape(-1)
                while len(out) % 4: out += b'\0'
                ioff = len(out); out += part.astype('<u2').tobytes()
                key = 'default'
                prims.append({'material': key, 'stream': sid, 'indexOffset': ioff, 'indexCount': len(part), 'indexType': 'u16'})
                mats[key] = {'source': mat_path}
                print('  %s: %s stream %d verts %d tris %d normals-agree %.2f winding %s' % (wid, em['m_Name'], sid, st['count'], len(part) // 3, frac, 'normal' if frac >= 0.5 else 'flipped'))
    # bounds + muzzle tip (center of the vertices at the +X end) in weapon-bone space
    s0 = streams[0]
    p0 = np.frombuffer(bytes(out[s0['pos']:s0['pos'] + s0['count'] * 12]), dtype='<f4').reshape(-1, 3)
    mn = [round(float(x), 2) for x in p0.min(axis=0)]; mx = [round(float(x), 2) for x in p0.max(axis=0)]
    tipsel = p0[:, 0] > mx[0] - 0.6
    muzzle = [round(float(p0[tipsel, 0].max()), 2), round(float(p0[tipsel, 1].mean()), 2), round(float(p0[tipsel, 2].mean()), 2)]
    for k, md in mats.items():
        mp = md.pop('source')
        md.update(build_weapon_material(V, mp, os.path.join(wdir, 'textures'), k, cache))
    model = {'id': wid, 'name': name, 'bounds': [mn, mx], 'muzzle': muzzle, 'boneNames': sk['m_boneName'], 'boneParents': sk['m_nParent'], 'streams': streams, 'primitives': prims, 'materials': mats}
    open(os.path.join(wdir, 'model.bin'), 'wb').write(bytes(out))
    json.dump(model, open(os.path.join(wdir, 'model.json'), 'w'), separators=(',', ':'))
    print('%s: %d streams, %d primitives, bounds %s..%s, muzzle %s, %.0f KB bin, %.1fs' % (wid, len(streams), len(prims), mn, mx, muzzle, len(out) / 1024.0, time.time() - t0))


# CS2 first-person (viewmodel) skeleton + knife viewmodel clips: these are what place the arms and knife in view
# space (camera at the eye, x forward, y left, z up, viewmodel_fov 60) and animate idle / draw / slash / stab.
VM_SKELETON = 'animation/skeletons/characters/viewmodel.vnmskel_c'
VM_CLIP_DIR = 'animation/anims/viewmodel/knife/_default_knife/'
VM_CLIPS = {
    'idle_knife': True,  # loop
    'draw_knife': False,
    'light_miss1_knife': False, 'light_miss2_knife': False,
    'light_hit1_knife': False, 'light_hit2_knife': False,
    'light_backstab_knife': False, 'light_backstab2_knife': False,
    'heavy_miss1_knife': False, 'heavy_hit1_knife': False, 'heavy_backstab_knife': False,
}


def extract_knife_vm(V, outdir):
    sk = cs2res.resource_kv3(V.get(VM_SKELETON))
    names = sk['m_boneIDs']; parents = list(sk['m_parentIndices']); refs = sk['m_parentSpaceReferencePose']
    pos = [list(map(float, r[:3])) for r in refs]       # parent-space reference pose: xyz, pad/scale, quat xyzw
    rot = [list(map(float, r[4:8])) for r in refs]
    blob = bytearray(); clips = {}
    for cname, loop in VM_CLIPS.items():
        D = cs2res.resource_kv3(V.get(VM_CLIP_DIR + cname + '.vnmclip_c'))
        data = D['m_compressedPoseData'].get('_blob_hex', '')
        F, bad = nm_frames(D, bytes.fromhex(data))
        assert bad == 0 and len(F) == D['m_nNumFrames'], (cname, bad, len(F))
        assert len(F[0]) == len(names), (cname, len(F[0]), len(names))
        offset = len(blob)
        arr = np.zeros((len(F), len(names), 7), dtype=np.float32)
        for fi, pose in enumerate(F):
            for bi, (p, q) in enumerate(pose):
                arr[fi, bi, 0:3] = p; arr[fi, bi, 3:7] = q
        blob += arr.tobytes()
        clips[cname] = {'frames': len(F), 'offset': offset, 'duration': round(float(D['m_flDuration']), 4), 'loop': loop}
        print('  vm clip %-22s %2d frames  %.3f s  %d bones' % (cname, len(F), D['m_flDuration'], len(names)))
    meta = {'skeleton': {'names': names, 'parents': parents, 'pos': pos, 'rot': rot}, 'clips': clips}
    os.makedirs(os.path.join(outdir, 'knife'), exist_ok=True)
    json.dump(meta, open(os.path.join(outdir, 'knife', 'vm.json'), 'w'), separators=(',', ':'))
    open(os.path.join(outdir, 'knife', 'vm.bin'), 'wb').write(bytes(blob))
    print('knife viewmodel: %d clips, %d frames, %d bones, %.1f KB' % (len(clips), sum(c['frames'] for c in clips.values()), len(names), len(blob) / 1024.0))


# Gun first-person viewmodel clips (same 56-bone viewmodel skeleton as the knife) and the weapon's own skeleton
# animation (magazine / slide / bolt bones, from each clip's secondary animation) that goes with them.
VM_GUNS = {
    'ak47': {'dir': 'rifle/rifle_ak', 'clips': {'idle': ('idle_ak', True), 'draw': ('draw_ak', False), 'reload': ('reload_ak', False)}},
    'm4a4': {'dir': 'rifle/rifle_m4a4', 'clips': {'idle': ('idle_m4a4', True), 'draw': ('draw_m4a4', False), 'reload': ('reload_m4a4', False)}},
    'deagle': {'dir': 'pistol/pistol_deagle', 'clips': {'idle': ('idle_deagle', True), 'draw': ('draw_deagle', False),
                                                         'reload': ('reload_deagle', False), 'reload_empty': ('reload_empty_deagle', False)}},
}
VM_EVENTS = {
    'Weapon_AK47.Clipout', 'Weapon_AK47.Clipin', 'Weapon_AK47.AddAmmo', 'Weapon_AK47.BoltPull', 'Weapon_AK47.BoltPull_Q',
    'Weapon_AK47.WeaponMove1', 'Weapon_AK47.Draw',
    'Weapon_M4A1.Clipout', 'Weapon_M4A1.Clipin', 'Weapon_M4A1.AddAmmo', 'Weapon_M4A1.ClipHit', 'Weapon_M4A1.Draw',
    'Weapon_M4A1.BoltForward_Q', 'Weapon_M4A1.BoltBack_Q',
    'Weapon_DEagle.Clipout', 'Weapon_DEagle.Clipin', 'Weapon_DEagle.AddAmmo', 'Weapon_DEagle.Slideback',
    'Weapon_DEagle.Slideforward', 'Weapon_DEagle.Draw',
}


def _vm_skeleton(V, skel_path):
    sk = cs2res.resource_kv3(V.get(skel_path if skel_path.endswith('_c') else skel_path + '_c'))
    refs = sk['m_parentSpaceReferencePose']
    return {'names': sk['m_boneIDs'], 'parents': list(sk['m_parentIndices']),
            'pos': [list(map(float, r[:3])) for r in refs], 'rot': [list(map(float, r[4:8])) for r in refs]}


def _frames7(D, blob, nbones):
    F, bad = nm_frames(D, bytes.fromhex(blob))
    assert bad == 0, bad
    assert len(F[0]) == nbones, (len(F[0]), nbones)
    arr = np.zeros((len(F), nbones, 7), dtype=np.float32)
    for fi, pose in enumerate(F):
        for bi, (p, q) in enumerate(pose):
            arr[fi, bi, 0:3] = p; arr[fi, bi, 3:7] = q
    return arr


def extract_gun_vm(V, wid, outdir):
    g = VM_GUNS[wid]
    skel = _vm_skeleton(V, VM_SKELETON)
    blob = bytearray(); clips = {}; wclips = {}; wskel = None
    for key, (cname, loop) in g['clips'].items():
        D = cs2res.resource_kv3(V.get('animation/anims/viewmodel/%s/%s.vnmclip_c' % (g['dir'], cname)))
        arr = _frames7(D, D['m_compressedPoseData'].get('_blob_hex', ''), len(skel['names']))
        off = len(blob); blob += arr.tobytes()
        sounds = []
        for ev in D.get('m_events', []):
            if ev.get('_class') == 'CNmSoundEvent' and ev.get('m_name') in VM_EVENTS:
                st = ev.get('m_flStartTime'); st = st.get('m_flValue') if isinstance(st, dict) else st
                sounds.append([round(float(st or 0.0), 3), ev['m_name']])
        clips[key] = {'frames': len(arr), 'offset': off, 'duration': round(float(D['m_flDuration']), 4), 'loop': loop, 'sounds': sounds}
        sec = (D.get('m_secondaryAnimations') or [None])[0]
        if sec:
            if wskel is None:
                wskel = _vm_skeleton(V, sec['m_skeleton'])
            warr = _frames7(sec, sec['m_compressedPoseData'].get('_blob_hex', ''), len(wskel['names']))
            woff = len(blob); blob += warr.tobytes()
            wclips[key] = {'frames': len(warr), 'offset': woff}
        print('  vm %-6s %-13s %2d frames %.3f s  sounds %s' % (wid, key, len(arr), D['m_flDuration'], [s[1].rsplit('.', 1)[-1] for s in sounds]))
    meta = {'skeleton': skel, 'clips': clips, 'weaponSkeleton': wskel, 'weaponClips': wclips}
    wdir = os.path.join(outdir, wid); os.makedirs(wdir, exist_ok=True)
    json.dump(meta, open(os.path.join(wdir, 'vm.json'), 'w'), separators=(',', ':'))
    open(os.path.join(wdir, 'vm.bin'), 'wb').write(bytes(blob))
    print('%s viewmodel: %d clips, %d bones + weapon %d bones, %.1f KB' % (wid, len(clips), len(skel['names']), len(wskel['names']) if wskel else 0, len(blob) / 1024.0))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cs2', default=cs2res.DEFAULT_CS2)
    ap.add_argument('--out', default=os.path.join(ROOT, 'src', 'assets', 'weapons'))
    ap.add_argument('weapons', nargs='*', default=list(WEAPONS.keys()))
    a = ap.parse_args()
    V = cs2res.Vpk(a.cs2)
    os.makedirs(a.out, exist_ok=True)
    cache = {}
    for wid in a.weapons:
        res_path, name = WEAPONS[wid]
        extract_weapon(V, wid, res_path, name, a.out, cache)
    if 'knife' in a.weapons or os.path.exists(os.path.join(a.out, 'knife')):
        extract_knife_vm(V, a.out)
    for wid in VM_GUNS:
        if wid in a.weapons or os.path.exists(os.path.join(a.out, wid)):
            extract_gun_vm(V, wid, a.out)
    json.dump({'weapons': {wid: wid + '/model.json' for wid in WEAPONS if os.path.exists(os.path.join(a.out, wid, 'model.json'))}}, open(os.path.join(a.out, 'index.json'), 'w'), indent=1)


if __name__ == '__main__':
    main()
