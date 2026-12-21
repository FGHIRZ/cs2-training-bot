"""Game server: the static files (caching disabled, so edits show up on reload) plus the rooms for online play.
Usage: python serve.py [port]            then open http://localhost:8124
       python serve.py [port] --online   also opens a public link for friends (needs cloudflared, see README)

Online play: /ws?room=CODE&name=NAME is a WebSocket. The server only relays: whatever a player sends goes to everyone
else in the same room as {"from": id, "d": ...}. The game itself (movement, hits, rounds) runs in the browsers, see
src/net/online.js. No dependencies: the WebSocket protocol is implemented here.
"""
import base64
import hashlib
import http.server
import json
import os
import queue
import re
import shutil
import socket
import struct
import subprocess
import sys
import threading
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = os.path.dirname(os.path.abspath(__file__))
# only the game is served (this server may be reachable from the internet): no directory listings, no other files
PUBLIC = re.compile(r"^/(index\.html|results\.html|style\.css|docs/[\w\-]+\.html|src/[\w\-./]+\.(js|json|png|jpg|jpeg|webp|bin|wav|mp3))?$")
MAX_PLAYERS, MAX_ROOMS, MAX_MSG = 8, 100, 4096
public_url = None  # set by --online

rooms = {}  # code -> {id: Client}
rooms_lock = threading.Lock()
next_id = 1


class Client:
    """One connected player. Messages go out through a queue and a thread, so a slow player never blocks the others."""

    def __init__(self, sock, name):
        self.sock, self.name, self.id = sock, name, 0
        self.out = queue.Queue(maxsize=600)
        threading.Thread(target=self._writer, daemon=True).start()

    def send(self, obj):
        self.frame(0x1, json.dumps(obj, separators=(",", ":")).encode())

    def frame(self, opcode, data=b""):
        n = len(data)
        head = bytes([0x80 | opcode]) + (bytes([n]) if n < 126 else b"\x7e" + struct.pack(">H", n) if n < 65536
                                         else b"\x7f" + struct.pack(">Q", n))
        try:
            self.out.put_nowait(head + data)
        except queue.Full:  # hopelessly behind: drop them
            self.close()

    def _writer(self):
        while True:
            data = self.out.get()
            if data is None:
                return
            try:
                self.sock.sendall(data)
            except OSError:
                return

    def close(self):
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def read_message(f, client):
    """Next text message, or None when the connection is done."""
    parts, total = [], 0
    while True:
        h = f.read(2)
        if len(h) < 2:
            return None
        fin, op, masked, n = h[0] & 0x80, h[0] & 0x0F, h[1] & 0x80, h[1] & 0x7F
        if n == 126:
            n = struct.unpack(">H", f.read(2))[0]
        elif n == 127:
            n = struct.unpack(">Q", f.read(8))[0]
        total += n
        if not masked or total > MAX_MSG:
            return None
        mask, data = f.read(4), f.read(n)
        if len(data) < n:
            return None
        data = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
        if op == 0x8:
            client.frame(0x8, data[:2])
            return None
        if op == 0x9:
            client.frame(0xA, data)
            total -= n
        elif op == 0xA:
            total -= n
        else:
            parts.append(data)
            if fin:
                return b"".join(parts)


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # sends nothing: only asks which network card would be used
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_head(self):
        path = unquote(urlsplit(self.path).path)
        if not PUBLIC.match(path) or ".." in path:
            self.send_error(404)
            return None
        return super().send_head()

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/ws":
            self.websocket()
        elif path == "/info":
            self.info()
        elif path == "/fullruns":
            self.fullruns()
        else:
            super().do_GET()

    def do_POST(self):
        """Duel demos (src/demo.js): saved to research/demos/<session>/<round>.json. Only from this PC (localhost)."""
        local = (self.headers.get("Host") or "").split(":")[0] in ("localhost", "127.0.0.1") and \
            self.client_address[0] in ("127.0.0.1", "::1")
        name = self.headers.get("X-Demo") or (parse_qs(urlsplit(self.path).query).get("name") or [""])[0]  # header, or ?name= (sendBeacon)
        n = int(self.headers.get("Content-Length") or 0)
        if urlsplit(self.path).path != "/demo" or not local or not re.fullmatch(r"[\w\-]{1,40}/r\d{1,5}", name) or not 0 < n <= 20_000_000:
            self.send_error(403 if not local else 400)
            return
        try:
            json.loads(data := self.rfile.read(n))
        except ValueError:
            self.send_error(400)
            return
        path = os.path.join(ROOT, "research", "demos", *name.split("/")) + ".json"
        if name.startswith("full/"):  # Full drill runs are never overwritten (the browser's counter may have been reset)
            k = int(name.split("/r")[1])
            while os.path.exists(path):
                k += 1
                path = os.path.join(ROOT, "research", "demos", "full", f"r{k:03d}.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        self.send_response(204)
        self.end_headers()

    def fullruns(self):
        """Every saved Full drill run (research/demos/full/*.json) for the feedback page. Only to this PC (localhost)."""
        local = (self.headers.get("Host") or "").split(":")[0] in ("localhost", "127.0.0.1") and \
            self.client_address[0] in ("127.0.0.1", "::1")
        if not local:
            self.send_error(403)
            return
        runs, folder = [], os.path.join(ROOT, "research", "demos", "full")
        for fn in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
            if re.fullmatch(r"r\d{1,5}\.json", fn):
                try:
                    with open(os.path.join(folder, fn), encoding="utf-8") as f:
                        runs.append(json.load(f))
                except (OSError, ValueError):
                    pass
        body = json.dumps(runs).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def info(self):
        """Addresses friends can use. Only told to the host's own browser (localhost), not to visitors."""
        local = (self.headers.get("Host") or "").split(":")[0] in ("localhost", "127.0.0.1")
        ip = lan_ip() if local else None
        body = json.dumps({"public": public_url if local else None,
                           "lan": f"http://{ip}:{self.server.server_port}" if ip else None}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def websocket(self):
        global next_id
        key = self.headers.get("Sec-WebSocket-Key")
        q = parse_qs(urlsplit(self.path).query)
        code = (q.get("room") or [""])[0].upper()
        name = " ".join((q.get("name") or [""])[0].split())[:16] or "Player"
        self.close_connection = True
        if not key or not re.fullmatch(r"[A-Z0-9]{3,12}", code):
            self.send_error(400)
            return
        accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        self.wfile.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                          f"Sec-WebSocket-Accept: {accept}\r\n\r\n").encode())
        self.wfile.flush()
        sock = self.connection
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        sock.settimeout(90)  # players send something at least every few seconds
        me = Client(sock, name)
        with rooms_lock:
            room = rooms.get(code)
            if (room is None and len(rooms) >= MAX_ROOMS) or (room and len(room) >= MAX_PLAYERS):
                me.send({"full": True})
                me.frame(0x8)
                me.out.put(None)
                return
            if room is None:
                room = rooms[code] = {}
            me.id, next_id = next_id, next_id + 1
            me.send({"hello": me.id, "name": name, "peers": [[c.id, c.name] for c in room.values()]})
            for c in room.values():
                c.send({"join": me.id, "name": name})
            room[me.id] = me
        try:
            while (raw := read_message(self.rfile, me)) is not None:
                try:
                    d = json.loads(raw)
                except ValueError:
                    continue
                with rooms_lock:
                    others = [c for c in room.values() if c is not me]
                for c in others:
                    c.send({"from": me.id, "d": d})
        except (OSError, struct.error):
            pass
        finally:
            with rooms_lock:
                room.pop(me.id, None)
                for c in room.values():
                    c.send({"leave": me.id})
                if not room and rooms.get(code) is room:
                    del rooms[code]
            me.close()
            try:
                me.out.put_nowait(None)
            except queue.Full:
                pass

    def log_message(self, fmt, *args):
        if len(args) > 1 and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


