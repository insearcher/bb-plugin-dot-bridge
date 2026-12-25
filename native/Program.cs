using System.Drawing.Drawing2D;
using System.Media;
using System.Reflection;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class VoiceWindow : Form
{
    const string Origin = "https://bb-voice.invalid/";
    readonly WebView2 view = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(17, 23, 32) };
    readonly SoundPlayer ring = new(Asset("dot-ring.wav"));
    readonly StreamReader input = new(Console.OpenStandardInput(), Encoding.UTF8);
    readonly StreamWriter output = new(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    bool answered;
    bool demo;
    bool initialized;
    bool stopping;

    static Stream Asset(string name) =>
        Assembly.GetExecutingAssembly().GetManifestResourceStream(name) ?? throw new InvalidDataException();

    public VoiceWindow()
    {
        Text = "BB Voice";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = view.DefaultBackgroundColor;
        TopMost = true;
        Controls.Add(view);
        ShowInTaskbar = true;
        ResizeForCall(false);
    }

    protected override bool ShowWithoutActivation => !answered;

    void ResizeForCall(bool expanded)
    {
        var area = Screen.PrimaryScreen!.WorkingArea;
        var screen = Screen.PrimaryScreen.Bounds;
        var width = Math.Min(LogicalToDeviceUnits(expanded ? 436 : 388), area.Width);
        var height = Math.Min(LogicalToDeviceUnits(expanded ? 594 : 442), area.Height);
        Bounds = new Rectangle(Math.Clamp(screen.Left + (screen.Width - width) / 2, area.Left, area.Right - width),
            Math.Clamp(screen.Top + (screen.Height - height) / 2, area.Top, area.Bottom - height), width, height);
        var d = LogicalToDeviceUnits(50);
        using var shape = new GraphicsPath();
        shape.AddArc(0, 0, d, d, 180, 90);
        shape.AddArc(width - d, 0, d, d, 270, 90);
        shape.AddArc(width - d, height - d, d, d, 0, 90);
        shape.AddArc(0, height - d, d, d, 90, 90);
        shape.CloseFigure();
        Region = new Region(shape);
    }

    protected override async void OnShown(EventArgs args)
    {
        base.OnShown(args);
        ResizeForCall(false);
        try
        {
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BBVoice", "WebView");
            var env = await CoreWebView2Environment.CreateAsync(null, profile);
            await view.EnsureCoreWebView2Async(env);
            if (IsDisposed) return;
            var core = view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsNonClientRegionSupportEnabled = true;
            core.Settings.IsSwipeNavigationEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.NavigationStarting += (_, e) => e.Cancel = e.Uri != Origin || initialized;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.PermissionRequested += (_, e) => {
                e.SavesInProfile = false;
                e.State = answered && !demo && e.Uri == Origin && e.PermissionKind == CoreWebView2PermissionKind.Microphone
                    ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
            };
            core.ProcessFailed += (_, _) => Close();
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, e) => {
                var name = e.Request.Uri switch {
                    Origin => "index.html",
                    Origin + "phone.css" => "phone.css",
                    Origin + "phone.js" => "phone.js",
                    Origin + "rtc.js" => "rtc.js",
                    _ => null
                };
                var mime = name switch { "index.html" => "text/html", "phone.css" => "text/css", _ => "text/javascript" };
                e.Response = name is null ? env.CreateWebResourceResponse(null, 404, "Not Found", "") :
                    env.CreateWebResourceResponse(Asset(name), 200, "OK",
                        $"Content-Type: {mime}; charset=utf-8\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; media-src 'self' blob:; frame-ancestors 'none'");
            };
            core.WebMessageReceived += (_, e) => {
                if (e.Source != Origin || stopping) return;
                try
                {
                    var line = e.WebMessageAsJson;
                    using var data = JsonDocument.Parse(line);
                    var kind = data.RootElement.GetProperty("type").GetString();
                    if (kind == "ready" && !initialized)
                    {
                        initialized = true;
                        _ = ReadHost(core);
                    }
                    if (kind == "answer")
                    {
                        ring.Stop();
                        answered = true;
                        ResizeForCall(true);
                        TopMost = false;
                        Activate();
                    }
                    if (kind == "failed") ring.Stop();
                    output.WriteLine(line);
                    if (kind == "exit") Close();
                }
                catch { Close(); }
            };
            core.Navigate(Origin);
        }
        catch { Environment.ExitCode = 1; Close(); }
    }

    async Task ReadHost(CoreWebView2 core)
    {
        try
        {
            while (await Task.Run(input.ReadLine) is string line && !stopping)
            {
                using var message = JsonDocument.Parse(line);
                var data = message.RootElement;
                if (data.GetProperty("type").GetString() == "init")
                {
                    demo = data.GetProperty("preview").GetBoolean();
                    if (!demo && data.GetProperty("configured").GetBoolean())
                    {
                        try { ring.PlayLooping(); } catch { SystemSounds.Exclamation.Play(); }
                    }
                }
                core.PostWebMessageAsJson(line);
            }
        }
        catch { }
        if (!stopping) Close();
    }

    protected override void OnFormClosed(FormClosedEventArgs args)
    {
        stopping = true;
        ring.Stop();
        ring.Dispose();
        view.Dispose();
        base.OnFormClosed(args);
    }

    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new VoiceWindow());
    }
}
