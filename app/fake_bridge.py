"""
Puente falso: imita a DomoConsoleBridge para desarrollar la consola sin abrir Unity.

    python fake_bridge.py            # escucha en 127.0.0.1:8777
    python main.py --keep-open       # en otra terminal

Responde el mismo JSON que el puente real y acepta los mismos comandos, moviendo un
estado en memoria para poder ver la interfaz reaccionar.
"""

import json
import random
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8777
TOKEN = ""           # el puente real exige token; aca se acepta cualquiera

START = time.monotonic()

devices = [
    {"slot": 1, "id": "8F2A", "deviceId": "dev-8F2A", "alias": "Casco 1", "display": "Casco 1",
     "model": "Quest 3S", "address": "192.168.137.24", "connected": True, "stale": False,
     "kicked": False, "battery": 78, "fps": 72, "preferredSlot": 1,
     "align": 2, "alignSpreadMm": 12, "alignQrCount": 3},
    {"slot": 2, "id": "C104", "deviceId": "dev-C104", "alias": "Casco 2", "display": "Casco 2",
     "model": "Quest 3S", "address": "192.168.137.31", "connected": True, "stale": False,
     "kicked": False, "battery": 54, "fps": 71, "preferredSlot": 2,
     "align": 2, "alignSpreadMm": 18, "alignQrCount": 2},
    {"slot": 3, "id": "19BD", "deviceId": "dev-19BD", "alias": "", "display": "Jugador 3",
     "model": "Quest 3S", "address": "192.168.137.19", "connected": True, "stale": False,
     "kicked": False, "battery": 23, "fps": 68, "preferredSlot": 0,
     "align": 0, "alignSpreadMm": 0, "alignQrCount": 0},
]

controls = [
    {"index": 0, "label": "Reiniciar torre", "tooltip": "Vuelve a armar la torre",
     "toggle": False, "on": False, "enabled": True, "danger": False, "group": ""},
    {"index": 1, "label": "Turnos", "tooltip": "Solo agarra el jugador de turno",
     "toggle": True, "on": True, "enabled": True, "danger": False, "group": ""},
    {"index": 2, "label": "Pasar turno", "tooltip": "", "toggle": False, "on": False,
     "enabled": True, "danger": False, "group": ""},
    {"index": 3, "label": "Empujar pieza 20", "tooltip": "Prueba", "toggle": False,
     "on": False, "enabled": True, "danger": False, "group": "Pruebas"},
]

log = [
    {"time": "09:14:02", "text": "Mapa de la sala cargado · 14 QR", "warning": False},
    {"time": "09:16:41", "text": "Casco 8F2A conectado desde 192.168.137.24 · lugar 1", "warning": False},
    {"time": "09:17:22", "text": "Jugador 3 sin alinear", "warning": True},
]

session = {"playersCanRestart": False, "turn": 2}

room = {
    "hasMap": True,
    "describe": "Domo de 10,0 m · 14 QR · círculo (rms 3,1 cm)",
    "createdAt": "22/10 09:14",
    "calibratedBy": "Casco 1",
    "qrCount": 14,
    "radius": 5.0,
    "isCircle": True,
    "calibrating": False,
    "calibratingDeviceId": "",
    "calibratingName": "",
    "progress": "",
}

notice = {"text": "", "seq": 0}

lock = threading.Lock()


def fail(message):
    notice["text"] = message
    notice["seq"] += 1


def add_log(text, warning=False):
    log.append({"time": datetime.now().strftime("%H:%M:%S"), "text": text, "warning": warning})
    del log[:-120]


def find(device_id):
    for d in devices:
        if d["deviceId"] == device_id:
            return d
    return None


def display_of(d):
    return d["alias"].strip() if d["alias"].strip() else f"Jugador {d['slot']}"


def snapshot():
    with lock:
        for d in devices:
            d["display"] = display_of(d)
            if d["connected"]:
                d["fps"] = 68 + random.randint(0, 4)
        return {
            "ready": True,
            "running": True,
            "code": "A7K2",
            "connected": sum(1 for d in devices if d["connected"]),
            "maxPlayers": 4,
            "kickedCount": sum(1 for d in devices if d["kicked"]),
            "playersCanRestart": session["playersCanRestart"],
            "uptime": time.monotonic() - START,
            "qrHeight": 1.6,
            "experience": f"Jugando · turno del Jugador {session['turn']} · simula su casco",
            "room": room,
            "notice": notice["text"],
            "noticeSeq": notice["seq"],
            "devices": devices,
            "controls": controls,
            "log": log,
        }


