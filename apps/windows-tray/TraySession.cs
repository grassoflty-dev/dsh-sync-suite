using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Principal;
using System.Threading;

namespace Agenda
{
    internal static class TraySession
    {
        private const string Description = "Git 日程 · Codex 本机插件";
        private static readonly string Programs = Path.Combine(
            Environment.GetEnvironmentVariable("APPDATA") ?? "",
            @"Microsoft\Windows\Start Menu\Programs");
        private static readonly string Link = Path.Combine(Programs, "日程 (Codex).lnk");
        private static readonly string Preference = Path.Combine(
            Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? "",
            @"Itwill\Schedule\session-start.off");

        public static string Signal
        {
            get
            {
                using (var identity = WindowsIdentity.GetCurrent())
                {
                    return @"Local\Itwill.Schedule." + identity.User.Value;
                }
            }
        }

        public static bool Enabled
        {
            get
            {
                return !File.Exists(Preference);
            }
        }

        public static bool Interactive
        {
            get
            {
                using (var current = Process.GetCurrentProcess())
                {
                    bool desktop = false;

                    if (!Environment.UserInteractive || current.SessionId == 0)
                    {

                        return false;
                    }
                    foreach (var host in Process.GetProcessesByName("ChatGPT"))
                    {
                        using (host)
                        {
                            try
                            {
                                desktop |= host.SessionId == current.SessionId;
                            }
                            catch (InvalidOperationException)
                            {
                                continue;
                            }
                        }
                    }

                    return desktop;
                }
            }
        }

        // 交由桌面外壳启动，避免 MCP 连接结束时宿主一同回收托盘。
        public static void RequestResident()
        {
            string target = Assembly.GetExecutingAssembly().Location;
            const int Desktop = 8;
            const int RequireDispatch = 1;
            EventWaitHandle running;
            object location = 0;
            object root = 0;
            int handle = 0;
            dynamic shell;
            dynamic desktop;

            if (EventWaitHandle.TryOpenExisting(Signal + ".Show", out running))
            {
                running.Dispose();

                return;
            }
            shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application", true));
            desktop = shell.Windows().FindWindowSW(ref location, ref root,
                Desktop, ref handle, RequireDispatch);
            desktop.Document.Application.ShellExecute(target, "--resident",
                Path.GetDirectoryName(target), "open", 0);
        }

        public static void SetEnabled(bool enabled)
        {
            if (!Path.IsPathRooted(Preference))
            {
                throw new IOException();
            }
            if (enabled)
            {
                File.Delete(Preference);
            }
            else
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Preference));
                File.WriteAllText(Preference, "off");
            }
        }

        // 仅注册当前用户的手动入口，保留同名的用户快捷方式，不创建系统启动项。
        public static void Shortcut(bool remove)
        {
            string target = Assembly.GetExecutingAssembly().Location;
            string dir = Path.GetDirectoryName(target);
            dynamic shell;
            dynamic link;

            if (!Path.IsPathRooted(Programs) || !File.Exists(Path.Combine(dir, ".codex-plugin", "plugin.json")))
            {
                return;
            }
            if (remove && !File.Exists(Link))
            {
                return;
            }
            shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            link = shell.CreateShortcut(Link);
            if (File.Exists(Link) && link.Description != Description)
            {
                return;
            }
            if (remove)
            {
                File.Delete(Link);

                return;
            }
            if (String.Equals((string)link.TargetPath, target, StringComparison.OrdinalIgnoreCase))
            {
                return;
            }
            Directory.CreateDirectory(Programs);
            link.TargetPath = target;
            link.Arguments = "";
            link.WorkingDirectory = dir;
            link.Description = Description;
            link.IconLocation = target + ",0";
            link.Save();
        }
    }
}
