# Consola Domo XR

Consola del operador para la experiencia **Jenga multijugador en VR** (Domo XR), como
aplicación de escritorio para Windows. Reemplaza al panel IMGUI que vive dentro de Unity.

Se desarrolla **fuera del proyecto de Unity**, a propósito: el proyecto Jenga no se toca
hasta que esto esté probado. Para integrarlo alcanza con copiar un archivo (ver abajo).

---

## Cómo está armado

```
Unity · DomoConsoleBridge.cs            ConsolaDomoXR.exe
┌──────────────────────────┐            ┌──────────────────────────┐
│ DomoSessionServer        │            │ main.py                  │
│   ↑ lee API pública      │  HTTP      │   servidor local         │
│   ↑ llama métodos        │ ◄────────► │   + proxy /api/*         │
│ DomoConsoleBridge  NUEVO │ 127.0.0.1  │   ↓                      │
│   :8777                  │   :8777    │   ventana WebView2       │
│                          │            │   web/index.html         │
│ DomoOperatorConsole      │            └──────────────────────────┘
│   (queda como respaldo)  │
└──────────────────────────┘
```

**Por qué un proxy y no fetch directo:** así la página tiene un solo origen (sin CORS) y el
token de comandos lo agrega el proceso Python al reenviar. El token nunca llega al
JavaScript.

**Por qué polling y no WebSocket:** una consola a 2 Hz no necesita push. `HttpListener` viene
en .NET, así que Unity no suma ninguna dependencia y hay un modo de falla menos.

---

## Qué toca del proyecto de Unity

Un solo archivo nuevo: **`unity/DomoConsoleBridge.cs` → `Assets/DomoXR/Scripts/`**, y el
componente agregado al objeto `DomoNetwork` de la escena.

No modifica `DomoSessionServer`, ni la red, ni la torre, ni el agarre. Solo usa API pública
que ya existe y que la consola IMGUI ya consume:

| Acción de la consola | Método que ya existe |
|---|---|
| Lista de cascos | `DomoSessionServer.Devices` |
| Renombrar | `SetAlias(record, alias)` |
| Identificar | `Identify(record)` |
| Ubicar con QR | `Realign(record)` / `RealignAll()` |
| Reconectar | `Reconnect(record)` |
| Expulsar / bloqueados | `Kick(record)` / `IsKicked` / `KickedCount` |
| Fijar y liberar lugar | `PinSlot` / `ReleaseSlot` |
| Mensaje a todos | `SendMessageToAll(texto)` |
| Reiniciar sesión | `RestartSession()` |
| Permiso de reinicio | `PlayersCanRestart` |
| Registro | `Log` |
| Alineación por casco | `DomoPlayer.Alignment` / `AlignmentSpreadMm` / `AlignmentQrCount` |

**Los controles del juego no están programados en la consola.** Salen de
`DomoOperatorConsole.ExperienceControls` y `ExperienceStatus`, que es donde
`JengaDomoBridge` ya los registra. El puente no conoce el Jenga: si mañana cambian los
botones de la experiencia, aparecen solos en la consola.

---

## Abrir y cerrar con el juego

`DomoConsoleBridge` lanza `ConsolaDomoXR.exe` en `Start()` y lo mata en `OnApplicationQuit()`
(también al salir del Play en el Editor). Se configura con `LaunchConsole` y `ConsolePath`.

Como red de seguridad, la consola **se cierra sola** si el puente desaparece por más de 20
segundos: si Unity crashea y no alcanza a matarla, no queda una ventana huérfana. Con
`--keep-open` esa vigilancia se apaga, que es lo que conviene durante el desarrollo.

---

## Desarrollo sin Unity

`fake_bridge.py` imita al puente real: mismo JSON, mismos comandos, con estado en memoria.

```bash
pip install pywebview
python fake_bridge.py        # una terminal
python main.py --keep-open   # otra terminal
```

---

## Empaquetado

```bash
pyinstaller --noconfirm --windowed --name ConsolaDomoXR --add-data "web;web" main.py
```

Queda en `dist/ConsolaDomoXR/`. Esa carpeta va al lado del `.exe` del servidor, en
`Consola/`, que es el valor por defecto de `ConsolePath`.

---

## Red

El puente escucha **solo en 127.0.0.1**, así que no necesita permisos de administrador ni
regla de firewall, y no se expone al hotspot.

Para la tablet, más adelante, hay que: escuchar en `0.0.0.0` o en la IP del hotspot, agregar
la regla de firewall para el puerto 8777 limitada a `192.168.137.0/24`, y en Windows reservar
la URL (`netsh http add urlacl`) o correr Unity como administrador. El diseño de la interfaz
ya es responsivo, así que esa parte no cambia.

---

## Ubicación de la ventana

Por defecto la consola ocupa la **mitad derecha** de la pantalla y deja la izquierda libre
para la ventana de Unity, así se ve el Game view mientras se opera.

```bash
python main.py --window right   # por defecto
python main.py --window left
python main.py --window full
```

Si media pantalla queda más angosta que 760 px, usa 760 y se pega al borde: por debajo de
ese ancho la grilla de tarjetas deja de entrar.

---

## Pendientes

- Conseguir la paleta institucional de Modernización. Son seis tokens en `:root` de
  `web/style.css`; está escrito para cambiarse de una.
- Vibración de los mandos al identificar. Hoy `Identify` muestra un aviso en el HUD del
  casco. La vibración es un listener más sobre `DomoPlayer.IdentifyRequested`, pero ojo:
  con hand tracking los mandos pueden no estar en la mano.
- **Transmitir la vista 3D a la consola** (pedido, pendiente para cuando llegue la tablet).
  Plan: `DomoConsoleBridge` captura la cámara del operador a una `RenderTexture`, la codifica
  con `ImageConversion.EncodeToJPG` a ~10-15 fps y la sirve en `/api/view.jpg`; la consola la
  muestra con un `<img>` que se refresca. Hoy no hace falta porque la ventana de Unity queda
  al lado, pero en la tablet es la única forma de ver el juego.
- Probar contra Unity real (hasta ahora solo contra `fake_bridge.py`).
