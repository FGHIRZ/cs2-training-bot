import json, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from nmclip import load, frames
S = json.load(open(sys.argv[1])); HB = json.load(open(sys.argv[2]))['m_hitboxsets'][0]['value']['m_HitBoxes']
names = S['m_boneIDs']; par = S['m_parentIndices']; low = [n.lower() for n in names]
def qmul(a,b):
    ax,ay,az,aw=a; bx,by,bz,bw=b
    return [aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx, aw*bz+ax*by-ay*bx+az*bw, aw*bw-ax*bx-ay*by-az*bz]
def qrot(q,v):
    x,y,z,w=q; vx,vy,vz=v
    tx=2*(y*vz-z*vy); ty=2*(z*vx-x*vz); tz=2*(x*vy-y*vx)
    return [vx+w*tx+(y*tz-z*ty), vy+w*ty+(z*tx-x*tz), vz+w*tz+(x*ty-y*tx)]
def model(pose):
    W = []
    for i,(p,q) in enumerate(pose):
        if par[i] < 0: W.append((p,q))
        else:
            pp,pq = W[par[i]]; W.append(([a+b for a,b in zip(pp,qrot(pq,p))], qmul(pq,q)))
    return W
def conv(v): x,y,z=v; return [round(-y,2), round(z,2), round(-x,2)]
def capsules(pose):
    W = model(pose); out = []
    for h in HB:
        p,q = W[low.index(h['m_sBoneName'].lower())]
        a = [x+y for x,y in zip(p, qrot(q, h['m_vMinBounds']))]; b = [x+y for x,y in zip(p, qrot(q, h['m_vMaxBounds']))]
        out.append(conv(a) + conv(b))
    return out, W
def bake(clip_json, nsamples=None):
    D, blob = load(clip_json)
    F, bad = frames(D, blob)
    assert bad == 0, bad
    if nsamples: F = [F[round(i * (len(F)-1) / nsamples)] for i in range(nsamples)]  # drop duplicate last frame of a loop
    return D['m_flDuration'], [capsules(f)[0] for f in F], F
if __name__ == '__main__':
    dur, caps, F = bake(sys.argv[3])
    for i, f in enumerate(F):
        W = model(f); la = W[low.index('ankle_l')][0]; ra = W[low.index('ankle_r')][0]; hd = W[low.index('head_0')][0]
        print(i, 'ankleL', [round(x,1) for x in la], 'ankleR', [round(x,1) for x in ra], 'head z', round(hd[2],1))
