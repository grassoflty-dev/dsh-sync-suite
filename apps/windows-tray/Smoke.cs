using System;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using Forms = System.Windows.Forms;

internal static class Smoke
{
    private static readonly BindingFlags Flags = BindingFlags.NonPublic | BindingFlags.Instance;
    private static Window window;
    private static object agenda;

    private static T Field<T>(string name)
    {
        return (T)agenda.GetType().GetField(name, Flags).GetValue(agenda);
    }

    private static T Control<T>(string name)
    {
        return (T)window.FindName(name);
    }

    private static void Check(bool ok, string message)
    {
        if (!ok)
        {
            throw new InvalidOperationException(message);
        }
    }

    private static async Task Wait()
    {
        var deadline = DateTime.Now.AddSeconds(40);

        await Task.Delay(100);
        while (Field<bool>("loading") && DateTime.Now < deadline)
        {
            await Task.Delay(100);
        }
        Check(!Field<bool>("loading"), "Read timeout");
    }

    private static void Capture()
    {
        var frame = new RenderTargetBitmap((int)window.ActualWidth, (int)window.ActualHeight,
            96, 96, System.Windows.Media.PixelFormats.Pbgra32);
        var encoder = new PngBitmapEncoder();

        frame.Render(window);
        encoder.Frames.Add(BitmapFrame.Create(frame));
        using (var output = File.Open("synthetic.png", FileMode.CreateNew))
        {
            encoder.Save(output);
        }
    }

    private static async Task Test()
    {
        var list = Control<ListBox>("Records");
        var spaces = Control<ComboBox>("Spaces");
        var groups = Control<ComboBox>("Timelines");
        var body = Control<TextBox>("Body");
        var icon = Field<Forms.NotifyIcon>("icon");
        var menu = icon.ContextMenuStrip.Items;
        var next = Control<Button>("Next");
        var pending = Control<CheckBox>("Pending");
        var session = (Forms.ToolStripMenuItem)menu[5];
        var preference = Path.GetFullPath("../local/Itwill/Schedule/session-start.off");

        Check(Environment.GetEnvironmentVariable("LOCALAPPDATA") == Path.GetFullPath("../local"), "Isolated profile required");
        session.PerformClick();
        Check(!session.Checked && File.Exists(preference), "Turn automatic startup off");
        session.PerformClick();
        Check(session.Checked && !File.Exists(preference), "Turn automatic startup on");
        await Wait();
        Check(icon.Visible && list.Items.Count == 3 && spaces.Items.Count == 2,
            "Tray, day or spaces " + Control<TextBlock>("Empty").Text);
        Check(body.Text.Contains("合成"), "Detail");
        await Task.Delay(200);
        Capture();
        pending.IsChecked = true;
        pending.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 2, "Pending filter");
        pending.IsChecked = false;
        pending.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        groups.SelectedIndex = 1;
        Check(list.Items.Count == 1, "Timeline");
        groups.SelectedIndex = 0;
        next.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        await Wait();
        Check(list.Items.Count == 1 && body.Text.Contains("跨日"), "Day navigation");
        menu[1].PerformClick();
        await Wait();
        Check(list.Items.Count == 3, "Today");
        spaces.SelectedIndex = 1;
        await Wait();
        Check(list.Items.Count == 1 && body.Text.Contains("空间二"), "Space change");
        window.Close();
        Check(!window.IsVisible && icon.Visible, "Tray hide");
        menu[0].PerformClick();
        Check(window.IsVisible, "Tray reopen");
        Environment.SetEnvironmentVariable("SCHEDULE_GIT_URL", "invalid");
        menu[2].PerformClick();
        await Wait();
        Check(Control<TextBlock>("Status").Text.Contains("失败") && list.Items.Count == 1, "Stale indicator");
        menu[menu.Count - 1].PerformClick();
        Check(!window.IsVisible, "Exit");
    }

    // 只使用测试生成的裸仓库，在屏幕外运行发行包的实际窗口与托盘菜单。
    [STAThread]
    private static int Main()
    {
        try
        {

            return Run();
        }
        catch (Exception issue)
        {
            for (var error = issue; error != null; error = error.InnerException)
            {
                Console.Error.WriteLine(error.GetType().Name + " " + error.Message);
            }

            return 2;
        }
    }

    private static int Run()
    {
        var assembly = Assembly.Load("Schedule");
        var type = assembly.GetType("Agenda.Program");
        var app = new Application();
        string expected = Environment.GetEnvironmentVariable("SCHEDULE_GIT_URL");
        string fixture = Path.GetFullPath("../fixture.git");
        int result = 1;

        Check(fixture == expected, "Isolated fixture required");
        using (var signal = new EventWaitHandle(false, EventResetMode.AutoReset))
        {
            agenda = Activator.CreateInstance(type, Flags, null, new object[] { signal }, null);
            using ((IDisposable)agenda)
            {
                window = Field<Window>("window");
                window.WindowStartupLocation = WindowStartupLocation.Manual;
                window.Left = -18000;
                window.Top = -18000;
                window.ShowInTaskbar = false;
                window.ShowActivated = false;
                window.Loaded += async (sender, args) =>
                {
                    try
                    {
                        await Test();
                        result = 0;
                    }
                    catch (Exception problem)
                    {
                        Console.Error.WriteLine(problem);
                        app.Shutdown();
                    }
                };
                app.Run(window);
            }
        }

        return result;
    }
}
