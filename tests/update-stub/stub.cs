// 測試用的主控台替身:收到 --nexus-updated 就回報正常;app.asar 內容是 BAD 就直接結束
using System; using System.IO; using System.Threading;
static class Stub { static int Main(string[] a) {
  string here = AppDomain.CurrentDomain.BaseDirectory, link = null;
  foreach (var s in a) if (s.StartsWith("--nexus-updated=")) link = s.Substring(16);
  if (link == null) return 2;
  File.AppendAllText(Path.Combine(link, "launched.txt"), File.ReadAllText(Path.Combine(here, "resources", "build.json")) + "\n");
  if (File.ReadAllText(Path.Combine(here, "resources", "app.asar")).StartsWith("BAD")) return 3;
  File.WriteAllText(Path.Combine(link, "app-ready.flag"), "true"); Thread.Sleep(400); return 0; } }
