// Ayudante nativo del asistente (muy ligero).
// - Avisa por la salida estándar cuando hay una app en pantalla completa
//   (juego, video, presentación): "pantalla:<estado>" (0 = normal).
// - Recibe por la entrada estándar teclas multimedia: play, siguiente,
//   anterior, detener, subir, bajar, silenciar.
// - Con "medir:1" envía cada 2 s el uso de la PC con los mismos contadores
//   que el Administrador de tareas: "medidas:cpu;memoria;disco;red;gpu".
//   "medir:0" lo detiene: no mide nada si nadie lo está viendo.
// - "foco:1": avisa cuando cambia la ventana activa (modo enfoque y subirse
//   a ventanas): "ventana:<hwnd>|<programa>|<izq,arr,der,abj>|<maximizada>|<título>".
// - "copiar": espera a que sueltes Ctrl/Shift/Alt y pulsa Ctrl+C; responde "copiado".
// - "seguir:<hwnd>": avisa si esa ventana se mueve, minimiza o cierra:
//   "rect:<hwnd>|<izq,arr,der,abj>|<ok|min|max|cerrada>". "seguir:0" lo detiene.
// Se cierra solo cuando el asistente se cierra (fin de la entrada estándar).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

class Ayudante
{
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int estado);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    class EstadoMemoria
    {
        public uint dwLength = (uint)Marshal.SizeOf(typeof(EstadoMemoria));
        public uint dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx([In, Out] EstadoMemoria m);

    static volatile bool midiendo = false;
    static volatile bool foco = false;
    static long siguiendo = 0; // hwnd de la ventana que se sigue (0 = ninguna)
    static readonly object candado = new object();

    static void Escribir(string linea)
    {
        lock (candado) { Console.WriteLine(linea); Console.Out.Flush(); }
    }

    static void Main()
    {
        // Coordenadas en píxeles reales de la pantalla (el asistente las convierte).
        try { SetProcessDPIAware(); } catch { }
        var lector = new Thread(() =>
        {
            string linea;
            while ((linea = Console.ReadLine()) != null)
            {
                linea = linea.Trim().TrimStart((char)0xFEFF);
                if (linea == "medir:1") midiendo = true;
                else if (linea == "medir:0") midiendo = false;
                else if (linea == "foco:1") foco = true;
                else if (linea == "foco:0") foco = false;
                else if (linea == "copiar") new Thread(Copiar) { IsBackground = true }.Start();
                else if (linea.StartsWith("seguir:")) { long h; if (long.TryParse(linea.Substring(7), out h)) Interlocked.Exchange(ref siguiendo, h); }
                else Tecla(linea);
            }
            Environment.Exit(0);
        });
        lector.IsBackground = true;
        lector.Start();

        var vigia = new Thread(Vigilar);
        vigia.IsBackground = true;
        vigia.Start();

        var medidor = new Thread(Medir);
        medidor.IsBackground = true;
        medidor.Start();

        int ultimo = -1;
        while (true)
        {
            int estado, valor = 0;
            // 2 = app en pantalla completa, 3 = juego Direct3D, 4 = presentación.
            if (SHQueryUserNotificationState(out estado) == 0 && (estado == 2 || estado == 3 || estado == 4)) valor = estado;
            if (valor != ultimo) { ultimo = valor; Escribir("pantalla:" + valor); }
            Thread.Sleep(2000);
        }
    }

    // ---------- Medición ----------

    // Lee una categoría completa de contadores de una sola vez y calcula los
    // valores con la muestra anterior (los contadores de tasa necesitan dos).
    class Categoria
    {
        readonly PerformanceCounterCategory cat;
        Dictionary<string, CounterSample> previas = new Dictionary<string, CounterSample>();
        public Categoria(string nombre) { cat = new PerformanceCounterCategory(nombre); }

        public Dictionary<string, float> Leer(string contador, Dictionary<string, float> crudos, string contadorCrudo)
        {
            var res = new Dictionary<string, float>();
            InstanceDataCollectionCollection datos;
            try { datos = cat.ReadCategory(); } catch { return res; }
            var col = datos[contador];
            if (col == null) return res;
            var nuevas = new Dictionary<string, CounterSample>();
            foreach (InstanceData d in col.Values)
            {
                nuevas[d.InstanceName] = d.Sample;
                CounterSample antes;
                if (previas.TryGetValue(d.InstanceName, out antes))
                {
                    try { res[d.InstanceName] = CounterSample.Calculate(antes, d.Sample); } catch { }
                }
            }
            previas = nuevas;
            if (crudos != null && contadorCrudo != null)
            {
                var c2 = datos[contadorCrudo];
                if (c2 != null) foreach (InstanceData d in c2.Values) crudos[d.InstanceName] = d.RawValue;
            }
            return res;
        }
    }

    static void Medir()
    {
        PerformanceCounter cpu = null;
        Categoria discos = null, red = null, gpu = null;
        while (true)
        {
            if (!midiendo) { Thread.Sleep(500); continue; }
            try
            {
                if (cpu == null)
                {
                    // "% de uso del procesador", igual que el Administrador de tareas.
                    try { cpu = new PerformanceCounter("Processor Information", "% Processor Utility", "_Total"); cpu.NextValue(); }
                    catch { cpu = new PerformanceCounter("Processor", "% Processor Time", "_Total"); cpu.NextValue(); }
                    discos = new Categoria("PhysicalDisk");
                    red = new Categoria("Network Interface");
                    try { gpu = new Categoria("GPU Engine"); } catch { gpu = null; }
                }

                float vCpu = Math.Min(100f, cpu.NextValue());

                var mem = new EstadoMemoria();
                float vMem = GlobalMemoryStatusEx(mem) ? mem.dwMemoryLoad : 0;

                // Disco: el más ocupado según su tiempo de actividad. (No se usa
                // "% Idle Time": algunos discos dejan siempre una operación en
                // espera y ese contador marca ~100 % aunque estén casi sin uso.)
                float vDisco = 0;
                foreach (var kv in discos.Leer("% Disk Time", null, null))
                    if (kv.Key != "_Total") vDisco = Math.Max(vDisco, Math.Min(100f, kv.Value));

                // Red: la interfaz más ocupada (bits por segundo / ancho de banda).
                float vRed = 0;
                var anchos = new Dictionary<string, float>();
                foreach (var kv in red.Leer("Bytes Total/sec", anchos, "Current Bandwidth"))
                {
                    float ancho;
                    if (anchos.TryGetValue(kv.Key, out ancho) && ancho > 0) vRed = Math.Max(vRed, kv.Value * 8f / ancho * 100f);
                }

                // GPU: se suma el uso de todos los procesos por motor (3D, video…)
                // y se toma el mayor, como hace el Administrador de tareas.
                float vGpu = 0;
                if (gpu != null)
                {
                    var porMotor = new Dictionary<string, float>();
                    foreach (var kv in gpu.Leer("Utilization Percentage", null, null))
                    {
                        int i = kv.Key.IndexOf("_luid_");
                        string motor = i >= 0 ? kv.Key.Substring(i) : kv.Key;
                        float v;
                        porMotor.TryGetValue(motor, out v);
                        porMotor[motor] = v + kv.Value;
                    }
                    foreach (var v in porMotor.Values) vGpu = Math.Max(vGpu, v);
                }

                Escribir(string.Format(CultureInfo.InvariantCulture, "medidas:{0:0.0};{1:0};{2:0.0};{3:0.0};{4:0.0}",
                    vCpu, vMem, Math.Min(100f, vDisco), Math.Min(100f, vRed), Math.Min(100f, vGpu)));
                Escribir("temps:" + LeerTemperaturas());
            }
            catch { }
            Thread.Sleep(2000);
        }
    }

    // ---------- Temperaturas ----------
    // Solo las que Windows deja leer sin administrador ni drivers extra:
    // - Tarjetas NVIDIA, con la biblioteca nvml.dll que trae su driver.
    // - "Zonas térmicas" ACPI de la placa, si el equipo las expone.
    // (La temperatura real del procesador necesita un driver de bajo nivel con
    // permisos de administrador, que no se usa.)

    [DllImport("nvml.dll", EntryPoint = "nvmlInit_v2")] static extern int nvmlInit();
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetCount_v2")] static extern int nvmlDeviceGetCount(out uint n);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetHandleByIndex_v2")] static extern int nvmlDeviceGetHandleByIndex(uint i, out IntPtr h);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetTemperature")] static extern int nvmlDeviceGetTemperature(IntPtr h, int sensor, out uint t);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetName")] static extern int nvmlDeviceGetName(IntPtr h, System.Text.StringBuilder nombre, uint largo);

    static int estadoNvml = 0; // 0 sin probar, 1 disponible, -1 no hay
    static readonly List<KeyValuePair<string, IntPtr>> gpusNvidia = new List<KeyValuePair<string, IntPtr>>();
    static Categoria zonas = null;
    static bool zonasProbadas = false;

    static string LeerTemperaturas()
    {
        var partes = new List<string>();
        if (estadoNvml == 0)
        {
            estadoNvml = -1;
            try
            {
                uint n;
                if (nvmlInit() == 0 && nvmlDeviceGetCount(out n) == 0)
                {
                    for (uint i = 0; i < n; i++)
                    {
                        IntPtr h;
                        if (nvmlDeviceGetHandleByIndex(i, out h) != 0) continue;
                        var nombre = new System.Text.StringBuilder(96);
                        nvmlDeviceGetName(h, nombre, 96);
                        gpusNvidia.Add(new KeyValuePair<string, IntPtr>(n > 1 ? "GPU " + (i + 1) : "GPU", h));
                    }
                    if (gpusNvidia.Count > 0) estadoNvml = 1;
                }
            }
            catch { estadoNvml = -1; } // sin tarjeta NVIDIA o sin su driver
        }
        if (estadoNvml == 1)
        {
            foreach (var g in gpusNvidia)
            {
                uint t;
                try { if (nvmlDeviceGetTemperature(g.Value, 0, out t) == 0 && t > 0 && t < 130) partes.Add(g.Key + "=" + t); } catch { }
            }
        }
        if (!zonasProbadas)
        {
            zonasProbadas = true;
            try { if (PerformanceCounterCategory.Exists("Thermal Zone Information")) zonas = new Categoria("Thermal Zone Information"); } catch { zonas = null; }
        }
        if (zonas != null)
        {
            // La temperatura de las zonas viene en kelvin (valor crudo).
            var crudos = new Dictionary<string, float>();
            zonas.Leer("Temperature", crudos, "Temperature");
            int k = 0;
            foreach (var kv in crudos)
            {
                float c = kv.Value - 273.15f;
                if (c > 0 && c < 130) partes.Add((crudos.Count > 1 ? "Placa " + (++k) : "Placa") + "=" + Math.Round(c));
            }
        }
        return string.Join(";", partes.ToArray());
    }

    // ---------- Ventanas ----------

    // Rectángulo visible (sin la sombra invisible de Windows 10/11).
    static string Rect(IntPtr h)
    {
        RECT r;
        if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0 && !GetWindowRect(h, out r)) return "0,0,0,0";
        return r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom;
    }

    static void Vigilar()
    {
        string ultimaVentana = "", ultimoRect = "";
        long ultimoSeguido = 0;
        while (true)
        {
            try
            {
                if (foco)
                {
                    IntPtr h = GetForegroundWindow();
                    if (h != IntPtr.Zero)
                    {
                        var titulo = new System.Text.StringBuilder(300);
                        GetWindowText(h, titulo, 300);
                        uint pid; GetWindowThreadProcessId(h, out pid);
                        string programa = "";
                        try { programa = Process.GetProcessById((int)pid).ProcessName; } catch { }
                        string linea = "ventana:" + h.ToInt64() + "|" + programa + "|" + Rect(h) + "|" + (IsZoomed(h) ? 1 : 0) + "|" + titulo.ToString().Replace('\n', ' ');
                        if (linea != ultimaVentana) { ultimaVentana = linea; Escribir(linea); }
                    }
                }
                else ultimaVentana = "";

                long s = Interlocked.Read(ref siguiendo);
                if (s != ultimoSeguido) { ultimoSeguido = s; ultimoRect = ""; }
                if (s != 0)
                {
                    IntPtr h = new IntPtr(s);
                    string estado = !IsWindow(h) || !IsWindowVisible(h) ? "cerrada" : IsIconic(h) ? "min" : IsZoomed(h) ? "max" : "ok";
                    string linea = "rect:" + s + "|" + (estado == "cerrada" ? "0,0,0,0" : Rect(h)) + "|" + estado;
                    if (linea != ultimoRect) { ultimoRect = linea; Escribir(linea); }
                    if (estado == "cerrada") Interlocked.CompareExchange(ref siguiendo, 0, s);
                }
            }
            catch { }
            Thread.Sleep(siguiendo != 0 ? 250 : 1000);
        }
    }

    // Copia la selección del programa activo: espera a que sueltes las teclas
    // del atajo (si no, saldría Ctrl+Shift+C) y pulsa Ctrl+C.
    static void Copiar()
    {
        var limite = DateTime.Now.AddMilliseconds(1500);
        while (DateTime.Now < limite && ((GetAsyncKeyState(0x10) & 0x8000) != 0 || (GetAsyncKeyState(0x11) & 0x8000) != 0 || (GetAsyncKeyState(0x12) & 0x8000) != 0 || (GetAsyncKeyState(0x5B) & 0x8000) != 0))
            Thread.Sleep(20);
        keybd_event(0x11, 0, 0, UIntPtr.Zero);  // Ctrl abajo
        keybd_event(0x43, 0, 0, UIntPtr.Zero);  // C abajo
        keybd_event(0x43, 0, 2, UIntPtr.Zero);  // C arriba
        keybd_event(0x11, 0, 2, UIntPtr.Zero);  // Ctrl arriba
        Thread.Sleep(120);
        Escribir("copiado");
    }

    // ---------- Teclas multimedia ----------

    static void Tecla(string comando)
    {
        byte vk;
        switch (comando)
        {
            case "play": vk = 0xB3; break;
            case "siguiente": vk = 0xB0; break;
            case "anterior": vk = 0xB1; break;
            case "detener": vk = 0xB2; break;
            case "subir": vk = 0xAF; break;
            case "bajar": vk = 0xAE; break;
            case "silenciar": vk = 0xAD; break;
            default: return;
        }
        keybd_event(vk, 0, 1, UIntPtr.Zero);     // tecla extendida, abajo
        keybd_event(vk, 0, 1 | 2, UIntPtr.Zero); // tecla extendida, arriba
    }
}
