"""Build the greybox Mirage map (src/mirage_data.js) from the real de_mirage map data in your CS2 install.

    python tools/extract_mirage.py [--cs2 "<CS2>/game/csgo/pak01_dir.vpk"] [--out src/mirage_data.js]

Reads maps/de_mirage.vpk from the same game folder:
  - maps/de_mirage/world_physics.vmdl_c: the map's collision mesh (Default collision group) and convex hulls;
  - maps/de_mirage.nav: CS2's navmesh for the map (walkable areas, with heights and places).
Only original greybox boxes are written (no Valve map assets). The walkable floors, their heights (smoothed into
16-unit steps so the 32-unit nav grid can path over stairs/ramps), walls/buildings and low cover props all come from
those files; the callouts/areas/spawns/sites/duel setups live in src/mirage.js.

Coordinates: Source (x, y, z) -> game (X = x, Y = z + 110, Z = -y), so the map has the same orientation as Mirage's
radar (T Spawn right, CT Spawn bottom-left, A site bottom-centre, B site top-left) and its floors sit near 0.

Needs numpy and zstandard (for the compressed KV3 physics block).
"""
import os, sys, struct, argparse, time
from collections import defaultdict, deque

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vpk, cs2res, kv3
try:
    import numpy as np
except ImportError as e:
    sys.exit('tools/extract_mirage.py needs numpy: pip install numpy (%s)' % e)

DEFAULT_CS2 = cs2res.DEFAULT_CS2
S = 64          # horizontal greybox cell (2 nav-grid cells)
OFFY = 110      # vertical shift: game Y = source Z + OFFY (keeps every walkable floor below 140 for groundHeight)
WALL_TOP = 320
WALL_BOT = -360

# ---------------------------------------------------------------------------- de_mirage.nav
def parse_nav_areas(d):
    """Return the navmesh areas (corners, connections) from a Source 2 .nav file (version 36)."""
    p = 0
    def u8():
        nonlocal p; x = d[p]; p += 1; return x
    def u16():
        nonlocal p; x = struct.unpack_from('<H', d, p)[0]; p += 2; return x
    def u32():
        nonlocal p; x = struct.unpack_from('<I', d, p)[0]; p += 4; return x
    def f32():
        nonlocal p; x = struct.unpack_from('<f', d, p)[0]; p += 4; return x
    def skip_kv3():
        # NAV's KV3 docs are tiny and uncompressed: magic+GUID (20) + 25 uint32 header (100) + two buffers
        nonlocal p
        p = (p + 7) & ~7
        H = struct.unpack_from('<25I', d, p + 20)
        if H[0] != 0:
            raise SystemExit('unsupported compressed KV3 in nav file (compression %d)' % H[0])
        p += 120 + H[13] + H[15]
    magic, ver, sub = u32(), u32(), u32(); analyzed = u8()
    if magic != 0xFEEDFACE or ver != 36:
        raise SystemExit('expected CS2 nav version 36 (got magic %x version %d)' % (magic, ver))
    places = []
    for _ in range(u16()):
        ln = u16(); places.append(d[p:p + ln].rstrip(b'\0').decode('utf-8', 'replace')); p += ln
    u8()  # has unnamed areas
    skip_kv3()  # movable mesh settings
    corner_count = u32()
    corners = np.frombuffer(d, dtype='<f4', count=corner_count * 3, offset=p).reshape(corner_count, 3).copy(); p += corner_count * 12
    poly_count = u32(); polys = []
    for _ in range(poly_count):
        n = u8()
        idx = np.frombuffer(d, dtype='<u4', count=n, offset=p).copy(); p += n * 4 + 4  # + movable mesh id
        polys.append(corners[idx])
    flags = u32()
    if flags & 1:
        gc = u32(); p += gc * 12  # corner gravity vectors
    movable = u32()
    for _ in range(movable):
        p = d.index(b'\0', p) + 1 + 48  # name + 3x4 matrix
    skip_kv3()  # game data
    area_count = u32(); areas = []
    for _ in range(area_count):
        aid = u32(); attr = struct.unpack_from('<q', d, p)[0]; p += 8
        hull = u8(); pidx = u32(); p += 4
        P = polys[pidx]
        for _ in range(len(P)):
            cc = u32(); p += cc * 8  # connections
        hs = u8(); p += hs * 17  # hiding spots
        if u32() != 0:
            raise SystemExit('unsupported nav area encounter paths')
        la = u32(); p += la * 4
        lb = u32(); p += lb * 4
        areas.append(P)
    return areas


