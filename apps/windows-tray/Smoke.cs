using System;
using System.IO;
using System.Diagnostics;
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

    private static void Capture(string file)
    {
        var frame = new RenderTargetBitmap((int)window.ActualWidth, (int)window.ActualHeight,
            96, 96, System.Windows.Media.PixelFormats.Pbgra32);
        var encoder = new PngBitmapEncoder();

        frame.Render(window);
        encoder.Frames.Add(BitmapFrame.Create(frame));
        using (var output = File.Open(file, FileMode.CreateNew))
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
        var across = Control<Button>("AcrossDays");
        var day = Control<DatePicker>("Day");
        var timer = Stopwatch.StartNew();
        var today = DateTime.Today;
        object initial;
        var pending = Control<CheckBox>("Pending");
        var session = (Forms.ToolStripMenuItem)menu[5];
        var preference = Path.GetFullPath("../local/Itwill/Schedule/session-start.off");

        Check(Environment.GetEnvironmentVariable("LOCALAPPDATA") == Path.GetFullPath("../local"), "Isolated profile required");
        session.PerformClick();
        Check(!session.Checked && File.Exists(preference), "Turn automatic startup off");
        session.PerformClick();
        Check(session.Checked && !File.Exists(preference), "Turn automatic startup on");
        await Wait();
        initial = Field<object>("snapshot");
        Console.WriteLine("Initial read: " + timer.ElapsedMilliseconds + " ms");
        Check(icon.Visible && list.Items.Count == 3 && spaces.Items.Count == 2,
            "Tray, day or spaces " + Control<TextBlock>("Empty").Text);
        Check(body.Text.Contains("合成"), "Detail");
        await Task.Delay(200);
        Capture("synthetic.png");
        Environment.SetEnvironmentVariable("SCHEDULE_GIT_URL", "invalid");
        pending.IsChecked = true;
        pending.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 2, "Pending filter");
        pending.IsChecked = false;
        pending.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        groups.SelectedIndex = 1;
        Check(list.Items.Count == 1, "Day timeline filter");
        across.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 3 && Control<TextBlock>("TitleText").Text == "提前完成", "Cross-day order");
        Check(Control<TextBlock>("Heading").Text.Contains("春季发布"), "Timeline heading");
        pending.IsChecked = true;
        pending.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 2 && Control<TextBlock>("TitleText").Text == "核对演示流程", "Completed filter");
        pending.IsChecked = false;
        pending.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        await Task.Delay(200);
        Capture("timeline.png");
        across.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 1, "Return to day");
        groups.SelectedIndex = 0;
        across.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 3, "All bound timelines only");
        timer.Restart();
        for (int offset = 1; offset <= 20; offset++)
        {
            day.SelectedDate = today.AddDays(-offset);
            Check(list.Items.Count == (offset == 1 ? 39 : 40) && !Field<bool>("loading"), "Local date switch");
        }
        Console.WriteLine("20 date switches: " + timer.ElapsedMilliseconds + " ms");
        day.SelectedDate = today;
        next.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        await Wait();
        Check(list.Items.Count == 1 && body.Text.Contains("跨日"), "Day navigation");
        menu[1].PerformClick();
        await Wait();
        Check(list.Items.Count == 3, "Today");
        groups.SelectedIndex = 1;
        across.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        spaces.SelectedIndex = 1;
        Check(list.Items.Count == 1 && body.Text.Contains("空间二") && groups.SelectedIndex == 0, "Space change");
        Check(!Field<bool>("loading") && initial == Field<object>("snapshot"), "Reused local snapshot");
        groups.SelectedIndex = 1;
        across.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 1 && body.Text.Contains("空间二"), "Isolated timeline");
        window.Close();
        Check(!window.IsVisible && icon.Visible, "Tray hide");
        menu[0].PerformClick();
        Check(window.IsVisible, "Tray reopen");
        menu[2].PerformClick();
        await Wait();
        Check(Control<TextBlock>("Status").Text.Contains("失败") && list.Items.Count == 1, "Stale indicator");
        Environment.SetEnvironmentVariable("SCHEDULE_GIT_URL", Path.GetFullPath("../updated.git"));
        menu[2].PerformClick();
        spaces.SelectedIndex = 0;
        groups.SelectedIndex = 1;
        day.SelectedDate = today.AddDays(1);
        await Wait();
        Check(initial != Field<object>("snapshot") && list.Items.Count == 1, "Refresh uses current day and space");
        day.SelectedDate = today;
        Check(groups.SelectedIndex == 1 && list.Items.Count == 2, "Fresh records");
        across.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Check(list.Items.Count == 4, "Fresh cross-day records");
        menu[2].PerformClick();
        menu[3].PerformClick();
        await Wait();
        Check(Field<object>("snapshot") == null && list.Items.Count == 0, "Settings invalidate in-flight read");
        menu[2].PerformClick();
        await Wait();
        Check(list.Items.Count == 4 && groups.SelectedIndex == 0, "Reload after settings");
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
