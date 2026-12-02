// Ayudante nativo del asistente (muy ligero).
// - Avisa por la salida estándar cuando hay una app en pantalla completa
//   (juego, video, presentación): "pantalla:<estado>" (0 = normal).
// - Recibe por la entrada estándar teclas multimedia: play, siguiente,
//   anterior, detener, subir, bajar, silenciar.
// - Con "medir:1" envía cada 2 s el uso de la PC con los mismos contadores
//   que el Administrador de tareas: "medidas:cpu;memoria;disco;red;gpu".
//   "medir:0" lo detiene: no mide nada si nadie lo está viendo.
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

    [StructLayout(LayoutKind.Sequential)]
    class EstadoMemoria
    {
        public uint dwLength = (uint)Marshal.SizeOf(typeof(EstadoMemoria));
        public uint dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx([In, Out] EstadoMemoria m);

    static volatile bool midiendo = false;
    static readonly object candado = new object();

    static void Escribir(string linea)
    {
        lock (candado) { Console.WriteLine(linea); Console.Out.Flush(); }
    }

    static void Main()
    {
        var lector = new Thread(() =>
        {
            string linea;
            while ((linea = Console.ReadLine()) != null)
            {
                linea = linea.Trim().TrimStart((char)0xFEFF);
                if (linea == "medir:1") midiendo = true;
                else if (linea == "medir:0") midiendo = false;
                else Tecla(linea);
            }
            Environment.Exit(0);
        });
        lector.IsBackground = true;
        lector.Start();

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
            }
            catch { }
            Thread.Sleep(2000);
        }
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
