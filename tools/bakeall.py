import json, sys, os, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = [sys.argv[0], 'extract/wskel.json', 'extract/mdat_228832.json'] + sys.argv[1:]
import bake
from nmclip import load, frames
low = bake.low
def foot_speed(F, dur):
    # authored ground speed: horizontal velocity of whichever ankle is lowest (planted), averaged
    n = len(F) - 1; dt = dur / n; vs = []; dirs = [0, 0]
    for i in range(n):
        A = bake.model(F[i]); B = bake.model(F[i+1])
        for bn in ('ankle_l', 'ankle_r'):
            j = low.index(bn); a = A[j][0]; b = B[j][0]
            other = low.index('ankle_r' if bn == 'ankle_l' else 'ankle_l')
            if a[2] <= A[other][0][2] and a[2] < 8:
                vx, vy = (b[0]-a[0])/dt, (b[1]-a[1])/dt
                vs.append(math.hypot(vx, vy)); dirs[0] -= vx; dirs[1] -= vy
    # body moves opposite to the planted foot; Source x fwd, y left -> report as (right, forward)
    return sum(vs)/len(vs), (-dirs[1], dirs[0])
out = {}
ONESHOT = ('jump_',)
for name in ['jump_stand_rifle','jump_n_rifle','jump_s_rifle','jump_e_rifle','jump_w_rifle','inair_stand_rifle','inair_n_rifle','inair_s_rifle','inair_e_rifle','inair_w_rifle','inair_crouch_stand_rifle','inair_crouch_n_rifle','inair_crouch_s_rifle','inair_crouch_e_rifle','inair_crouch_w_rifle','idle_rifle','idle_crouch_rifle','run_n_rifle','run_s_rifle','run_e_rifle','run_w_rifle','walk_n_rifle','walk_s_rifle','walk_e_rifle','walk_w_rifle','crouch_n_rifle','crouch_s_rifle','crouch_e_rifle','crouch_w_rifle']:
    D, blob = load('extract/clips/%s.json' % name)
    F, bad = frames(D, blob); assert bad == 0, (name, bad)
    dur = D['m_flDuration']; key = name.replace('_rifle', '')
    if len(F) <= 2:
        caps = [bake.capsules(F[0])[0]]; spd = 0; d = (0, 0)
    elif name.startswith(('jump_', 'inair_')):
        spd, d = 0, (0, 0)
        loop = F if name.startswith(ONESHOT) else F[:-1]
        caps = [bake.capsules(f)[0] for f in loop]
    else:
        spd, d = foot_speed(F, dur)
        loop = F[:-1]  # last frame repeats the first
        step = max(1, round(len(loop) / 12))
        caps = [bake.capsules(f)[0] for f in loop[::step]]
    ang = math.degrees(math.atan2(d[0], d[1])) if spd else 0
    print(key.ljust(14), 'frames', len(F), 'kept', len(caps), 'dur', round(dur,3), 'speed', round(spd), 'move dir (deg, 0=fwd, 90=right)', round(ang))
    out[key] = {'duration': round(dur, 4), 'speed': round(spd, 1), 'loop': not name.startswith(ONESHOT), 'frames': [[[round(v, 1) for v in c] for c in fr] for fr in caps]}
json.dump(out, open('extract/poses.json', 'w'), separators=(',', ':'))
print(os.path.getsize('extract/poses.json'), 'bytes')
