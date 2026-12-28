// Chrome calls a native executable with the extension origin and a binary stdin/stdout frame.
// Build as a Windows GUI program. Never launch a shell or allocate a console.
using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;

internal static class AskDshHost {
    const string Origin = "chrome-extension://aaolngmaabbdffggmiihabclplofakim/";
    static int Main(string[] args) {
        if (args.Length == 0 || args[0] != Origin) return 2;
        string data = Environment.GetEnvironmentVariable("DSH_DESKTOP_DATA_DIR");
        if (String.IsNullOrEmpty(data))
            data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "DSH Desktop");
        string script = Path.Combine(data, "core", "ask-dsh", "native.cjs");
        if (!File.Exists(script) || script.Contains("\"")) return 3;
        var options = new ProcessStartInfo {
            FileName = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "node.exe"),
            Arguments = "\"" + script + "\" " + Origin,
            CreateNoWindow = true, UseShellExecute = false,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
        };
        try {
            using (var input = new BinaryReader(Console.OpenStandardInput()))
            using (var output = Console.OpenStandardOutput()) {
                int size = input.ReadInt32();
                if (size < 1 || size > 9 * 1024 * 1024) return 4;
                byte[] body = input.ReadBytes(size);
                if (body.Length != size) return 5;
                using (var child = Process.Start(options)) {
                    child.BeginErrorReadLine();
                    Task copy = child.StandardOutput.BaseStream.CopyToAsync(output);
                    using (var stdin = child.StandardInput.BaseStream) {
                        stdin.Write(BitConverter.GetBytes(size), 0, 4);
                        stdin.Write(body, 0, body.Length);
                    }
                    if (!child.WaitForExit(100000)) { child.Kill(); return 6; }
                    copy.Wait();
                    output.Flush();
                    return child.ExitCode;
                }
            }
        } catch { return 7; }
    }
}
