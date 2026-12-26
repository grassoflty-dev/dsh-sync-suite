using System;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

namespace Agenda
{
    internal sealed class Program : IDisposable
    {
        private const string DefaultSpace = "00000000000000000000000000000000";
        private readonly Window window;
        private readonly Forms.NotifyIcon icon;
        private readonly Forms.ContextMenuStrip menu;
        private readonly DispatcherTimer watch = new DispatcherTimer();
        private readonly DatePicker day;
        private readonly ComboBox spaces;
        private readonly ComboBox timelines;
        private readonly ListBox list;
        private readonly CheckBox pending;
        private Snapshot snapshot;
        private bool acrossDays;
        private bool binding;
        private bool closing;
        private bool loading;
        private bool refreshRequested;
        private int settingsVersion;
        private DateTime reference = DateTime.Today;
        private string lastRead;

        [STAThread]
        private static void Main(string[] args)
        {
            bool request = args.Length == 1 && args[0] == "--tray";
            bool quiet = request || (args.Length == 1 && args[0] == "--resident");
            bool exit = args.Length == 1 && args[0] == "--exit";
            bool created;
            Application app;

            if (quiet && (!TraySession.Enabled || !TraySession.Interactive))
            {

                return;
            }
            if (request || (args.Length == 1 && args[0] == "--open"))
            {
                try
                {
                    TraySession.Shortcut(false);
                }
                catch (Exception)
                {

                }
            }
            if (request)
            {
                try
                {
                    TraySession.RequestResident();
                }
                catch (Exception)
                {

                    return;
                }

                return;
            }
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset,
                TraySession.Signal + ".Show", out created))
            using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, TraySession.Signal + ".Exit"))
            {
                if (exit || !created)
                {
                    if (exit && !created)
                    {
                        quit.Set();
                    }
                    else if (!quiet && !created)
                    {
                        show.Set();
                    }

                    return;
                }
                app = new Application();

                try
                {
                    using (var agenda = new Program(show))
                    {
                        agenda.watch.Tick += (sender, args2) =>
                        {
                            if (quit.WaitOne(0))
                            {
                                agenda.Exit();
                            }
                        };
                        app.MainWindow = agenda.window;
                        if (!quiet)
                        {
                            agenda.Reveal();
                        }
                        app.Run();
                    }
                }
                catch (Exception)
                {
                    if (!quiet)
                    {
                        MessageBox.Show("启动失败，请检查日程插件与 .NET Framework 4.8。", "日程");
                    }
                }
            }
        }

        private T Get<T>(string name) where T : FrameworkElement
        {
            return (T)window.FindName(name);
        }

        private void Action(string name, Action action)
        {
            Get<Button>(name).Click += (sender, args) => action();
        }

        private Program(EventWaitHandle show)
        {
            var assembly = Assembly.GetExecutingAssembly();
            var autoStart = new Forms.ToolStripMenuItem("随 Codex 本机会话启动");
            var trayImage = System.Drawing.Icon.ExtractAssociatedIcon(assembly.Location);

            using (var file = assembly.GetManifestResourceStream("Agenda.xaml"))
            {
                window = (Window)XamlReader.Load(file);
            }
            day = Get<DatePicker>("Day");
            spaces = Get<ComboBox>("Spaces");
            timelines = Get<ComboBox>("Timelines");
            list = Get<ListBox>("Records");
            pending = Get<CheckBox>("Pending");
            menu = new Forms.ContextMenuStrip();
            menu.Items.Add("打开日程", null, (sender, args) => Reveal());
            menu.Items.Add("今天", null, (sender, args) =>
            {
                Reveal();
                Today();
            });
            menu.Items.Add("刷新", null, (sender, args) =>
            {
                Reveal();
                Refresh();
            });
            menu.Items.Add("设置", null, (sender, args) => OpenSettings());
            menu.Items.Add(new Forms.ToolStripSeparator());
            autoStart.Checked = TraySession.Enabled;
            autoStart.Click += (sender, args) =>
            {
                try
                {
                    TraySession.SetEnabled(!autoStart.Checked);
                    autoStart.Checked = TraySession.Enabled;
                }
                catch (Exception)
                {
                    MessageBox.Show("无法保存启动偏好，请检查本机用户目录权限。", "日程");
                }
            };
            menu.Items.Add(autoStart);
            menu.Items.Add("移除开始菜单快捷方式", null, (sender, args) =>
            {
                try
                {
                    TraySession.Shortcut(true);
                }
                catch (Exception)
                {
                    MessageBox.Show("无法移除快捷方式，请检查本机用户目录权限。", "日程");
                }
            });
            menu.Items.Add("退出", null, (sender, args) => Exit());
            icon = new Forms.NotifyIcon
            {
                Text = "日程", Icon = trayImage, ContextMenuStrip = menu, Visible = true
            };
            icon.MouseClick += (sender, args) =>
            {
                if (args.Button == Forms.MouseButtons.Left)
                {
                    Reveal();
                }
            };
            day.SelectedDate = reference;
            day.SelectedDateChanged += (sender, args) =>
            {
                if (day.SelectedDate == null)
                {
                    day.SelectedDate = reference;

                    return;
                }
                acrossDays = false;
                Filter();
            };
            spaces.SelectionChanged += (sender, args) =>
            {
                if (!binding)
                {
                    acrossDays = false;
                    SelectTimeline("");
                }
            };
            timelines.SelectionChanged += (sender, args) => Filter();
            pending.Click += (sender, args) => Filter();
            list.SelectionChanged += (sender, args) => ShowDetails();
            Action("AcrossDays", () =>
            {
                acrossDays = !acrossDays;
                Filter();
            });
            Action("Today", Today);
            Action("Previous", () => Shift(-1));
            Action("Next", () => Shift(1));
            Action("Refresh", Refresh);
            Action("Settings", OpenSettings);
            window.Loaded += (sender, args) =>
            {
                UpdateHeading();
                Refresh();
            };
            window.KeyDown += (sender, args) =>
            {
                if (args.Key == Key.F5)
                {
                    Refresh();
                }
                if (args.Key == Key.Escape)
                {
                    window.Hide();
                }
            };
            window.Closing += (sender, args) =>
            {
                if (!closing)
                {
                    args.Cancel = true;
                    window.Hide();
                }
            };
            Application.Current.SessionEnding += (sender, args) => closing = true;
            watch.Interval = TimeSpan.FromMilliseconds(400);
            watch.Tick += (sender, args) =>
            {
                if (show.WaitOne(0))
                {
                    Reveal();
                }
                if (DateTime.Today != reference)
                {
                    reference = DateTime.Today;
                    Filter();
                }
            };
            watch.Start();
        }

        private void Exit()
        {
            closing = true;
            window.Close();
            Application.Current.Shutdown();
        }

        private void Reveal()
        {
            window.Show();
            if (window.WindowState == WindowState.Minimized)
            {
                window.WindowState = WindowState.Normal;
            }
            window.Activate();
        }

        private void OpenSettings()
        {
            try
            {
                Reader.Settings();
                settingsVersion++;
                refreshRequested = false;
                snapshot = null;
                acrossDays = false;
                binding = true;
                spaces.ItemsSource = null;
                timelines.ItemsSource = null;
                binding = false;
                list.ItemsSource = null;
                Get<TextBlock>("Counts").Text = "";
                Get<TextBlock>("Status").Text = "保存设置后，请点刷新。";
                Get<TextBlock>("Empty").Text = "按 F5 重新读取日程";
                ShowDetails();
                Filter();
            }
            catch (Exception)
            {
                MessageBox.Show("无法打开设置，请检查解压目录和 Windows PowerShell。", "日程");
            }
        }

        private void Today()
        {
            if (day.SelectedDate == DateTime.Today)
            {
                acrossDays = false;
                Filter();
            }
            else
            {
                day.SelectedDate = DateTime.Today;
            }
        }

        private void Shift(int offset)
        {
            var value = day.SelectedDate ?? reference;

            if ((value > DateTime.MinValue || offset > 0) && (value < DateTime.MaxValue.Date || offset < 0))
            {
                day.SelectedDate = value.AddDays(offset);
            }
        }

        private static string DateKey(DateTime date)
        {
            return date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        }

        private void UpdateHeading()
        {
            var date = day.SelectedDate ?? reference;
            string prefix = date == reference ? "今天  " : "日程  ";
            var group = timelines.SelectedItem as Choice;
            var toggle = Get<Button>("AcrossDays");

            toggle.IsEnabled = snapshot != null;
            toggle.Content = acrossDays ? "返回当天" : "跨日查看";
            Get<TextBlock>("Heading").Text = acrossDays && group != null ? "跨日  " + group.name :
                prefix + date.ToString("M月d日 ddd", CultureInfo.GetCultureInfo("zh-CN"));
        }

        // 仅刷新时读取仓库，合并连续刷新请求。设置更改后丢弃旧配置的在途结果。
        private async void Refresh()
        {
            refreshRequested = true;
            if (loading)
            {

                return;
            }
            loading = true;
            while (refreshRequested && !closing)
            {
                int version = settingsVersion;
                var status = Get<TextBlock>("Status");
                Snapshot next;

                refreshRequested = false;
                status.Text = "正在读取私有日程…";
                if (snapshot == null)
                {
                    Get<TextBlock>("Empty").Text = "正在读取…";
                }
                try
                {
                    next = await Task.Run(() => Reader.Read());
                }
                catch (Exception)
                {
                    next = new Snapshot { error = "读取失败，请检查设置与 Node.js 版本。" };
                }
                if (closing || settingsVersion != version || refreshRequested)
                {
                    continue;
                }
                if (next == null || next.spaces == null || next.spaces.Length == 0 ||
                    next.spaces.Any(item => item == null || item.records == null || item.timelines == null))
                {
                    string error = next == null ? null : next.error;

                    status.Text = snapshot == null ? "读取失败" : "上次读取 " + lastRead + "，刷新失败";
                    if (snapshot == null)
                    {
                        Get<TextBlock>("Empty").Text = error ?? "无法读取日程。";
                    }
                    else
                    {
                        status.Text += "  " + error;
                    }
                }
                else
                {
                    string space = spaces.SelectedValue as string ?? DefaultSpace;
                    string group = timelines.SelectedValue as string ?? "";

                    binding = true;
                    snapshot = next;
                    spaces.ItemsSource = next.spaces;
                    spaces.SelectedValue = space;
                    if (spaces.SelectedItem == null)
                    {
                        spaces.SelectedIndex = 0;
                        group = "";
                        acrossDays = false;
                    }
                    SelectTimeline(group);
                    lastRead = DateTime.Now.ToString("HH:mm:ss");
                    status.Text = "已读取  " + lastRead + "    ·    F5 刷新";
                }
            }
            loading = false;
        }

        private void SelectTimeline(string group)
        {
            var space = spaces.SelectedItem as Space;
            var all = new Choice { id = "", name = "全部时间线" };

            binding = true;
            timelines.ItemsSource = new[] { all }.Concat(space.timelines).ToArray();
            timelines.SelectedValue = group;
            if (timelines.SelectedItem == null)
            {
                timelines.SelectedIndex = 0;
                acrossDays = false;
            }
            binding = false;
            Filter();
        }

        private void Filter()
        {
            var space = spaces.SelectedItem as Space;
            string group = timelines.SelectedValue as string;
            string date = DateKey(day.SelectedDate ?? reference);
            string today = DateKey(reference);
            Entry[] rows;

            if (binding)
            {

                return;
            }
            UpdateHeading();
            if (space == null)
            {

                return;
            }
            rows = space.records.Where(item => (pending.IsChecked != true || !item.done) &&
                (String.IsNullOrEmpty(group) || group == item.timelineId) &&
                (acrossDays ? item.Timeline != null : item.ShownOn(date)))
                .ToArray();
            foreach (var item in rows)
            {
                item.Describe(today, acrossDays);
            }
            Get<TextBlock>("Counts").Text = String.Format("{0} 项   ·   待办 {1}   ·   已完成 {2}",
                rows.Length, rows.Count(item => !item.done), rows.Count(item => item.done));
            list.ItemsSource = rows;
            list.SelectedIndex = rows.Length == 0 ? -1 : 0;
            Get<TextBlock>("Empty").Text = rows.Length == 0 ? "当前范围暂无事项" : "";
            ShowDetails();
        }

        private void ShowDetails()
        {
            var item = list.SelectedItem as Entry;
            var meta = item == null ? "" : String.Join("    ·    ", new[] { item.Status, item.date + " 开始",
                item.Deadline, item.TimelineLabel, item.author, item.hasMedia ? "含附件，请在平板查看" : "" }
                .Where(value => !String.IsNullOrEmpty(value)));

            Get<TextBlock>("TitleText").Text = item == null ? "事项详情" : item.DisplayTitle;
            Get<TextBlock>("Meta").Text = meta;
            Get<TextBox>("Body").Text = item == null ? "" : String.IsNullOrWhiteSpace(item.body) ? "暂无正文" : item.body;
            Get<TextBox>("Body").ScrollToHome();
        }

        public void Dispose()
        {
            var image = icon.Icon;

            watch.Stop();
            icon.Visible = false;
            icon.Dispose();
            if (image != null)
            {
                image.Dispose();
            }
            menu.Dispose();
        }
    }
}