def open_tunnel(port):
    """cloudflared quick tunnel: a temporary public https address for this server, no account needed."""
    global public_url
    exe = shutil.which("cloudflared") or next((p for p in (
        r"C:\Program Files (x86)\cloudflared\cloudflared.exe", r"C:\Program Files\cloudflared\cloudflared.exe") if os.path.exists(p)), None)
    if not exe:
        print("\n--online needs cloudflared, which isn't installed. Install it once with:\n"
              "  winget install Cloudflare.cloudflared\nthen open a new terminal and run this again.\n"
              "The game still works on this PC and on your local network.\n", flush=True)
        return None
    proc = subprocess.Popen([exe, "tunnel", "--url", f"http://127.0.0.1:{port}"], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, errors="replace")

    def watch():
        global public_url
        for line in proc.stdout:
            m = re.search(r"https://[a-z0-9\-]+\.trycloudflare\.com", line)
            if m and not public_url and "api." not in m.group(0):
                public_url = m.group(0)
                print(f"\nPublic address: {public_url}\nOpen http://localhost:{port} yourself, choose Online, and send "
                      "friends the invite link shown there.\n", flush=True)
        public_url = None
        print("The public link has closed.", flush=True)

    threading.Thread(target=watch, daemon=True).start()
    return proc


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"  # on Windows it would let two servers share the port, with half the players in each


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    port = int(args[0]) if args else 8124
    try:
        server = Server(("", port), Handler)
    except OSError:
        sys.exit(f"Port {port} is already in use: the game server is probably running already. Stop it first, or use another port.")
    print(f"Serving on http://localhost:{port}", flush=True)
    tunnel = open_tunnel(port) if "--online" in sys.argv else None
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if tunnel:
            tunnel.terminate()