def do_command(cmd):
    action = cmd.get("action", "")
    with lock:
        if action == "control":
            i = cmd.get("index", -1)
            if 0 <= i < len(controls):
                c = controls[i]
                if c["toggle"]:
                    c["on"] = not c["on"]
                    add_log(f"{c['label']}: {'ON' if c['on'] else 'OFF'}")
                else:
                    add_log(f"{c['label']} (operador)")
            return
        if action == "restartSession":
            add_log("Sesión reiniciada", True)
            for d in devices:
                d["kicked"] = False
            return
        if action == "realignAll":
            for d in devices:
                if d["connected"]:
                    d["align"] = 1
            add_log("Se pidió a todos volver a ubicarse")
            threading.Timer(2.5, _finish_align).start()
            return
        if action == "playersCanRestart":
            session["playersCanRestart"] = cmd.get("value") in ("1", "true")
            add_log("Los jugadores " +
                    ("ahora pueden" if session["playersCanRestart"] else "ya no pueden") +
                    " reiniciar desde el casco")
            return
        if action == "message":
            add_log(f"Mensaje a todos: “{cmd.get('value', '')}”")
            return
        if action == "calibStart":
            d = find(cmd.get("deviceId", ""))
            if d is None:
                fail("No encontre ese casco en la sesion.")
                return
            if not d["connected"] or d["slot"] <= 0:
                fail("Ese casco no esta conectado en un lugar de juego.")
                return
            room.update(calibrating=True, calibratingDeviceId=d["deviceId"],
                        calibratingName=display_of(d), progress="Esperando al casco…")
            add_log(f"Redefiniendo la sala con {display_of(d)}")
            threading.Timer(2.0, _calib_progress, args=(1,)).start()
            return
        if action == "calibFinish":
            room.update(calibrating=False, progress="",
                        hasMap=True, qrCount=random.randint(12, 20),
                        createdAt=datetime.now().strftime("%d/%m %H:%M"),
                        calibratedBy=room["calibratingName"] or "un casco")
            room["describe"] = f"Domo de 10,0 m · {room['qrCount']} QR · círculo (rms 2,8 cm)"
            add_log(f"Mapa de la sala guardado · {room['qrCount']} QR")
            return
        if action == "calibCancel":
            room.update(calibrating=False, progress="", calibratingDeviceId="", calibratingName="")
            add_log("Redefinición de la sala cancelada", True)
            return
        if action == "clearMap":
            room.update(hasMap=False, describe="", qrCount=0, createdAt="", calibratedBy="")
            add_log("Mapa de la sala borrado", True)
            return

        d = find(cmd.get("deviceId", ""))
        if d is None:
            return
        if action == "identify":
            add_log(f"Identificando a {display_of(d)} en su visor")
        elif action == "realign":
            d["align"] = 1
            add_log(f"{display_of(d)} · pedile que mire un QR")
            threading.Timer(2.5, _finish_align).start()
        elif action == "reconnect":
            d["connected"] = True
            d["stale"] = False
            add_log(f"{display_of(d)} reconectado")
        elif action == "kick":
            d["connected"] = False
            d["kicked"] = True
            add_log(f"{display_of(d)} expulsado", True)
        elif action == "releaseSlot":
            add_log(f"{display_of(d)} · lugar liberado")
        elif action == "pinSlot":
            d["preferredSlot"] = d["slot"]
            add_log(f"{display_of(d)} queda fijo en el lugar {d['slot']}")
        elif action == "rename":
            d["alias"] = (cmd.get("value") or "").strip()
            add_log(f"Casco {d['id']} ahora se llama “{display_of(d)}”")


def _calib_progress(step):
    """Avanza el texto de progreso como lo haria el casco al ir midiendo QR."""
    with lock:
        if not room["calibrating"]:
            return
        room["progress"] = f"{step} de {room['qrCount'] or 14} QR medidos"
    if step < 6:
        threading.Timer(1.6, _calib_progress, args=(step + 1,)).start()


def _finish_align():
    with lock:
        for d in devices:
            if d["align"] == 1:
                d["align"] = 2
                d["alignSpreadMm"] = random.randint(9, 24)
                d["alignQrCount"] = random.randint(2, 4)
                add_log(f"{display_of(d)} ubicado con {d['alignQrCount']} QR")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, obj, status=200):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/api/state":
            self._json(snapshot())
        elif self.path == "/api/hello":
            self._json({"ok": True, "app": "DomoXR-fake"})
        else:
            self._json({"ok": False}, 404)

    def do_POST(self):
        if self.path != "/api/command":
            self._json({"ok": False}, 404)
            return
        n = int(self.headers.get("Content-Length") or 0)
        try:
            cmd = json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            self._json({"ok": False, "error": "json"}, 400)
            return
        do_command(cmd)
        self._json({"ok": True})


if __name__ == "__main__":
    print(f"Puente falso escuchando en http://127.0.0.1:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
