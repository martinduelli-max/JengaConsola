using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using UnityEngine;
using Debug = UnityEngine.Debug;

namespace DomoXR
{
    /// <summary>
    /// Publica el estado de la sesion por HTTP local para que la consola de escritorio
    /// (ConsolaDomoXR.exe) la muestre, y ejecuta los comandos que esa consola manda.
    ///
    /// <para><b>Es aditivo.</b> No modifica el juego ni <see cref="DomoSessionServer"/>: solo lee su
    /// API publica y llama a sus metodos publicos, igual que hace <see cref="DomoOperatorConsole"/>.
    /// La consola IMGUI puede seguir activa como respaldo.</para>
    ///
    /// <para><b>Sin acoplamiento con la experiencia.</b> Los controles y el estado del juego salen de
    /// <see cref="DomoOperatorConsole.ExperienceControls"/> y <see cref="DomoOperatorConsole.ExperienceStatus"/>,
    /// que es donde <c>JengaDomoBridge</c> ya los registra. Este componente no conoce el Jenga.</para>
    ///
    /// <para><b>Hilos.</b> <see cref="HttpListener"/> atiende en un hilo propio, pero la API de Unity
    /// solo se puede tocar desde el hilo principal. Por eso el estado se arma en <see cref="Update"/>
    /// y se deja listo en un string; el hilo HTTP solo entrega esa foto. Los comandos entran en una
    /// cola y se ejecutan tambien en <see cref="Update"/>.</para>
    /// </summary>
    [DisallowMultipleComponent]
    public class DomoConsoleBridge : MonoBehaviour
    {
        [Header("Servidor local")]
        [Tooltip("Puerto HTTP en 127.0.0.1. Solo escucha en loopback: no necesita permisos de " +
                 "administrador ni regla de firewall.")]
        public int Port = 8777;

        [Tooltip("Veces por segundo que se arma la foto del estado. 4 alcanza para una consola.")]
        [Range(1, 30)] public int SnapshotHz = 4;

        [Header("Consola de escritorio")]
        [Tooltip("Abrir la consola al iniciar y cerrarla al salir. Dejalo apagado hasta tener el .exe " +
                 "empaquetado: mientras tanto se abre a mano con 'python main.py'.")]
        public bool LaunchConsole = false;

        [Tooltip("Ruta del ejecutable, relativa a la carpeta del proyecto (Editor) o del .exe (build). " +
                 "Ejemplo: Consola/ConsolaDomoXR.exe")]
        public string ConsolePath = "Consola/ConsolaDomoXR.exe";

        // ------------------------------------------------------------------

        HttpListener _listener;
        Thread _thread;
        volatile bool _running;
        volatile string _snapshot = "{\"ready\":false}";
        Process _console;

        readonly ConcurrentQueue<Command> _commands = new ConcurrentQueue<Command>();
        float _nextSnapshot;

        // Un comando que no se puede ejecutar tiene que decir por que: si falla en silencio,
        // el operador no sabe si toco mal el boton o si falta algo en la escena.
        string _notice = "";
        int _noticeSeq;

        void Fail(string message)
        {
            _notice = message;
            _noticeSeq++;
            Debug.LogWarning("[DomoXR] Consola: " + message);
        }

        // Token compartido con la consola: evita que cualquier proceso local mande comandos.
        string _token;

        static string TokenPath => Path.Combine(DomoSessionServer.DataFolder, "console_token.txt");

        struct Command
        {
            public string Action;
            public string DeviceId;
            public string Value;
            public int Index;
        }

        // ------------------------------------------------------------------ ciclo

