"""Local server for playing and testing.
  python3 tools/serve.py [port] [bind] [--root DIR] [--https] [--rec-dir DIR]
- No caching (so edits always load) and .js served as JavaScript.
- --https uses tools/certs/cert.pem + key.pem (self-signed) so a headset on the same Wi-Fi can use
  VR, which browsers only allow on https pages.
- Session recordings: the game POSTs them to /api/recordings; they are saved in --rec-dir
  (default: recordings/ next to tools/). GET /api/ping tells the game recording is available."""
import argparse, datetime, http.server, json, os, posixpath, re, ssl, urllib.parse

ap = argparse.ArgumentParser()
ap.add_argument('port', nargs='?', type=int, default=8765)
ap.add_argument('bind', nargs='?', default='127.0.0.1')
ap.add_argument('--root', default='.')
ap.add_argument('--https', action='store_true')
ap.add_argument('--rec-dir', default=None)
a = ap.parse_args()
here = os.path.dirname(os.path.abspath(__file__))
rec_dir = os.path.abspath(a.rec_dir or os.path.join(here, '..', 'recordings'))
MAX_UPLOAD = 200 * 1024 * 1024
# never served, even with --root . on a network: git data, personal recordings, the TLS key
PRIVATE = ('/.git', '/recordings', '/tools', '/node_modules', '/.claude')

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def __init__(self, *args, **kw):
        super().__init__(*args, directory=os.path.abspath(a.root), **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _private(self):
        p = posixpath.normpath(urllib.parse.unquote(self.path.split('?')[0].split('#')[0]))
        return any(p == d or p.startswith(d + '/') for d in PRIVATE)

    def do_GET(self):
        if self.path.split('?')[0] == '/api/ping':
            return self._json(200, {'recordings': True})
        if self._private():
            return self._json(404, {'error': 'not found'})
        return super().do_GET()

    def do_HEAD(self):
        if self._private():
            return self._json(404, {'error': 'not found'})
        return super().do_HEAD()

    def do_POST(self):
        path, _, query = self.path.partition('?')
        if path != '/api/recordings':
            return self._json(404, {'error': 'not found'})
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > MAX_UPLOAD:
            return self._json(413, {'error': 'bad size'})
        data = self.rfile.read(n)
        q = dict(p.split('=', 1) for p in query.split('&') if '=' in p)
        mode = re.sub(r'[^a-z]', '', q.get('mode', 'xr'))[:12] or 'xr'
        ext = '.boxrec.gz' if q.get('gz') == '1' else '.boxrec'
        os.makedirs(rec_dir, exist_ok=True)
        name = datetime.datetime.now().strftime('%Y-%m-%d_%H-%M-%S') + '_' + mode + ext
        with open(os.path.join(rec_dir, name), 'wb') as f:
            f.write(data)
        print(f'Saved recording {name} ({len(data) / 1e6:.1f} MB)', flush=True)
        return self._json(200, {'name': name})

srv = http.server.ThreadingHTTPServer((a.bind, a.port), Handler)
if a.https:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(os.path.join(here, 'certs/cert.pem'), os.path.join(here, 'certs/key.pem'))
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
print(f"Serving {os.path.abspath(a.root)} on {'https' if a.https else 'http'}://{a.bind}:{a.port}; recordings -> {rec_dir}", flush=True)
srv.serve_forever()
