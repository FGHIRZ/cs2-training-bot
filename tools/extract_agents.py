"""Extract CS2 agent base skins (models, skeleton, textures) and the world-model rifle animations the duel
simulator uses, straight from your own CS2 install, into src/assets/agents/.

    python tools/extract_agents.py [--cs2 "<CS2>/game/csgo/pak01_dir.vpk"] [--out src/assets/agents] [agent ...]

Default agents: ctm_sas (SAS, blue/CT default) and tm_phoenix (Phoenix, orange/T default).

Needs Pillow (BCn decode / JPEG), numpy, and zstandard only for the few zstd tool buffers (not used by the
third-person meshes). Nothing from the game is bundled with the repo; this script reads your local VPK.
"""
import os, sys, json, struct, argparse, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cs2res, meshopt, vtex
from nmclip import frames as nm_frames
try:
    import numpy as np
    from PIL import Image
except ImportError as e:  # build-time tooling only; the simulator itself needs neither
    sys.exit('tools/extract_agents.py needs Pillow and numpy: pip install pillow numpy (%s)' % e)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLIP_DIR = 'animation/anims/world/rifle/_default_rifle/'
SKELETON = 'animation/skeletons/characters/worldmodel.vnmskel_c'
CLIPS = ['jump_stand_rifle', 'jump_n_rifle', 'jump_s_rifle', 'jump_e_rifle', 'jump_w_rifle',
         'inair_stand_rifle', 'inair_n_rifle', 'inair_s_rifle', 'inair_e_rifle', 'inair_w_rifle',
         'inair_crouch_stand_rifle', 'inair_crouch_n_rifle', 'inair_crouch_s_rifle', 'inair_crouch_e_rifle', 'inair_crouch_w_rifle',
         'idle_rifle', 'idle_crouch_rifle', 'run_n_rifle', 'run_s_rifle', 'run_e_rifle', 'run_w_rifle',
         'walk_n_rifle', 'walk_s_rifle', 'walk_e_rifle', 'walk_w_rifle',
         'crouch_n_rifle', 'crouch_s_rifle', 'crouch_e_rifle', 'crouch_w_rifle']


def load_json_after(path, marker):
    s = open(path, encoding='utf-8').read()
    i = s.index(marker) + len(marker)
    j = s.index(';', i)
    return json.loads(s[i:j])


# ------------------------------------------------------------------------------------------- animations
def extract_anim(V, outdir, agents):
    w = cs2res.resource_kv3(V.get(SKELETON))
    wnames = w['m_boneIDs']
    # dynamics of the capsule rig baked in poses.js give the clip timing/speed and the exact frame counts
    poses = load_json_after(os.path.join(ROOT, 'src', 'poses.js'), 'export const POSES = ')
    # bones animated by the clips that the agent skeletons also have (drops weapon-attach / camera helper bones)
    agent_bones = set()
    for a in agents:
        sk = cs2res.resource_kv3(V.get('agents/models/%s/%s.vmdl_c' % (a, a)))['m_modelSkeleton']
        agent_bones.update(sk['m_boneName'])
    track_idx = [i for i, n in enumerate(wnames) if n in agent_bones]
    track_names = [wnames[i] for i in track_idx]
    clips_meta = {}
    blob = bytearray()
    nframes_total = 0
    for cname in CLIPS:
        key = cname[:-len('_rifle')]
        res = V.get(CLIP_DIR + cname + '.vnmclip_c')
        data = next(d for t, d in cs2res.blocks_of(res) if t == b'DATA')
        D = cs2res.kv3_block(data)
        blobhex = D['m_compressedPoseData'].get('_blob_hex', '')
        F, bad = nm_frames(D, bytes.fromhex(blobhex))
        assert bad == 0, (cname, bad)
        meta = poses[key]
        dur = D['m_flDuration']
        if len(F) <= 2:
            kept = [F[0]]
        elif cname.startswith('jump_'):
            kept = F
        elif cname.startswith('inair_'):
            kept = F[:-1]
        else:
            loop = F[:-1]
            step = max(1, round(len(loop) / 12))
            kept = loop[::step]
        assert len(kept) == len(meta['frames']), (key, len(kept), len(meta['frames']))
        offset = len(blob)
        arr = np.zeros((len(kept), len(track_idx), 7), dtype=np.float32)
        for fi, pose in enumerate(kept):
            for ti, bi in enumerate(track_idx):
                p, q = pose[bi]
                arr[fi, ti, 0:3] = p
                arr[fi, ti, 3:7] = q
        blob += arr.tobytes()
        clips_meta[key] = {'frames': len(kept), 'offset': offset, 'duration': round(dur, 4),
                           'speed': meta['speed'], 'loop': bool(meta['loop'])}
        nframes_total += len(kept)
    os.makedirs(outdir, exist_ok=True)
    json.dump({'tracks': track_names, 'clips': clips_meta}, open(os.path.join(outdir, 'anim.json'), 'w'), separators=(',', ':'))
    open(os.path.join(outdir, 'anim.bin'), 'wb').write(bytes(blob))
    print('anim: %d clips, %d frames, %d tracks, %.1f KB' % (len(clips_meta), nframes_total, len(track_idx), len(blob) / 1024.0))