# ---------------------------------------------------------------------------- world_physics.vmdl_c
def parse_physics(data):
    """Return (collision triangles, hull bounds) from world_physics.vmdl_c's PHYS block."""
    blocks = cs2res.blocks_of(data)
    phys = cs2res.kv3_block(next(b for t, b in blocks if t == b'PHYS'))
    parts = phys['m_parts']
    cas = phys['m_collisionAttributes']
    default_attrs = {i for i, a in enumerate(cas) if a.get('m_CollisionGroupString', '').lower() == 'default'}
    shape = parts[0]['m_rnShape']
    tris = []
    for m in shape['m_meshes']:
        if m.get('m_nCollisionAttributeIndex') not in default_attrs:
            continue
        mm = m['m_Mesh']
        V = np.frombuffer(bytes.fromhex(mm['m_Vertices']['_blob_hex']), dtype='<f4').reshape(-1, 3)
        T = np.frombuffer(bytes.fromhex(mm['m_Triangles']['_blob_hex']), dtype='<i4').reshape(-1, 3)
        tris.append(V[T])
    tri = np.concatenate(tris)
    hulls = []
    for h in shape['m_hulls']:
        if h.get('m_nCollisionAttributeIndex') not in default_attrs:
            continue
        b = h['m_Hull']['m_Bounds']
        mn = np.array(b['m_vMinBounds'], dtype=float); mx = np.array(b['m_vMaxBounds'], dtype=float)
        if mx[0] - mn[0] <= 600 and mx[1] - mn[1] <= 600:
            hulls.append((mn, mx))
    return tri, hulls


def inside_poly(P, X, Y):
    """Even-odd point-in-polygon test, vectorised over X/Y arrays (P: (n,2) or (n,3))."""
    px, py = P[:, 0], P[:, 1]
    j = len(P) - 1; odd = np.zeros(X.shape, dtype=bool)
    for i in range(len(P)):
        xi, yi = px[i], py[i]; xj, yj = px[j], py[j]
        cond = ((yi > Y) != (yj > Y))
        with np.errstate(divide='ignore', invalid='ignore'):
            xint = (xj - xi) * (Y - yi) / (yj - yi + 1e-30) + xi
        odd ^= cond & (X < xint)
        j = i
    return odd


def greedy_merge(cells):
    used = set(); rects = []
    for (ix, iy) in sorted(cells, key=lambda c: (c[1], c[0])):
        if (ix, iy) in used:
            continue
        w = 1
        while (ix + w, iy) in cells and (ix + w, iy) not in used:
            w += 1
        d = 1
        while all((ix + i, iy + d) in cells and (ix + i, iy + d) not in used for i in range(w)):
            d += 1
        for j in range(d):
            for i in range(w):
                used.add((ix + i, iy + j))
        rects.append((ix, iy, ix + w, iy + d))
    return rects


def bigrect(cells):
    """Cover a cell set with relatively few axis-aligned rectangles (largest-rectangle greedy)."""
    cells = set(cells)
    if not cells:
        return []
    minx = min(x for x, y in cells); maxx = max(x for x, y in cells)
    miny = min(y for x, y in cells); maxy = max(y for x, y in cells)
    W = maxx - minx + 1; H = maxy - miny + 1
    grid = np.zeros((H, W), dtype=bool)
    for x, y in cells:
        grid[y - miny, x - minx] = True
    out = []
    while grid.any():
        heights = np.zeros(W, dtype=np.int32); best = (0, None)
        for y in range(H):
            heights = np.where(grid[y], heights + 1, 0)
            stack = []
            for x in range(W + 1):
                h = heights[x] if x < W else 0
                start = x
                while stack and stack[-1][1] > h:
                    sx, sh = stack.pop(); area = sh * (x - sx)
                    if area > best[0]:
                        best = (area, (sx, y - sh + 1, x - sx, sh))
                    start = sx
                if h > 0 and (not stack or stack[-1][1] < h):
                    stack.append((start, h))
        area, (rx, ry, rw, rh) = best
        if area == 0:
            break
        grid[ry:ry + rh, rx:rx + rw] = False
        out.append((minx + rx, miny + ry, minx + rx + rw, miny + ry + rh))
    return out


