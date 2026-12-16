"""Extract the CS2 sounds the duel simulator uses (weapon shots, hit feedback, concrete footsteps, dry fire)
from your own CS2 install into src/assets/sounds/.

    python tools/extract_sounds.py [--cs2 "<CS2>/game/csgo/pak01_dir.vpk"] [--out src/assets/sounds]

Reads .vsnd_c sound resources (v4 DATA header and v5 CTRL KV3), turns 16/8-bit PCM into trimmed mono 16-bit WAV
(stereo mixed down to mono, trailing silence cut, short fades) and passes MP3 streams through unchanged.
No extra packages needed.
"""
import os, sys, json, struct, argparse, wave, array, math, random, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cs2res

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# manifest group -> [source .vsnd paths in the VPK]
SOUNDS = {
    'shots': {
        'ak47': ['sounds/weapons/ak47/ak47_02', 'sounds/weapons/ak47/ak47_01', 'sounds/weapons/ak47/ak47_04'],
        'm4a4': ['sounds/weapons/m4a1/m4a1_01', 'sounds/weapons/m4a1/m4a1_02', 'sounds/weapons/m4a1/m4a1_03', 'sounds/weapons/m4a1/m4a1_04'],
        'pistol': ['sounds/weapons/deagle/deagle_01', 'sounds/weapons/deagle/deagle_02'],
    },
    'distant': {
        'ak47': ['sounds/weapons/ak47/ak47_distant'],
        'm4a4': ['sounds/weapons/m4a1/m4a1_us_distant'],
        'pistol': ['sounds/weapons/deagle/deagle-1-distant'],
    },
    'hit': {
        'headHelmet': ['sounds/player/headshot_armor_e1'],
        'head': ['sounds/player/headshot_noarmor_01', 'sounds/player/headshot_noarmor_02', 'sounds/player/headshot_noarmor_03'],
        'bodyArmor': ['sounds/player/kevlar_01', 'sounds/player/kevlar_02', 'sounds/player/kevlar_03'],
        'body': ['sounds/physics/surfaces/mud_impact_bullet1', 'sounds/physics/surfaces/mud_impact_bullet2'],
    },
    'step': ['sounds/player/footsteps/concrete_ct_01', 'sounds/player/footsteps/concrete_ct_02', 'sounds/player/footsteps/concrete_ct_03',
             'sounds/player/footsteps/concrete_ct_04', 'sounds/player/footsteps/concrete_ct_05', 'sounds/player/footsteps/concrete_ct_06'],
    'dry': {
        'rifle': ['sounds/weapons/clipempty_rifle'],
        'pistol': ['sounds/weapons/clipempty_pistol'],
    },
    # Weapon_Knife.Slash / .Stab / .Hit / .HitWall / .Deploy from game_sounds_weapons.vsndevts_c
    'knife': {
        'slash': ['sounds/weapons/knife/knife_slash1', 'sounds/weapons/knife/knife_slash2'],
        'stab': ['sounds/weapons/knife/knife_stab'],
        'hit': ['sounds/weapons/knife/knife_hit1', 'sounds/weapons/knife/knife_hit2'],
        'hitWall': ['sounds/weapons/knife/knife_hit_01', 'sounds/weapons/knife/knife_hit_02', 'sounds/weapons/knife/knife_hit_03',
                    'sounds/weapons/knife/knife_hit_04', 'sounds/weapons/knife/knife_hit_05'],
        'deploy': ['sounds/weapons/knife/knife_deploy1'],
    },
    # viewmodel draw / reload SoundEvents (named in the viewmodel clips' events, played at their clip times)
    'weaponEvents': {
        'Weapon_AK47.Clipout': ['sounds/weapons/ak47/ak47_clipout_01'],
        'Weapon_AK47.Clipin': ['sounds/weapons/magazine_slide_01'],
        'Weapon_AK47.AddAmmo': ['sounds/weapons/ak47/ak47_addammo_02'],
        'Weapon_AK47.BoltPull': ['sounds/weapons/ak47/ak47_boltpull_01'],
        'Weapon_AK47.BoltPull_Q': ['sounds/weapons/ak47/ak47_boltpull_01'],
        'Weapon_AK47.WeaponMove1': ['sounds/weapons/movement3'],
        'Weapon_AK47.Draw': ['sounds/weapons/ak47/ak47_draw'],
        'Weapon_M4A1.Clipout': ['sounds/weapons/m4a1/m4a1_clipout'],
        'Weapon_M4A1.Clipin': ['sounds/weapons/m4a1/m4a1_clipin'],
        'Weapon_M4A1.AddAmmo': ['sounds/weapons/m4a1/m4a1_addammo_01'],
        'Weapon_M4A1.ClipHit': ['sounds/weapons/m4a1/m4a1_cliphit'],
        'Weapon_M4A1.Draw': ['sounds/weapons/m4a1/m4a1_draw'],
        'Weapon_M4A1.BoltForward_Q': ['sounds/weapons/m4a1/m4a1_boltforward'],
        'Weapon_M4A1.BoltBack_Q': ['sounds/weapons/m4a1/m4a1_boltback'],
        'Weapon_DEagle.Clipout': ['sounds/weapons/deagle/de_clipout'],
        'Weapon_DEagle.Clipin': ['sounds/weapons/magazine_slide_01'],
        'Weapon_DEagle.AddAmmo': ['sounds/weapons/deagle/deagle_addammo_01'],
        'Weapon_DEagle.Slideback': ['sounds/weapons/deagle/de_slideback'],
        'Weapon_DEagle.Slideforward': ['sounds/weapons/deagle/de_slideforward'],
        'Weapon_DEagle.Draw': ['sounds/weapons/deagle/de_draw'],
    },
}