        void Start()
        {
            if (!DomoRoleSwitch.IsServer)
            {
                enabled = false;
                return;
            }

            _token = Guid.NewGuid().ToString("N");
            // La consola lo lee de aca cuando se abre a mano (sin --token). El puente solo
            // escucha en loopback, asi que el archivo no sale de esta maquina.
            try
            {
                Directory.CreateDirectory(DomoSessionServer.DataFolder);
                File.WriteAllText(TokenPath, _token);
            }
            catch (Exception e)
            {
                Debug.LogWarning("[DomoXR] No pude guardar el token de la consola: " + e.Message);
            }

            try
            {
                _listener = new HttpListener();
                _listener.Prefixes.Add($"http://127.0.0.1:{Port}/");
                _listener.Start();
                _running = true;
                _thread = new Thread(Serve) { IsBackground = true, Name = "DomoConsoleBridge" };
                _thread.Start();
                Debug.Log($"[DomoXR] Puente de consola en http://127.0.0.1:{Port}/");
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[DomoXR] No se pudo abrir el puente de consola: {e.Message}");
                enabled = false;
                return;
            }

            if (LaunchConsole) StartConsole();
        }

        void Update()
        {
            // Comandos primero: que el efecto se vea en la foto de este mismo frame.
            while (_commands.TryDequeue(out var cmd)) Execute(cmd);

            if (Time.unscaledTime >= _nextSnapshot)
            {
                _nextSnapshot = Time.unscaledTime + 1f / Mathf.Max(1, SnapshotHz);
                _snapshot = BuildSnapshot();
            }
        }

        void OnApplicationQuit() => Shutdown();
        void OnDestroy() => Shutdown();

        void Shutdown()
        {
            if (!_running && _listener == null && _console == null) return;
            _running = false;
            try { _listener?.Stop(); _listener?.Close(); } catch { }
            _listener = null;
            try { if (File.Exists(TokenPath)) File.Delete(TokenPath); } catch { }
            StopConsole();
        }

        // ------------------------------------------------- consola de escritorio

        static string BaseDir =>
            Application.isEditor
                ? Directory.GetParent(Application.dataPath)?.FullName ?? Application.dataPath
                : Path.GetDirectoryName(Application.dataPath);

        void StartConsole()
        {
            if (string.IsNullOrWhiteSpace(ConsolePath)) return;
            var path = Path.IsPathRooted(ConsolePath) ? ConsolePath : Path.Combine(BaseDir, ConsolePath);
            if (!File.Exists(path))
            {
                Debug.LogWarning($"[DomoXR] No encontre la consola en {path}. " +
                                 "Abrila a mano o corregi ConsolePath.");
                return;
            }
            try
            {
                _console = new Process
                {
                    StartInfo = new ProcessStartInfo
                    {
                        FileName = path,
                        // La consola recibe a donde conectarse y con que token.
                        Arguments = $"--port {Port} --token {_token}",
                        WorkingDirectory = Path.GetDirectoryName(path) ?? BaseDir,
                        UseShellExecute = false,
                    }
                };
                _console.Start();
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[DomoXR] No se pudo abrir la consola: {e.Message}");
                _console = null;
            }
        }

        void StopConsole()
        {
            if (_console == null) return;
            try { if (!_console.HasExited) _console.Kill(); }
            catch { }
            finally { _console.Dispose(); _console = null; }
        }

        // ------------------------------------------------------------- HTTP