# ------------------------------------------------------------------------------------------- geometry
def decompress_normals(packed):
    """CS2 packed tangent frame (R32_UINT): returns normals only (VRF DecompressNormalTangents2)."""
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


def decode_stream(vb_def, bl):
    raw = bl[vb_def['m_nBlockIndex']][1]
    count = vb_def['m_nElementCount']; stride = vb_def['m_nElementSizeInBytes']
    if vb_def.get('m_bCompressedZSTD'):
        import zstandard
        raw = zstandard.ZstdDecompressor().decompress(raw, max_output_size=count * stride + 256)
    if vb_def.get('m_bMeshoptCompressed'):
        raw = meshopt.decode_vertex_buffer(count, stride, raw)
    fields = {}
    for f in vb_def['m_inputLayoutFields']:
        name = f['m_pSemanticName'].upper()
        if name == 'BLENDWEIGHT': name = 'BLENDWEIGHT'
        fields.setdefault((name, f['m_nSemanticIndex']), f)
    def get(name, idx=0):
        return fields.get((name, idx))
    pos_f = get('POSITION')
    assert pos_f and pos_f['m_Format'] == 6, pos_f
    pos = np.frombuffer(raw, dtype='<f4', count=count * stride // 4, offset=pos_f['m_nOffset']).reshape(count, stride // 4)[:, :3].copy()
    # uv0
    uv_f = get('TEXCOORD', 0)
    row16 = np.frombuffer(raw, dtype='<i2', count=count * stride // 2).reshape(count, stride // 2)
    row8 = np.frombuffer(raw, dtype=np.uint8, count=count * stride).reshape(count, stride)
    row32 = np.frombuffer(raw, dtype='<u4', count=count * stride // 4).reshape(count, stride // 4)
    if uv_f['m_Format'] == 37:  # R16G16_SNORM
        o = uv_f['m_nOffset'] // 2
        uv = row16[:, o:o + 2].astype(np.float32) / 32767.0
    elif uv_f['m_Format'] == 34:  # R16G16_FLOAT
        o = uv_f['m_nOffset'] // 2
        uv = row16[:, o:o + 2].view('<f2').astype(np.float32) if False else np.frombuffer(raw, dtype='<f2', count=count * stride // 2).reshape(count, stride // 2)[:, o:o + 2].astype(np.float32)
    elif uv_f['m_Format'] == 16:  # R32G32_FLOAT
        o = uv_f['m_nOffset'] // 4
        uv = row32[:, o:o + 2].view('<f4').astype(np.float32)
    else:
        raise ValueError('unsupported TEXCOORD format %s' % uv_f)
    nf = get('NORMAL')
    if nf['m_Format'] == 42:
        o = nf['m_nOffset'] // 4
        normal = decompress_normals(row32[:, o])
    elif nf['m_Format'] == 6:
        o = nf['m_nOffset'] // 4
        col = np.frombuffer(raw, dtype='<f4', count=count * stride // 4).reshape(count, stride // 4)[:, o:o + 3].astype(np.float32)
        normal = col / np.linalg.norm(col, axis=1, keepdims=True)
    else:
        raise ValueError('unsupported NORMAL format %s' % nf)
    bf = None
    for (n, i), f in fields.items():
        if n in ('BLENDINDICES', 'BLENDINDICES0'):
            bf = f
    wf = None
    for (n, i), f in fields.items():
        if n in ('BLENDWEIGHT', 'BLENDWEIGHTS', 'BLENDWEIGHT0'):
            wf = f
    assert bf is not None and wf is not None, list(fields)
    if bf['m_Format'] == 30:  # R8G8B8A8_UINT
        o = bf['m_nOffset']
        joints = row8[:, o:o + 4].astype(np.int32)
    elif bf['m_Format'] == 14:  # R16G16B16A16_SINT (stored as 4 ushorts)
        o = bf['m_nOffset'] // 2
        joints = row16[:, o:o + 4].astype(np.int32) & 0x7FFF
    else:
        raise ValueError('unsupported BLENDINDICES format %s' % bf)
    if wf['m_Format'] == 28:  # R8G8B8A8_UNORM
        o = wf['m_nOffset']
        weights = row8[:, o:o + 4].astype(np.float32) / 255.0
    else:
        raise ValueError('unsupported BLENDWEIGHT format %s' % wf)
    return pos, normal, uv.astype(np.float32), joints, weights


def decode_indices(ib_def, bl):
    raw = bl[ib_def['m_nBlockIndex']][1]
    count = ib_def['m_nElementCount']; size = ib_def['m_nElementSizeInBytes']
    if ib_def.get('m_bCompressedZSTD'):
        import zstandard
        raw = zstandard.ZstdDecompressor().decompress(raw, max_output_size=count * size + 256)
    if ib_def.get('m_bMeshoptCompressed'):
        raw = meshopt.decode_index_buffer(count, size, raw)
    dt = '<u2' if size == 2 else '<u4'
    return np.frombuffer(raw, dtype=dt, count=count).astype(np.uint32)


def extract_agent(V, agent, outdir, tex_cache):
    t0 = time.time()
    res = V.get('agents/models/%s/%s.vmdl_c' % (agent, agent))
    data = cs2res.resource_kv3(res)
    bl = cs2res.blocks_of(res)
    ctrl = cs2res.kv3_block(next(d for t, d in bl if t == b'CTRL'))
    sk = data['m_modelSkeleton']
    bones = {'names': sk['m_boneName'], 'parents': sk['m_nParent'], 'pos': sk['m_bonePosParent'],
             'rot': sk['m_boneRotParent']}
    assert all(abs(s - 1) < 1e-4 for s in sk.get('m_boneScaleParent', [1.0] * len(bones['names'])))
    dflt = data['m_nDefaultMeshGroupMask']
    groups = data['m_refMeshGroupMasks']
    remap_all = data['m_remappingTable']; remap_starts = data['m_remappingTableStarts']
    bone_index = {n: i for i, n in enumerate(bones['names'])}
    out = bytearray()
    streams = []; primitives = []; materials = {}
    agent_dir = os.path.join(outdir, agent)
    os.makedirs(os.path.join(agent_dir, 'textures'), exist_ok=True)
    for em in ctrl['embedded_meshes']:
        mi = em['m_nMeshIndex']
        mask = groups[mi] if mi < len(groups) else 0
        fp = em['m_Name'].startswith('firstperson')  # first-person arms / sleeves for the viewmodel
        if not fp and mi < len(groups) and (mask & dflt) == 0:
            continue
        view = 'first' if fp else 'third'
        if not em['m_vertexBuffers']:
            continue
        assert 'm_vertexBuffers' in em, 'only the MVTX/MIDX block layout is supported'
        mdat = cs2res.kv3_block(bl[em['m_nDataBlock']][1])
        start = remap_starts[mi] if mi < len(remap_starts) else 0
        end = remap_starts[mi + 1] if mi + 1 < len(remap_starts) else len(remap_all)
        remap = remap_all[start:end]
        stream_ids = []
        for vb_def in em['m_vertexBuffers']:
            pos, normal, uv, joints, weights = decode_stream(vb_def, bl)
            si = len(streams)
            n = len(pos)
            # remap mesh-local joints to model skeleton indices
            remapped = np.zeros_like(joints)
            for j in range(len(remap)):
                remapped[joints == j] = remap[j]
            remapped[(joints < 0) | (joints >= len(remap))] = 0
            s = np.maximum(weights.sum(axis=1, keepdims=True), 1e-6)
            weights = weights / s
            def put(arr, dt='<f4'):
                nonlocal out
                while len(out) % 4: out += b'\0'
                off = len(out); b = np.ascontiguousarray(arr).astype(dt).tobytes(); out += b; return off
            desc = {'count': n}
            desc['pos'] = put(pos); desc['normal'] = put(normal); desc['uv'] = put(uv)
            desc['joints'] = put(remapped, '<u2')
            desc['weights'] = put(weights)
            streams.append(desc); stream_ids.append(si)
        ib_defs = em['m_indexBuffers']
        for so in mdat['m_sceneObjects']:
            for dc in so['m_drawCalls']:
                s_idx = dc['m_vertexBuffers'][0]['m_hBuffer']; i_idx = dc['m_indexBuffer']['m_hBuffer']
                sid = stream_ids[s_idx]
                idx = decode_indices(ib_defs[i_idx], bl)
                st = dc['m_nStartIndex']; cnt = dc['m_nIndexCount']; base = dc['m_nBaseVertex']
                part = idx[st:st + cnt].astype(np.int64) + base
                # winding check against the vertex normals once
                p = np.frombuffer(bytes(out[streams[sid]['pos']:streams[sid]['pos'] + streams[sid]['count'] * 12]), dtype='<f4').reshape(-1, 3)
                nn = np.frombuffer(bytes(out[streams[sid]['normal']:streams[sid]['normal'] + streams[sid]['count'] * 12]), dtype='<f4').reshape(-1, 3)
                tri = part.reshape(-1, 3)
                g = np.cross(p[tri[:, 1]] - p[tri[:, 0]], p[tri[:, 2]] - p[tri[:, 0]])
                area = np.linalg.norm(g, axis=1)
                ok = area > 1e-9
                vn = nn[tri[:, 0]] + nn[tri[:, 1]] + nn[tri[:, 2]]
                dots = (g[ok] * vn[ok]).sum(axis=1)
                frac = float((dots > 0).mean()) if len(dots) else 0.5
                mat_name = dc['m_material'].rsplit('/', 1)[-1]
                if mat_name.endswith('.vmat'): mat_name = mat_name[:-5]
                if mat_name not in materials:
                    materials[mat_name] = {'source': dc['m_material']}
                if frac < 0.5:
                    part = tri[:, [0, 2, 1]].reshape(-1)
                while len(out) % 4: out += b'\0'
                ioff = len(out); out += part.astype('<u2').tobytes()
                primitives.append({'mesh': em['m_Name'], 'view': view, 'material': mat_name, 'stream': sid, 'indexOffset': ioff, 'indexCount': len(part), 'indexType': 'u16'})
                print('  %s/%s: %s stream %d verts %d tris %d normals-agree %.2f winding %s' % (agent, em['m_Name'], mat_name, sid, streams[sid]['count'], len(part) // 3, frac, 'normal' if frac >= 0.5 else 'flipped'))
    # materials + textures
    for mname, mdesc in materials.items():
        mp = mdesc.pop('source')
        mdesc.update(build_material(V, mp, os.path.join(agent_dir, 'textures'), mname, tex_cache))
    model = {'id': agent, 'skeleton': bones, 'streams': streams, 'primitives': primitives, 'materials': materials}
    open(os.path.join(agent_dir, 'model.bin'), 'wb').write(bytes(out))
    json.dump(model, open(os.path.join(agent_dir, 'model.json'), 'w'), separators=(',', ':'))
    print('%s: %d streams, %d primitives, %d materials, %.0f KB bin, %.1fs' % (agent, len(streams), len(primitives), len(materials), len(out) / 1024.0, time.time() - t0))


# ------------------------------------------------------------------------------------------- materials
def build_material(V, mat_path, texdir, key, cache):
    mp = mat_path if mat_path.endswith('.vmat') else mat_path + '.vmat'
    mat = cache.get(('mat', mp))
    if mat is None:
        mat = cs2res.resource_kv3(V.get(mp + '_c'))
        cache[('mat', mp)] = mat
    tex = {p['m_name']: p['m_pValue'] for p in mat.get('m_textureParams', [])}
    ints = {p['m_name']: p['m_nValue'] for p in mat.get('m_intParams', [])}
    def grab(name):
        p = tex.get(name)
        if not p:
            return None, None
        res = cache.get(('tex', p))
        if res is None:
            try:
                b = V.get(p + '_c')
                vt = vtex.VTex(b); vt.open(b)
                im = vt.decode()
                res = (vt, im)
            except KeyError:
                res = (None, None)
            cache[('tex', p)] = res
        return res
    def resize(im, maxdim):
        w, h = im.size
        s = min(1.0, maxdim / float(max(w, h)))
        if s < 1.0:
            return im.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS)
        return im
    desc = {'maps': {}}
    # color
    vt, im = grab('g_tColor')
    if im is not None:
        c = resize(im.convert('RGB'), 1024)
        fn = key + '_color.jpg'; c.save(os.path.join(texdir, fn), quality=88, optimize=True)
        desc['maps']['map'] = 'textures/' + fn
    # normal (+ roughness from B for BC7 character normals)
    nvt, nim = grab('g_tNormal')
    rough = None
    if nim is not None:
        # CS2 normal maps are hemi-octahedron encoded in RG (VRF DecodeHemiOctahedronNormal):
        # e = (r + g - 1.003922, r - g), v = normalize(e.x, e.y, 1 - |e.x| - |e.y|), tangent normal = (v.x, -v.y, v.z)
        a = np.asarray(nim.convert('RGB'), dtype=np.float32) / 255.0
        r = a[:, :, 0]; g = a[:, :, 1]
        ex = r + g - 1.003922; ey = r - g
        ez = 1.0 - np.abs(ex) - np.abs(ey)
        il = 1.0 / np.sqrt(ex * ex + ey * ey + ez * ez + 1e-12)
        nx = ex * il; ny = -ey * il; nz = ez * il
        nrgb = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, nz * 0.5 + 0.5], axis=2)
        nimg = resize(Image.fromarray(np.clip(nrgb * 255.0 + 0.5, 0, 255).astype(np.uint8), 'RGB'), 1024)
        fn = key + '_normal.jpg'; nimg.save(os.path.join(texdir, fn), quality=90, optimize=True)
        desc['maps']['normalMap'] = 'textures/' + fn
        if nvt.fmt == 20:  # BC7: B carries roughness
            rough = resize(nim.convert('RGB').getchannel('B'), 512)
    # roughness (anisotropic gloss texture RG, or normal B above, or a constant)
    avt, aim = grab('g_tAnisoGloss')
    if aim is not None:
        a = np.asarray(resize(aim.convert('RGB'), 512), dtype=np.float32) / 255.0
        rough = Image.fromarray(np.clip((a[:, :, 0] + a[:, :, 1]) * 0.5 * 255.0 + 0.5, 0, 255).astype(np.uint8), 'L')
    if rough is None:
        desc['roughnessConstant'] = 0.6 if ints.get('F_ANISOTROPIC_GLOSS') == 1 else 0.72
    # metalness (G) and ao (R) -> ORM (R=AO, G=roughness, B=metalness), 512 max
    mvt, mim = grab('g_tMetalness')
    if mim is not None:
        metal = resize(mim.convert('RGB').getchannel('G'), 512)
    else:
        metal = None
        desc['metalnessConstant'] = 0.0
    ovt, oim = grab('g_tAmbientOcclusion')
    if oim is not None and oim.size[0] > 1:
        ao = resize(oim.convert('RGB').getchannel('R'), 512)
    else:
        ao = None
    if metal is not None or ao is not None or rough is not None:
        # pack at the resolution of the largest channel, capped at 512 (tiny constant helper textures get upscaled)
        base = max([im for im in (ao, rough, metal) if im is not None], key=lambda im: im.size[0] * im.size[1])
        dims = base.size if max(base.size) <= 512 else (512, 512)
        def ch(im, fill):
            if im is None:
                return np.full((dims[1], dims[0]), fill, dtype=np.uint8)
            return np.asarray(im.resize(dims, Image.BILINEAR), dtype=np.uint8)
        if rough is None:
            rough = int(round(desc.get('roughnessConstant', 0.72) * 255))
            orm = np.stack([ch(ao, 255), np.full((dims[1], dims[0]), rough, dtype=np.uint8), ch(metal, 0)], axis=2)
        else:
            orm = np.stack([ch(ao, 255), ch(rough, 0), ch(metal, 0)], axis=2)
        fn = key + '_orm.jpg'; Image.fromarray(orm, 'RGB').save(os.path.join(texdir, fn), quality=90, optimize=True)
        desc['maps']['ormMap'] = 'textures/' + fn
    return desc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cs2', default=cs2res.DEFAULT_CS2)
    ap.add_argument('--out', default=os.path.join(ROOT, 'src', 'assets', 'agents'))
    ap.add_argument('agents', nargs='*', default=['ctm_sas', 'tm_phoenix'])
    a = ap.parse_args()
    V = cs2res.Vpk(a.cs2)
    os.makedirs(a.out, exist_ok=True)
    extract_anim(V, a.out, a.agents)
    cache = {}
    for ag in a.agents:
        extract_agent(V, ag, a.out, cache)
    json.dump({'anim': 'anim.json', 'agents': {ag: ag + '/model.json' for ag in a.agents}}, open(os.path.join(a.out, 'index.json'), 'w'), indent=1)


if __name__ == '__main__':
    main()
