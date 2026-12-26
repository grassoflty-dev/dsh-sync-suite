using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Text;
using System.Web.Script.Serialization;

namespace Agenda
{
    internal sealed class Choice
    {
        public string id { get; set; }
        public string name { get; set; }
    }

    internal sealed class Space
    {
        public string id { get; set; }
        public string name { get; set; }
        public Choice[] timelines { get; set; }
        public Entry[] records { get; set; }

        // 读取时只解析一次空间内的时间线名称，切换日期时复用。
        public void ResolveTimelines()
        {
            var names = timelines.ToDictionary(group => group.id, group => group.name);

            foreach (var entry in records)
            {
                string name;

                if (!String.IsNullOrEmpty(entry.timelineId) && names.TryGetValue(entry.timelineId, out name))
                {
                    entry.Timeline = name;
                }
            }
        }
    }

    internal sealed class Entry
    {
        public string title { get; set; }
        public string body { get; set; }
        public string author { get; set; }
        public string date { get; set; }
        public string dueDate { get; set; }
        public string completedDate { get; set; }
        public string timelineId { get; set; }
        public bool done { get; set; }
        public bool hasMedia { get; set; }
        public string Timeline { get; set; }
        public string TimelineLabel
        {
            get
            {
                return Timeline ?? (String.IsNullOrEmpty(timelineId) ? "" : "时间线不可用");
            }
        }
        public string Context { get; set; }
        public string Status { get; set; }
        public string Tone { get; set; }
        public string DisplayTitle
        {
            get
            {
                return String.IsNullOrWhiteSpace(title) ? (hasMedia ? "手写或图片事项" : "未命名事项") : title;
            }
        }
        public string Deadline
        {
            get
            {
                return String.IsNullOrEmpty(dueDate) ? "" : dueDate + " 截止";
            }
        }
        public string Spoken
        {
            get
            {
                return String.Join("  ", DisplayTitle, Status, date, TimelineLabel, Deadline);
            }
        }

        // 开始日始终可见，后续日期只显示到截止日或提前完成日，包含最后一天。
        public bool ShownOn(string day)
        {

            return date == day || (String.CompareOrdinal(date, day) < 0 &&
                String.CompareOrdinal(day, dueDate) <= 0 &&
                (String.IsNullOrEmpty(completedDate) || String.CompareOrdinal(day, completedDate) <= 0));
        }

        public void Describe(string today, bool acrossDays)
        {
            bool overdue = !String.IsNullOrEmpty(dueDate) && String.CompareOrdinal(dueDate, today) < 0;

            Context = acrossDays ? date : TimelineLabel;
            Status = done ? "已完成" : overdue ? "已逾期" : dueDate == today ? "今天截止" : "待办";
            Tone = done ? "#087349" : overdue ? "#B52347" : dueDate == today ? "#A64204" : "#214FBA";
        }
    }

    internal sealed class Snapshot
    {
        public string error { get; set; }
        public Space[] spaces { get; set; }
    }

    internal static class Reader
    {
        private static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
        private static readonly string Plugin = File.Exists(Path.Combine(Root, "read-day.mjs")) ?
            Root : Path.Combine(Root, "packages", "codex-schedule");

        private static string FindTool(string name)
        {
            string paths = Environment.GetEnvironmentVariable("PATH") ?? "";

            foreach (var folder in paths.Split(';'))
            {
                string path = folder.Trim().Trim('"');

                if (Path.IsPathRooted(path) && File.Exists(Path.Combine(path, name)))
                {
                    return Path.Combine(path, name);
                }
            }

            return null;
        }

        public static void Settings()
        {
            var shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            var info = new ProcessStartInfo(shell, "-NoProfile -STA -ExecutionPolicy Bypass -File settings.ps1")
            {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Plugin
            };

            Process.Start(info).Dispose();
        }

        // 只启动包内只读适配器。仓库地址、凭据和日程不经过命令行、日志或临时结果文件。
        public static Snapshot Read()
        {
            string node = FindTool("node.exe");
            var json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };

            if (node == null || FindTool("git.exe") == null)
            {
                return new Snapshot { error = "请安装 Node.js 22+ 和 Git，加入 PATH 后从托盘退出并重新打开。" };
            }
            if (!File.Exists(Path.Combine(Plugin, "read-day.mjs")))
            {
                return new Snapshot { error = "日程组件缺失，请完整解压 Windows 发行包。" };
            }
            using (var child = new Process())
            {
                Task<string> output;
                Snapshot snapshot;

                child.StartInfo = new ProcessStartInfo(node, "read-day.mjs")
                {
                    WorkingDirectory = Plugin, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true,
                    RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8
                };
                child.Start();
                child.BeginErrorReadLine();
                child.StandardInput.WriteLine(json.Serialize(new { snapshot = true }));
                child.StandardInput.Close();
                output = child.StandardOutput.ReadToEndAsync();

                if (!child.WaitForExit(80000))
                {
                    child.Kill();

                    return new Snapshot { error = "读取超时，请稍后刷新。" };
                }
                if (child.ExitCode != 0)
                {
                    return new Snapshot { error = "日程组件启动失败，请检查 Node.js 22+ 和安装目录。" };
                }

                snapshot = json.Deserialize<Snapshot>(output.GetAwaiter().GetResult());
                if (snapshot != null && snapshot.spaces != null)
                {
                    foreach (var space in snapshot.spaces)
                    {
                        space.ResolveTimelines();
                    }
                }

                return snapshot;
            }
        }
    }
}