        void Serve()
        {
            while (_running)
            {
                HttpListenerContext ctx;
                try { ctx = _listener.GetContext(); }
                catch { return; }   // listener cerrado

                try
                {
                    var path = ctx.Request.Url.AbsolutePath;
                    // Mismo origen no aplica: la consola corre en otro proceso, en loopback.
                    ctx.Response.AddHeader("Access-Control-Allow-Origin", "*");
                    ctx.Response.AddHeader("Access-Control-Allow-Headers", "Content-Type, X-Domo-Token");

                    if (ctx.Request.HttpMethod == "OPTIONS") { Write(ctx, 204, ""); continue; }

                    if (path == "/api/state")
                    {
                        Write(ctx, 200, _snapshot);
                    }
                    else if (path == "/api/command" && ctx.Request.HttpMethod == "POST")
                    {
                        if (ctx.Request.Headers["X-Domo-Token"] != _token)
                        {
                            Write(ctx, 403, "{\"ok\":false,\"error\":\"token\"}");
                            continue;
                        }
                        string body;
                        using (var r = new StreamReader(ctx.Request.InputStream, Encoding.UTF8))
                            body = r.ReadToEnd();
                        var cmd = JsonUtility.FromJson<CommandDto>(body);
                        _commands.Enqueue(new Command
                        {
                            Action = cmd?.action ?? "",
                            DeviceId = cmd?.deviceId ?? "",
                            Value = cmd?.value ?? "",
                            Index = cmd?.index ?? -1,
                        });
                        Write(ctx, 200, "{\"ok\":true}");
                    }
                    else if (path == "/api/hello")
                    {
                        Write(ctx, 200, "{\"ok\":true,\"app\":\"DomoXR\"}");
                    }
                    else
                    {
                        Write(ctx, 404, "{\"ok\":false}");
                    }
                }
                catch { /* una peticion rota no debe tirar el hilo */ }
            }
        }

        static void Write(HttpListenerContext ctx, int status, string body)
        {
            try
            {
                var bytes = Encoding.UTF8.GetBytes(body);
                ctx.Response.StatusCode = status;
                ctx.Response.ContentType = "application/json; charset=utf-8";
                ctx.Response.ContentLength64 = bytes.Length;
                ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
                ctx.Response.OutputStream.Close();
            }
            catch { }
        }

        // ------------------------------------------------------- foto del estado

        string BuildSnapshot()
        {
            var srv = DomoSessionServer.Instance;
            var s = new StateDto { ready = srv != null };
            if (srv == null) return JsonUtility.ToJson(s);

            s.running = srv.IsRunning;
            s.code = srv.SessionCode;
            s.connected = srv.ConnectedCount;
            s.maxPlayers = srv.MaxPlayers;
            s.playersCanRestart = srv.PlayersCanRestart;
            s.uptime = Time.realtimeSinceStartup;
            s.kickedCount = srv.KickedCount;
            s.qrHeight = srv.QrHeightMeters;

            // Estado del juego: lo publica la experiencia, no lo sabe el puente.
            try { s.experience = DomoOperatorConsole.ExperienceStatus?.Invoke() ?? ""; }
            catch { s.experience = ""; }

            s.room = BuildRoom(srv);
            s.notice = _notice;
            s.noticeSeq = _noticeSeq;

            var devs = new List<DeviceDto>();
            foreach (var d in srv.Devices)
            {
                var p = d.Player;
                var dto = new DeviceDto
                {
                    slot = d.Slot,
                    id = d.ShortId,
                    deviceId = d.DeviceId,
                    alias = d.Alias ?? "",
                    display = d.DisplayName,
                    model = d.DeviceModel ?? "",
                    address = d.Address ?? "",
                    connected = d.Connected,
                    battery = d.BatteryPercent,
                    fps = d.Fps,
                    kicked = srv.IsKicked(d),
                    preferredSlot = d.PreferredSlot,
                    // Sin telemetria reciente la tarjeta se marca "sin datos".
                    stale = d.Connected && d.LastReportAt > 0f &&
                            Time.realtimeSinceStartup - d.LastReportAt > 6f,
                    align = p != null ? p.Alignment.Value : (byte)0,
                    alignSpreadMm = p != null ? p.AlignmentSpreadMm.Value : (ushort)0,
                    alignQrCount = p != null ? p.AlignmentQrCount.Value : (byte)0,
                };
                devs.Add(dto);
            }
            s.devices = devs.ToArray();

            // Controles que registro la experiencia (turnos, reiniciar torre, pruebas...).
            var ctrls = new List<ControlDto>();
            var list = DomoOperatorConsole.ExperienceControls;
            for (int i = 0; i < list.Count; i++)
            {
                var c = list[i];
                if (c == null) continue;
                bool isToggle = c.SetOn != null;
                ctrls.Add(new ControlDto
                {
                    index = i,
                    label = c.Label ?? "",
                    tooltip = c.Tooltip ?? "",
                    toggle = isToggle,
                    on = isToggle && c.IsOn != null && SafeBool(c.IsOn),
                    enabled = c.Enabled == null || SafeBool(c.Enabled),
                    danger = c.Danger,
                    group = c.Group ?? "",
                });
            }
            s.controls = ctrls.ToArray();

            var logs = new List<LogDto>();
            var src = srv.Log;
            int from = Mathf.Max(0, src.Count - 120);
            for (int i = from; i < src.Count; i++)
                logs.Add(new LogDto
                {
                    time = src[i].Time.ToString("HH:mm:ss"),
                    text = src[i].Text ?? "",
                    warning = src[i].Warning,
                });
            s.log = logs.ToArray();

            return JsonUtility.ToJson(s);
        }