def read_vsnd(V, name):
    """-> (format string, rate, channels, duration, raw bytes). format: 'PCM16' | 'PCM8' | 'MP3' | ..."""
    b = V.get(name + '.vsnd_c')
    data_start = struct.unpack_from('<I', b, 0)[0]
    blocks = cs2res.blocks_of(b)
    ctrl = next((d for t, d in blocks if t == b'CTRL' and len(d) > 8), None)
    if ctrl is not None:
        snd = cs2res.kv3_block(ctrl).get('m_vSound') or {}
        fmt = snd.get('m_nFormat'); rate = snd.get('m_nRate'); ch = snd.get('m_nChannels')
        dur = snd.get('m_flDuration'); size = snd.get('m_nStreamingSize')
        return fmt, int(rate), int(ch), float(dur), b[data_start:data_start + int(size)]
    data = next(d for t, d in blocks if t == b'DATA')
    # version 4 DATA header: rate u16, format u8, channels u8, loopStart i32, sampleCount u32, duration f32,
    # sentenceOffset u32, headerOffset u32, headerSize i32, streamingDataSize u32, ...
    rate, fmt, ch = struct.unpack_from('<HBB', data, 0)
    dur, = struct.unpack_from('<f', data, 12)
    size, = struct.unpack_from('<I', data, 28)
    fmt = {0: 'PCM16', 1: 'PCM8', 2: 'MP3', 3: 'ADPCM'}.get(fmt, str(fmt))
    return fmt, rate, ch, dur, b[data_start:data_start + size]


def to_mono_pcm16(fmt, raw, ch):
    if fmt == 'PCM16':
        a = array.array('h'); a.frombytes(raw)
        n = len(a) // ch
        if ch == 1: return list(a[:n])
        return [int((sum(a[i * ch + c] for c in range(ch))) / ch) for i in range(n)]
    if fmt == 'PCM8':
        n = len(raw) // ch
        return [int((sum(raw[i * ch + c] for c in range(ch)) / ch - 128) * 256) for i in range(n)]
    raise ValueError('unsupported PCM format ' + fmt)


def trim(samples, rate, thresh=0.003, pad_tail=0.06, pad_head=0.003, fade=0.02):
    peak = max(1, max(abs(v) for v in samples))
    thr = peak * thresh
    a = next((i for i, v in enumerate(samples) if abs(v) > thr), 0)
    b = next((i for i in range(len(samples) - 1, -1, -1) if abs(samples[i]) > thr), len(samples) - 1)
    a = max(0, a - int(rate * pad_head)); b = min(len(samples), b + int(rate * pad_tail))
    out = samples[a:b]
    # short fades to avoid clicks
    fh = min(len(out) // 2, int(rate * pad_head * 3), 128); ft = min(len(out) // 2, int(rate * fade))
    for i in range(fh): out[i] = int(out[i] * i / fh)
    for i in range(ft): out[len(out) - 1 - i] = int(out[len(out) - 1 - i] * i / ft)
    return out


def write_wav(path, samples, rate):
    maxv = max(1, max(abs(v) for v in samples))
    # normalize the peak to about 0.9 full scale so every sound has a predictable level (per-sound gains in audio.js)
    gain = (0.9 * 32767) / maxv if maxv > 0.9 * 32767 else 1.0
    a = array.array('h', (max(-32768, min(32767, int(v * gain))) for v in samples))
    w = wave.open(path, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(a.tobytes()); w.close()
    return len(a) / rate


def extract_one(V, name, outdir, idx):
    fmt, rate, ch, dur, raw = read_vsnd(V, name)
    base = name.rsplit('/', 1)[-1]
    if fmt == 'MP3':
        fn = base + '.mp3'; open(os.path.join(outdir, fn), 'wb').write(raw)
        return fn, fmt, rate, ch, dur, len(raw)
    samples = to_mono_pcm16(fmt, raw, ch)
    samples = trim(samples, rate)
    fn = base + '.wav'
    tdur = write_wav(os.path.join(outdir, fn), samples, rate)
    return fn, fmt, rate, ch, tdur, os.path.getsize(os.path.join(outdir, fn))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cs2', default=cs2res.DEFAULT_CS2)
    ap.add_argument('--out', default=os.path.join(ROOT, 'src', 'assets', 'sounds'))
    a = ap.parse_args()
    V = cs2res.Vpk(a.cs2)
    os.makedirs(a.out, exist_ok=True)
    for f in os.listdir(a.out):
        if f.endswith(('.wav', '.mp3')): os.remove(os.path.join(a.out, f))
    manifest = {}; total = 0
    def do_list(lst):
        nonlocal total
        out = []
        for n in lst:
            try:
                fn, fmt, rate, ch, dur, size = extract_one(V, n, a.out, None)
                out.append(fn); total += size
                print('  %-28s %-6s %d Hz %d ch  %5.2f s  %6.1f KB  -> %s' % (n.rsplit('/', 1)[-1], fmt, rate, ch, dur, size / 1024.0, fn))
            except Exception as e:
                print('  !! failed', n, e)
        return out
    for grp, val in SOUNDS.items():
        manifest[grp] = {k: do_list(v) for k, v in val.items()} if isinstance(val, dict) else do_list(val)
    json.dump(manifest, open(os.path.join(a.out, 'index.json'), 'w'), indent=1)
    print('sounds: %d files, %.0f KB' % (sum(len(v) if isinstance(v, list) else sum(len(x) for x in v.values()) for v in manifest.values()), total / 1024.0))


if __name__ == '__main__':
    main()
