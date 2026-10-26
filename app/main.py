"""
Consola Domo XR — ventana de escritorio para operar la sesion de Jenga multijugador.

La ventana usa el WebView del sistema (WebView2, que ya viene con Windows): no hay barra
de navegador ni pestanas, se ve como una aplicacion.

Arquitectura:

    Unity (DomoConsoleBridge)            esta app
    http://127.0.0.1:8777   <────────   servidor local   <────   ventana WebView
         estado y comandos               + proxy /api/*           web/index.html

El servidor local sirve los archivos de `web/` y hace de proxy hacia el puente de Unity.
Asi la pagina tiene un solo origen (sin CORS) y el token nunca llega al navegador: lo
agrega este proceso al reenviar cada comando.

Uso normal: la lanza Unity con --port y --token. Suelta tambien funciona: se ve el estado,
pero sin token el puente rechaza los comandos.
"""

import argparse
import json
import os
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEB_DIR = Path(__file__).parent / "web"

BRIDGE_PORT = 8777
BRIDGE_TOKEN = ""
EXIT_WHEN_BRIDGE_GONE = True
GRACE_SECONDS = 20          # margen antes de cerrar si Unity desaparece
BRIDGE_TIMEOUT = 4


def bridge_url(path: str) -> str:
    return f"http://127.0.0.1:{BRIDGE_PORT}{path}"


def token_path() -> Path:
    """Donde DomoConsoleBridge deja el token cuando levanta."""
    base = os.environ.get("LOCALAPPDATA") or str(Path.home())
    return Path(base) / "DomoXR" / "console_token.txt"


def read_token() -> str:
    """Token del archivo que escribe Unity. Se relee en cada comando porque el puente
    genera uno nuevo en cada Play: si no, tras reiniciar Unity la consola quedaria muda."""
    try:
        return token_path().read_text(encoding="utf-8").strip()
    except OSError:
        return ""


class Handler(SimpleHTTPRequestHandler):
    """Sirve `web/` y reenvia /api/* al puente de Unity."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def log_message(self, fmt, *args):
        pass                                   # sin ruido en la ventana de consola

    def do_GET(self):
        if self.path.startswith("/api/"):
            self._proxy("GET")
        else:
            super().do_GET()

    def do_POST(self):
        if self.path.startswith("/api/"):
            self._proxy("POST")
        else:
            self.send_error(404)

    def _proxy(self, method: str):
        body = None
        if method == "POST":
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else b"{}"

        req = urllib.request.Request(bridge_url(self.path), data=body, method=method)
        req.add_header("Content-Type", "application/json")
        # El token se agrega aca, no en la pagina. Si Unity no lo paso por argumento
        # (consola abierta a mano), se lee del archivo que deja el puente.
        token = BRIDGE_TOKEN or read_token()
        if token:
            req.add_header("X-Domo-Token", token)

        try:
            with urllib.request.urlopen(req, timeout=BRIDGE_TIMEOUT) as r:
                data, status = r.read(), r.status
        except (urllib.error.URLError, OSError):
            # Unity todavia no levanto, o ya se cerro. La pagina lo muestra como "sin conexion".
            data = json.dumps({"ready": False, "offline": True}).encode("utf-8")
            status = 200

        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


# 760 px: a ese ancho la consola pasa a una columna y entran 2 tarjetas por fila, asi que
# media pantalla de 1366/1536 sigue siendo usable y Unity se queda con la otra mitad real.
MIN_W, MIN_H = 760, 600


def window_geometry(webview, where: str):
    """Ubica la consola dejando lugar para la ventana de Unity.

    'right' y 'left' ocupan media pantalla; 'full' deja que pywebview decida. Si media
    pantalla queda mas angosta que el minimo utilizable, se usa el minimo y se pega al
    borde, en vez de encoger la consola hasta romper la grilla de tarjetas.
    """
    if where == "full":
        return {"width": 1360, "height": 860}
    try:
        screen = webview.screens[0]
        sw, sh = int(screen.width), int(screen.height)
        sx, sy = int(getattr(screen, "x", 0)), int(getattr(screen, "y", 0))
    except Exception:
        return {"width": 1360, "height": 860}

    w = max(MIN_W, sw // 2)
    h = sh - 60                      # margen para la barra de tareas
    x = sx + (sw - w) if where == "right" else sx
    return {"width": w, "height": h, "x": x, "y": sy}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def bridge_alive() -> bool:
    try:
        with urllib.request.urlopen(bridge_url("/api/hello"), timeout=3):
            return True
    except (urllib.error.URLError, OSError):
        return False


def watch_bridge(window):
    """Cierra la ventana si el puente de Unity desaparece.

    Red de seguridad: si Unity se cierra de golpe o crashea y no alcanza a matar este
    proceso, la consola no queda colgada en pantalla. Antes de empezar a vigilar espera a
    haber visto el puente al menos una vez, para no cerrarse mientras Unity arranca.
    """
    if not EXIT_WHEN_BRIDGE_GONE:
        return

    seen_once = False
    gone_since = None

    while True:
        time.sleep(3)
        if bridge_alive():
            seen_once = True
            gone_since = None
            continue
        if not seen_once:
            continue                            # Unity todavia no arranco
        if gone_since is None:
            gone_since = time.monotonic()
        elif time.monotonic() - gone_since > GRACE_SECONDS:
            try:
                window.destroy()
            except Exception:
                pass
            return


def main() -> int:
    global BRIDGE_PORT, BRIDGE_TOKEN, EXIT_WHEN_BRIDGE_GONE

    ap = argparse.ArgumentParser(description="Consola Domo XR")
    ap.add_argument("--port", type=int, default=8777, help="puerto del puente de Unity")
    ap.add_argument("--token", default="", help="token que entrega Unity al lanzar la consola")
    ap.add_argument("--keep-open", action="store_true",
                    help="no cerrar la ventana aunque Unity se cierre")
    ap.add_argument("--window", choices=("right", "left", "full"), default="right",
                    help="donde ubicar la consola; right/left dejan media pantalla "
                         "libre para la ventana de Unity (por defecto: right)")
    args = ap.parse_args()

    BRIDGE_PORT = args.port
    BRIDGE_TOKEN = args.token
    EXIT_WHEN_BRIDGE_GONE = not args.keep_open

    if not WEB_DIR.is_dir():
        print(f"No encuentro la carpeta web en {WEB_DIR}", file=sys.stderr)
        return 1

    try:
        import webview
    except ImportError:
        print("Falta pywebview. Instalalo con:  pip install pywebview", file=sys.stderr)
        return 1

    ui_port = free_port()
    server = ThreadingHTTPServer(("127.0.0.1", ui_port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    window = webview.create_window(
        "Consola Domo XR",
        f"http://127.0.0.1:{ui_port}/index.html",
        min_size=(MIN_W, MIN_H),
        background_color="#1F2227",
        **window_geometry(webview, args.window),
    )

    threading.Thread(target=watch_bridge, args=(window,), daemon=True).start()
    webview.start()
    return 0


if __name__ == "__main__":
    sys.exit(main())