        static bool SafeBool(Func<bool> f)
        {
            try { return f(); } catch { return false; }
        }

        /// <summary>
        /// Mapa de la sala. Calibrar = un casco recorre el domo mirando cada QR; al terminar, la PC
        /// guarda el mapa y desde ahi cualquier QR ubica a cualquier casco.
        /// </summary>
        static RoomDto BuildRoom(DomoSessionServer srv)
        {
            var r = new RoomDto();
            var map = DomoRoomMap.Current;
            if (map != null)
            {
                r.hasMap = true;
                r.describe = map.Describe();
                r.createdAt = map.CreatedAt ?? "";
                r.calibratedBy = map.CalibratedBy ?? "";
                r.qrCount = map.Qrs != null ? map.Qrs.Count : 0;
                r.radius = map.Radius;
                r.isCircle = map.IsCircle;
            }

            var sync = DomoRoomMapSync.Instance;
            if (sync != null && sync.IsCalibrating)
            {
                r.calibrating = true;
                r.progress = sync.CalibrationProgress ?? "";
                var rec = srv.FindByClientId(sync.CalibratingClient);
                if (rec != null)
                {
                    r.calibratingDeviceId = rec.DeviceId;
                    r.calibratingName = rec.DisplayName;
                }
            }
            return r;
        }

        // ------------------------------------------------------------ comandos