def build_boxes(areas, tri, hulls):
    t0 = time.time()
    # nav mesh planes for each area
    planes = []
    for P in areas:
        M = np.c_[P[:, 0], P[:, 1], np.ones(len(P))]
        coef, *_ = np.linalg.lstsq(M, P[:, 2], rcond=None)
        planes.append(coef)
    pts = np.concatenate(areas)
    x0 = int(np.floor(pts[:, 0].min() / S) * S) - 2 * S; x1 = int(np.ceil(pts[:, 0].max() / S) * S) + 2 * S
    y0 = int(np.floor(pts[:, 1].min() / S) * S) - 2 * S; y1 = int(np.ceil(pts[:, 1].max() / S) * S) + 2 * S
    NX = (x1 - x0) // S; NY = (y1 - y0) // S
    offs = (np.arange(4) + 0.5) / 4 * S

    # ---- rasterise the navmesh: 4x4 samples per 64u cell, grouped into height layers
    cell_area = defaultdict(dict)
    for ai, P in enumerate(areas):
        bx0 = max(0, int(np.floor((P[:, 0].min() - x0) / S))); bx1 = min(NX - 1, int(np.floor((P[:, 0].max() - x0) / S)))
        by0 = max(0, int(np.floor((P[:, 1].min() - y0) / S))); by1 = min(NY - 1, int(np.floor((P[:, 1].max() - y0) / S)))
        if bx1 < bx0 or by1 < by0:
            continue
        co = planes[ai]
        for iy in range(by0, by1 + 1):
            for ix in range(bx0, bx1 + 1):
                XX, YY = np.meshgrid(x0 + ix * S + offs, y0 + iy * S + offs)
                m = inside_poly(P, XX, YY)
                c = int(m.sum())
                if c:
                    zz = co[0] * XX + co[1] * YY + co[2]
                    cell_area[(ix, iy)][ai] = (c, float(zz[m].sum()))
    layers = defaultdict(list)
    for cell, d in cell_area.items():
        if sum(c for c, _ in d.values()) < 4:
            continue
        items = sorted(((zsum / c, c) for c, zsum in d.values()), key=lambda t: t[0])
        groups = []
        for z, c in items:
            if groups and abs(z - groups[-1][0] / groups[-1][1]) <= 80:
                groups[-1][0] += z * c; groups[-1][1] += c
            else:
                groups.append([z * c, c])
        layers[cell] = [z / c for z, c in groups]
    walk = set(layers)

    # ---- smooth heights along neighbouring walkable layers so steps stay <= 16, then snap to a 16u lattice
    node_id = {}; nodes = []
    for cell, zs in layers.items():
        for k, z in enumerate(zs):
            node_id[(cell, k)] = len(nodes); nodes.append(z)
    edges = set()
    for cell, zs in layers.items():
        ix, iy = cell
        for dx, dy in ((1, 0), (0, 1), (1, 1), (1, -1)):
            zs2 = layers.get((ix + dx, iy + dy))
            if not zs2:
                continue
            for k, z in enumerate(zs):
                dz, k2 = min((abs(z2 - z), k2) for k2, z2 in enumerate(zs2))
                if dz < 120:
                    a = node_id[(cell, k)]; b = node_id[((ix + dx, iy + dy), k2)]
                    edges.add((min(a, b), max(a, b)))
    za = np.array(nodes, dtype=np.float64)
    TARGET = 15.0
    for _ in range(3000):
        any_v = False
        for a, b in edges:
            d = za[b] - za[a]
            if abs(d) > TARGET + 0.05:
                ex = (d - np.sign(d) * TARGET) * 0.35
                za[a] += ex; za[b] -= ex; any_v = True
        if not any_v:
            break
    qz = np.round(za / 16.0) * 16.0
    if any(abs(qz[b] - qz[a]) > 16.01 for a, b in edges):
        raise SystemExit('height smoothing failed to keep 16u steps')
    cell_layers = defaultdict(list)
    for (cell, k), ni in node_id.items():
        cell_layers[cell].append((k, float(qz[ni])))

    boxes = []
    # ---- floors (64u cells merged by (layer, height))
    groups = defaultdict(set)
    for cell, ls in cell_layers.items():
        for k, z in ls:
            groups[(k, z)].add(cell)
    for (k, z), cs in groups.items():
        for (rx, ry, rx2, ry2) in greedy_merge(cs):
            X0 = x0 + rx * S; X1 = x0 + rx2 * S; Y0 = y0 + ry * S; Y1 = y0 + ry2 * S
            top = z + OFFY
            boxes.append([X0, top - 20, -Y1, X1, top, -Y0, 'plat' if k > 0 else 'floor'])

    # ---- collision tops per cell (for low props detected as cover boxes)
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    nn = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    tri_up = tri[nn[:, 2] > 0.35]
    offs2 = (np.arange(2) + 0.5) / 2 * S
    cellup = defaultdict(list)
    for t in tri_up:
        bx0 = max(0, int(np.floor((t[:, 0].min() - x0) / S))); bx1 = min(NX - 1, int(np.floor((t[:, 0].max() - x0) / S)))
        by0 = max(0, int(np.floor((t[:, 1].min() - y0) / S))); by1 = min(NY - 1, int(np.floor((t[:, 1].max() - y0) / S)))
        if bx1 < bx0 or by1 < by0:
            continue
        nrm = np.cross(t[1] - t[0], t[2] - t[0])
        if abs(nrm[2]) < 1e-6:
            continue
        for iy in range(by0, by1 + 1):
            for ix in range(bx0, bx1 + 1):
                XX, YY = np.meshgrid(x0 + ix * S + offs2, y0 + iy * S + offs2)
                m = inside_poly(t[:, :2], XX, YY)
                if m.any():
                    zz = t[0, 2] - (nrm[0] * (XX - t[0, 0]) + nrm[1] * (YY - t[0, 1])) / nrm[2]
                    cellup[(ix, iy)].append(float(zz[m].mean()))
    cellhull = defaultdict(list)
    for mn, mx in hulls:
        bx0 = max(0, int(np.floor((mn[0] - x0) / S))); bx1 = min(NX - 1, int(np.floor((mx[0] - x0) / S)))
        by0 = max(0, int(np.floor((mn[1] - y0) / S))); by1 = min(NY - 1, int(np.floor((mx[1] - y0) / S)))
        for iy in range(by0, by1 + 1):
            for ix in range(bx0, bx1 + 1):
                X = x0 + (ix + 0.5) * S; Y = y0 + (iy + 0.5) * S
                if mn[0] <= X <= mx[0] and mn[1] <= Y <= mx[1]:
                    cellhull[(ix, iy)].append((mn[2], mx[2]))

    # ---- solid cells: enclosed interior + one-cell rim around the walkable area
    ext = set(); q = deque()
    for ix in range(NX):
        for iy in (0, NY - 1):
            if (ix, iy) not in walk and (ix, iy) not in ext:
                ext.add((ix, iy)); q.append((ix, iy))
    for iy in range(NY):
        for ix in (0, NX - 1):
            if (ix, iy) not in walk and (ix, iy) not in ext:
                ext.add((ix, iy)); q.append((ix, iy))
    while q:
        ix, iy = q.popleft()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            c = (ix + dx, iy + dy)
            if 0 <= c[0] < NX and 0 <= c[1] < NY and c not in walk and c not in ext:
                ext.add(c); q.append(c)
    interior = set((ix, iy) for iy in range(NY) for ix in range(NX) if (ix, iy) not in walk and (ix, iy) not in ext)
    rim = set()
    for (ix, iy) in walk:
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                c = (ix + dx, iy + dy)
                if c not in walk and c not in interior:
                    rim.add(c)
    icomp = {}; comps = []
    for c in interior:
        if c in icomp:
            continue
        ci = len(comps); comp = []; qq = deque([c]); icomp[c] = ci
        while qq:
            u = qq.popleft(); comp.append(u)
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                v = (u[0] + dx, u[1] + dy)
                if v in interior and v not in icomp:
                    icomp[v] = ci; qq.append(v)
        comps.append(comp)
    ref = {}
    for c in interior:
        vals = []
        for r in range(1, 5):
            for dx in range(-r, r + 1):
                for dy in range(-r, r + 1):
                    if max(abs(dx), abs(dy)) != r:
                        continue
                    w = (c[0] + dx, c[1] + dy)
                    if w in cell_layers:
                        vals.extend(z for _, z in cell_layers[w])
            if vals:
                break
        ref[c] = float(np.median(vals)) if vals else -160.0
    cover_groups = defaultdict(set); wall_cells = set(rim)
    for comp in comps:
        small = len(comp) <= 14
        for c in comp:
            best = None
            if c in cellup:
                best = max(cellup[c])
            if c in cellhull:
                hz = max(mx for _, mx in cellhull[c])
                if best is None or hz > best:
                    best = hz
            rf = ref[c]
            if small and best is not None and 12 <= best - rf <= 175:
                topq = round((best - rf) / 16) * 16 + rf
                cover_groups[round(topq / 16) * 16].add(c)
            else:
                wall_cells.add(c)
    for topz, cs in cover_groups.items():
        for (rx, ry, rx2, ry2) in greedy_merge(cs):
            X0 = x0 + rx * S; X1 = x0 + rx2 * S; Y0 = y0 + ry * S; Y1 = y0 + ry2 * S
            rf = ref[(rx, ry)]
            boxes.append([X0, rf + OFFY - 4, -Y1, X1, topz + OFFY, -Y0, 'cover'])
    for (rx, ry, rx2, ry2) in bigrect(wall_cells):
        X0 = x0 + rx * S; X1 = x0 + rx2 * S; Y0 = y0 + ry * S; Y1 = y0 + ry2 * S
        boxes.append([X0, WALL_BOT, -Y1, X1, WALL_TOP, -Y0, 'wall'])

    # ---- low convex-hull props near the floor (crate stacks, vans, tables...) as cover boxes.
    # Use the raw navmesh heights on the 32u grid (like the collision/nav cells) so only hulls resting on a floor match.
    h32 = 32
    hx0 = int(np.floor(pts[:, 0].min() / h32) * h32) - 2 * h32; hy0 = int(np.floor(pts[:, 1].min() / h32) * h32) - 2 * h32
    nav32 = defaultdict(list)
    for ai, P in enumerate(areas):
        bx0 = int(np.floor((P[:, 0].min() - hx0) / h32)); bx1 = int(np.floor((P[:, 0].max() - hx0) / h32))
        by0 = int(np.floor((P[:, 1].min() - hy0) / h32)); by1 = int(np.floor((P[:, 1].max() - hy0) / h32))
        for iy in range(by0, by1 + 1):
            for ix in range(bx0, bx1 + 1):
                X = np.array([[hx0 + (ix + 0.5) * h32]]); Y = np.array([[hy0 + (iy + 0.5) * h32]])
                if inside_poly(P, X, Y)[0, 0]:
                    co = planes[ai]; nav32[(ix, iy)].append(float(co[0] * X[0, 0] + co[1] * Y[0, 0] + co[2]))
    cands = []
    for hi, (mn, mx) in enumerate(hulls):
        sz = mx - mn
        bx0 = int(np.floor((mn[0] - hx0) / h32)); bx1 = int(np.floor((mx[0] - hx0) / h32))
        by0 = int(np.floor((mn[1] - hy0) / h32)); by1 = int(np.floor((mx[1] - hy0) / h32))
        hs = []
        for iy in range(by0, by1 + 1):
            for ix in range(bx0, bx1 + 1):
                hs.extend(nav32.get((ix, iy), []))
        near = [z for z in hs if abs(z - mn[2]) < 40]
        if not near:
            continue
        floorz = min(near, key=lambda z: abs(z - mn[2]))
        height = mx[2] - floorz
        fp = sz[0] * sz[1]; diag = (sz[0] ** 2 + sz[1] ** 2) ** 0.5
        if 18 <= height <= 170 and sz[0] >= 18 and sz[1] >= 18 and diag <= 320 and fp >= 600:
            cands.append((mn, mx, floorz))
    parent = list(range(len(cands)))
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]; i = parent[i]
        return i
    for i in range(len(cands)):
        for j in range(i + 1, len(cands)):
            mi, xi = cands[i][0], cands[i][1]; mj, xj = cands[j][0], cands[j][1]
            if np.all(mi - 8 <= xj) and np.all(mj - 8 <= xi):
                a, b = find(i), find(j)
                if a != b:
                    parent[a] = b
    groups_h = defaultdict(list)
    for i, c in enumerate(cands):
        groups_h[find(i)].append(c)
    for g in groups_h.values():
        mn = np.min([c[0] for c in g], axis=0); mx = np.max([c[1] for c in g], axis=0)
        fz = min(c[2] for c in g)
        boxes.append([mn[0], fz + OFFY, -mx[1], mx[0], mx[2] + OFFY, -mn[1], 'cover'])

    # round coordinates for compact output
    out = []
    for b in boxes:
        if b[6] == 'floor' and abs(b[4] - round(b[4], 3)) < 1e-6:
            pass
        out.append([round(float(v), 2) for v in b[:6]] + [b[6]])
    print('built %d boxes (%s) in %.1fs' % (len(out), ', '.join('%s %d' % (k, sum(1 for b in out if b[6] == k)) for k in ('floor', 'plat', 'cover', 'wall')), time.time() - t0))
    return out