        void Execute(Command cmd)
        {
            var srv = DomoSessionServer.Instance;
            if (srv == null) return;

            // Los comandos de la experiencia no necesitan dispositivo.
            if (cmd.Action == "control")
            {
                var list = DomoOperatorConsole.ExperienceControls;
                if (cmd.Index < 0 || cmd.Index >= list.Count) return;
                var c = list[cmd.Index];
                if (c == null) return;
                if (c.Enabled != null && !SafeBool(c.Enabled)) return;
                try
                {
                    if (c.SetOn != null && c.IsOn != null) c.SetOn(!SafeBool(c.IsOn));
                    else c.OnClick?.Invoke();
                }
                catch (Exception e) { Debug.LogWarning($"[DomoXR] Control '{c.Label}': {e.Message}"); }
                return;
            }

            if (cmd.Action == "restartSession") { srv.RestartSession(); return; }
            if (cmd.Action == "restartExperience") { srv.RestartExperience(); return; }
            if (cmd.Action == "realignAll") { srv.RealignAll(); return; }

            // --- mapa de la sala
            if (cmd.Action == "calibFinish" || cmd.Action == "calibCancel" ||
                cmd.Action == "clearMap" || cmd.Action == "calibStart")
            {
                var sync = DomoRoomMapSync.Instance;
                if (sync == null)
                {
                    Fail("Falta el componente DomoRoomMapSync en la escena: sin el no se puede " +
                         "calibrar la sala. Agregalo al objeto DomoNetwork.");
                    return;
                }
                switch (cmd.Action)
                {
                    case "calibFinish": sync.FinishCalibration(); return;
                    case "calibCancel": sync.CancelCalibration(); return;
                    case "clearMap":    sync.ClearMap(); return;
                }
                // calibStart: solo un casco conectado y con lugar asignado puede medir.
                foreach (var d in srv.Devices)
                {
                    if (d.DeviceId != cmd.DeviceId) continue;
                    if (!d.Connected || d.Slot <= 0)
                    {
                        Fail("Ese casco no esta conectado en un lugar de juego.");
                        return;
                    }
                    sync.StartCalibration(d.ClientId);
                    return;
                }
                Fail("No encontre ese casco en la sesion.");
                return;
            }

            if (cmd.Action == "playersCanRestart")
            {
                srv.PlayersCanRestart = cmd.Value == "1" || cmd.Value == "true";
                return;
            }
            if (cmd.Action == "message")
            {
                if (!string.IsNullOrWhiteSpace(cmd.Value)) srv.SendMessageToAll(cmd.Value);
                return;
            }

            // El resto opera sobre un casco concreto.
            DomoDeviceRecord rec = null;
            foreach (var d in srv.Devices)
                if (d.DeviceId == cmd.DeviceId) { rec = d; break; }
            if (rec == null)
            {
                Fail("No encontre ese casco en la sesion (" + cmd.Action + ").");
                return;
            }

            switch (cmd.Action)
            {
                case "identify":    srv.Identify(rec); break;
                case "realign":     srv.Realign(rec); break;
                case "reconnect":   srv.Reconnect(rec); break;
                case "kick":        srv.Kick(rec); break;
                case "releaseSlot": srv.ReleaseSlot(rec); break;
                case "pinSlot":     srv.PinSlot(rec); break;
                case "rename":      srv.SetAlias(rec, cmd.Value); break;
            }
        }

        // ---------------------------------------------------------------- DTOs
        // JsonUtility solo serializa campos publicos de clases [Serializable].

        [Serializable] class CommandDto
        {
            public string action;
            public string deviceId;
            public string value;
            public int index = -1;
        }

        [Serializable] class DeviceDto
        {
            public int slot;
            public string id;
            public string deviceId;
            public string alias;
            public string display;
            public string model;
            public string address;
            public bool connected;
            public bool stale;
            public bool kicked;
            public int battery;
            public int fps;
            public int preferredSlot;
            public int align;            // 0 sin alinear · 1 alineando · 2 alineado · 3 no soportado
            public int alignSpreadMm;
            public int alignQrCount;
        }

        [Serializable] class ControlDto
        {
            public int index;
            public string label;
            public string tooltip;
            public bool toggle;
            public bool on;
            public bool enabled;
            public bool danger;
            public string group;
        }

        [Serializable] class LogDto
        {
            public string time;
            public string text;
            public bool warning;
        }

        [Serializable] class RoomDto
        {
            public bool hasMap;
            public string describe = "";
            public string createdAt = "";
            public string calibratedBy = "";
            public int qrCount;
            public float radius;
            public bool isCircle;
            public bool calibrating;
            public string calibratingDeviceId = "";
            public string calibratingName = "";
            public string progress = "";
        }

        [Serializable] class StateDto
        {
            public bool ready;
            public bool running;
            public string code = "";
            public int connected;
            public int maxPlayers;
            public int kickedCount;
            public bool playersCanRestart;
            public float uptime;
            public float qrHeight;
            public string experience = "";
            public string notice = "";     // ultimo comando que no se pudo ejecutar
            public int noticeSeq;          // cambia con cada aviso nuevo
            public RoomDto room = new RoomDto();
            public DeviceDto[] devices = Array.Empty<DeviceDto>();
            public ControlDto[] controls = Array.Empty<ControlDto>();
            public LogDto[] log = Array.Empty<LogDto>();
        }
    }
}