def main():
    ap = argparse.ArgumentParser(description='Build src/mirage_data.js (greybox Mirage) from your CS2 install.')
    ap.add_argument('--cs2', default=DEFAULT_CS2, help='CS2 pak01_dir.vpk (default: %(default)s)')
    ap.add_argument('--map', default=None, help='de_mirage.vpk path (default: maps/de_mirage.vpk next to pak01)')
    ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'mirage_data.js'))
    args = ap.parse_args()
    mapvpk_path = args.map or os.path.join(os.path.dirname(args.cs2), 'maps', 'de_mirage.vpk')
    if not os.path.isfile(mapvpk_path):
        sys.exit('de_mirage.vpk not found at %s (pass --map or --cs2)' % mapvpk_path)
    t0 = time.time()
    V = cs2res.Vpk(mapvpk_path)
    print('reading %s' % mapvpk_path)
    areas = parse_nav_areas(V.get('maps/de_mirage.nav'))
    tri, hulls = parse_physics(V.get('maps/de_mirage/world_physics.vmdl_c'))
    print('nav areas %d, collision triangles %d, hulls %d' % (len(areas), len(tri), len(hulls)))
    boxes = build_boxes(areas, tri, hulls)
    lines = [
        '// Generated by tools/extract_mirage.py from your own CS2 install (maps/de_mirage.vpk: world_physics.vmdl_c + de_mirage.nav).',
        '// Do not edit by hand: re-run the extractor to regenerate the greybox geometry.',
        'export const mirageBoxes = [',
    ]
    lines += ["  [" + ','.join('%g' % v for v in b[:6]) + ", '%s']," % b[6] for b in boxes]
    lines.append('];')
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    print('wrote %s (%d boxes, %.1f KB) in %.1fs' % (args.out, len(boxes), os.path.getsize(args.out) / 1024.0, time.time() - t0))


if __name__ == '__main__':
    main()
