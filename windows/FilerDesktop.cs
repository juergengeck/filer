using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("OneFiler")]
[assembly: AssemblyProduct("Refinio OneFiler")]
[assembly: AssemblyCompany("REFINIO GmbH")]

// Native Windows taskbar shell mirroring macOS MenuBarApp. All filesystem,
// pairing and Devices operations remain in the canonical ONE runtime, reached
// only through this process's private pipes.
static class Program {
    internal static string Bundle = AppDomain.CurrentDomain.BaseDirectory;
    internal static string Version = ReadBundleVersion();
    internal const string DownloadsUrl = "https://refinio.one/downloads";
    internal const string RunRegistryPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    internal const string RunRegistryName = "RefinioOneFiler";

    static string ReadBundleVersion() {
        try {
            string manifestPath = Path.Combine(Bundle, "manifest.json");
            if (File.Exists(manifestPath)) {
                var parsed = Parse(File.ReadAllText(manifestPath, Encoding.UTF8));
                string version = Text(parsed, "version");
                if (!String.IsNullOrWhiteSpace(version)) return version.Trim();
            }
        } catch {}
        return "";
    }

    internal static Dictionary<string, object> Parse(string text) {
        return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
    }
    internal static string Json(object value) { return new JavaScriptSerializer().Serialize(value); }
    internal static string Text(Dictionary<string, object> value, string key) {
        return value != null && value.ContainsKey(key) && value[key] != null ? Convert.ToString(value[key]) : "";
    }
    internal static string ActivationEventName(string profile) {
        using (var sha = SHA256.Create()) {
            byte[] digest = sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(profile).ToLowerInvariant()));
            var sb = new StringBuilder("Local\\RefinioOneFilerActivate_");
            for (int i = 0; i < 8; i++) sb.Append(digest[i].ToString("x2"));
            return sb.ToString();
        }
    }
    internal static bool IsLightTaskbar() {
        try {
            using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")) {
                if (key != null) {
                    object val = key.GetValue("SystemUsesLightTheme");
                    if (val != null) return Convert.ToInt32(val) != 0;
                }
            }
        } catch {}
        return false;
    }
    internal static Icon LoadAppIcon() {
        try {
            string path = Path.Combine(Bundle, "app.ico");
            if (File.Exists(path)) return new Icon(path);
        } catch {}
        return SystemIcons.Application;
    }
    internal static Icon LoadTrayIcon() {
        try {
            string name = IsLightTaskbar() ? "tray-light.ico" : "tray-dark.ico";
            string path = Path.Combine(Bundle, name);
            if (File.Exists(path)) return new Icon(path, SystemInformation.SmallIconSize);
        } catch {}
        return LoadAppIcon();
    }
    internal static bool IsAutostartEnabled() {
        try {
            using (var key = Registry.CurrentUser.OpenSubKey(RunRegistryPath, false)) {
                if (key != null && !String.IsNullOrWhiteSpace(Convert.ToString(key.GetValue(RunRegistryName)))) return true;
            }
            string startupLink = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Refinio Filer.lnk");
            if (File.Exists(startupLink)) return true;
        } catch {}
        return false;
    }
    internal static void SetAutostart(bool enabled) {
        string exe = Path.Combine(Bundle, "Filer.exe");
        using (var key = Registry.CurrentUser.OpenSubKey(RunRegistryPath, true)) {
            if (key != null) {
                if (enabled) key.SetValue(RunRegistryName, "\"" + exe + "\" --background", RegistryValueKind.String);
                else key.DeleteValue(RunRegistryName, false);
            }
        }
        if (!enabled) {
            string startupLink = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Refinio Filer.lnk");
            if (File.Exists(startupLink)) {
                try { File.Delete(startupLink); } catch {}
            }
        }
    }
    internal static void Validate(Dictionary<string, object> config, string profile) {
        foreach (string key in new [] {"email", "name", "secret", "mountPoint", "directory", "commServerUrl", "inviteUrlPrefix"})
            if (String.IsNullOrWhiteSpace(Text(config, key))) throw new Exception("Missing setting: " + key);
        string mount = Path.GetFullPath(Text(config, "mountPoint")).TrimEnd(Path.DirectorySeparatorChar);
        if (mount == Path.GetPathRoot(mount).TrimEnd(Path.DirectorySeparatorChar)) throw new Exception("Choose a folder, not a drive root.");
        foreach (string protectedPath in new [] {profile, Bundle, Text(config, "directory")}) {
            string full = Path.GetFullPath(protectedPath).TrimEnd(Path.DirectorySeparatorChar);
            if (full.Equals(mount, StringComparison.OrdinalIgnoreCase) ||
                full.StartsWith(mount + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                mount.StartsWith(full + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new Exception("The mount must be separate from installation, settings and storage folders.");
        }
        Uri uri;
        if (!Uri.TryCreate(Text(config, "commServerUrl"), UriKind.Absolute, out uri) || (uri.Scheme != "ws" && uri.Scheme != "wss"))
            throw new Exception("The communication server must use ws:// or wss://.");
        string glueApi = Text(config, "glueApiBase").Trim();
        if (glueApi.Length > 0) {
            Uri glueUri;
            if (!Uri.TryCreate(glueApi, UriKind.Absolute, out glueUri) || (glueUri.Scheme != "http" && glueUri.Scheme != "https"))
                throw new Exception("The glue.one API URL must use https:// or http://.");
            config["glueApiBase"] = glueApi;
        } else {
            config.Remove("glueApiBase");
        }
        config["mountPoint"] = mount;
        config["directory"] = Path.GetFullPath(Text(config, "directory"));
    }
    internal static Dictionary<string, object> Load(string profile) {
        byte[] bytes = ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(profile, "profile.dat")), null, DataProtectionScope.CurrentUser);
        try { return Parse(Encoding.UTF8.GetString(bytes)); } finally { Array.Clear(bytes, 0, bytes.Length); }
    }
    internal static void Save(string profile, Dictionary<string, object> config) {
        Validate(config, profile);
        Directory.CreateDirectory(profile);
        byte[] bytes = Encoding.UTF8.GetBytes(Json(config));
        string destination = Path.Combine(profile, "profile.dat");
        string temporary = destination + "." + Guid.NewGuid().ToString("N");
        try {
            File.WriteAllBytes(temporary, ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser));
            if (File.Exists(destination)) File.Replace(temporary, destination, null);
            else File.Move(temporary, destination);
        } finally { Array.Clear(bytes, 0, bytes.Length); if (File.Exists(temporary)) File.Delete(temporary); }
    }
    [STAThread]
    static int Main(string[] args) {
        string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Refinio", "Filer");
        bool command = args.Length == 2 && (args[0] == "--configure-stdin" || args[0] == "--smoke");
        bool background = args.Length == 1 && args[0] == "--background";
        if (command) profile = Path.GetFullPath(args[1]);
        else if (args.Length > 0 && !background) return 2;
        try {
            Directory.CreateDirectory(profile);
            FileStream guard = null;
            try {
                guard = new FileStream(Path.Combine(profile, "host.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            } catch (IOException) {
                if (!command) {
                    try {
                        EventWaitHandle existing = EventWaitHandle.OpenExisting(ActivationEventName(profile));
                        existing.Set();
                        existing.Dispose();
                        return 0;
                    } catch {}
                }
                throw new Exception("OneFiler is already running for this profile.");
            }
            using (guard) {
                if (command && args[0] == "--configure-stdin") { Save(profile, Parse(Console.ReadLine())); return 0; }
                if (command) { Smoke(profile).GetAwaiter().GetResult(); return 0; }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                var desktop = new Desktop(profile, background);
                Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs eventArgs) {
                    try {
                        if (!desktop.IsDisposed && desktop.IsHandleCreated) desktop.ReportUnhandled(eventArgs.Exception);
                        else MessageBox.Show(eventArgs.Exception.Message, "OneFiler error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    } catch {}
                };
                AppDomain.CurrentDomain.UnhandledException += delegate {
                    try { desktop.CleanupTray(); } catch {}
                };
                Application.ApplicationExit += delegate {
                    try { desktop.CleanupTray(); } catch {}
                };
                Application.Run(desktop);
            }
            return 0;
        } catch (Exception error) {
            // Never print decrypted configuration or bootstrap credentials.
            if (command) Console.Error.WriteLine(error.Message);
            else MessageBox.Show(error.Message, "OneFiler could not start", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
    static async Task Smoke(string profile) {
        using (var runtime = new Runtime()) {
            Exception failure = null;
            try {
                await runtime.Start(Load(profile));
                var devices = (IList)await runtime.Call("devices:listDevices", new {});
                if (devices.Count != 1 || !Convert.ToBoolean(((Dictionary<string, object>)devices[0])["isCurrentDevice"]))
                    throw new Exception("Expected exactly one current device.");
                var root = (Dictionary<string, object>)await runtime.Call("filer:readDir", new {path = "/"});
                if (root.ContainsKey("error")) throw new Exception("Filesystem root is unavailable.");
                if (!Directory.Exists(Path.Combine(Program.Text(Load(profile), "mountPoint"), "Bilder")))
                    throw new Exception("Native Bilder directory is unavailable.");
                Console.WriteLine(Program.Json(new {ready = true, devices = devices.Count, root = root["result"]}));
            } catch (Exception error) { failure = error; }
            await runtime.Stop();
            if (failure != null) throw failure;
        }
    }
}

sealed class PairingEnvelope {
    public bool IsDeviceEnrollment;
    public Dictionary<string, object> Invitation;
    public string Email;
    public string DisplayName;
    public string EnrollmentOwner;
    public string ExpectedRemotePersonPublicKey;

    static bool IsHash(string value) {
        if (String.IsNullOrEmpty(value) || value.Length != 64) return false;
        foreach (char ch in value) {
            bool ok = (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f');
            if (!ok) return false;
        }
        return true;
    }

    static string QueryParam(string query, string name) {
        if (String.IsNullOrEmpty(query)) return "";
        string q = query.StartsWith("?") ? query.Substring(1) : query;
        foreach (string part in q.Split('&')) {
            int eq = part.IndexOf('=');
            if (eq <= 0) continue;
            if (Uri.UnescapeDataString(part.Substring(0, eq)) == name) {
                return Uri.UnescapeDataString(part.Substring(eq + 1).Replace('+', ' '));
            }
        }
        return "";
    }

    public static PairingEnvelope Parse(string text) {
        if (String.IsNullOrWhiteSpace(text) || Encoding.UTF8.GetByteCount(text) > 65536)
            throw new Exception("Paste a complete ONE pairing invitation link.");
        Uri uri;
        if (!Uri.TryCreate(text.Trim(), UriKind.Absolute, out uri) ||
            (uri.Scheme != "https" && uri.Scheme != "http") ||
            String.IsNullOrEmpty(uri.Host) ||
            String.IsNullOrEmpty(uri.Fragment) || uri.Fragment.Length < 2)
            throw new Exception("Paste a complete ONE pairing invitation link.");

        string fragmentJson = Uri.UnescapeDataString(uri.Fragment.Substring(1));
        Dictionary<string, object> invitation;
        try { invitation = Program.Parse(fragmentJson); }
        catch { throw new Exception("Paste a complete ONE pairing invitation link."); }
        if (invitation == null) throw new Exception("Paste a complete ONE pairing invitation link.");

        string token = Program.Text(invitation, "token");
        string publicKey = Program.Text(invitation, "publicKey");
        string address = Program.Text(invitation, "url");
        Uri endpoint;
        if (String.IsNullOrEmpty(token) || !IsHash(publicKey) ||
            !Uri.TryCreate(address, UriKind.Absolute, out endpoint) ||
            (endpoint.Scheme != "wss" && endpoint.Scheme != "ws") ||
            String.IsNullOrEmpty(endpoint.Host))
            throw new Exception("Paste a complete ONE pairing invitation link.");

        int protocolVersion = 0;
        if (invitation.ContainsKey("pairingProtocolVersion") && invitation["pairingProtocolVersion"] != null) {
            Int32.TryParse(Convert.ToString(invitation["pairingProtocolVersion"]), out protocolVersion);
        }
        if (protocolVersion != 2)
            throw new Exception("This invitation uses an unsupported pairing version. Create a new invitation in the other app.");

        string email = QueryParam(uri.Query, "fe").Trim();
        string displayName = QueryParam(uri.Query, "fn").Trim();
        string queryOwner = QueryParam(uri.Query, "fdi").Trim().ToLowerInvariant();
        string fragmentOwner = Program.Text(invitation, "deviceEnrollmentPersonId").Trim().ToLowerInvariant();
        if (!String.IsNullOrEmpty(queryOwner) && !String.IsNullOrEmpty(fragmentOwner) && queryOwner != fragmentOwner)
            throw new Exception("This invitation names conflicting enrollment owners. Create a new invitation in the other app.");

        string owner = !String.IsNullOrEmpty(queryOwner) ? queryOwner : fragmentOwner;
        string queryPublicKey = QueryParam(uri.Query, "fpk").Trim().ToLowerInvariant();
        if (!String.IsNullOrEmpty(queryPublicKey) && !IsHash(queryPublicKey))
            throw new Exception("This invitation has an invalid pinned remote person public key. Create a new invitation in the other app.");
        string fragmentPublicKey = Program.Text(invitation, "expectedRemotePersonPublicKey").Trim().ToLowerInvariant();
        if (!String.IsNullOrEmpty(fragmentPublicKey) && !IsHash(fragmentPublicKey))
            throw new Exception("This invitation has an invalid pinned remote person public key. Create a new invitation in the other app.");
        if (!String.IsNullOrEmpty(queryPublicKey) && !String.IsNullOrEmpty(fragmentPublicKey) && queryPublicKey != fragmentPublicKey)
            throw new Exception("This invitation names conflicting remote person public keys. Create a new invitation in the other app.");
        string expectedRemotePersonPublicKey = !String.IsNullOrEmpty(fragmentPublicKey) ? fragmentPublicKey : queryPublicKey;
        string relation = Program.Text(invitation, "identityRelation");
        string mode = Program.Text(invitation, "mode");
        bool isEnrollment = mode == "IoM" || relation == "same-person" || relation == "device-enrollment" || !String.IsNullOrEmpty(owner);
        if (isEnrollment && !IsHash(owner))
            throw new Exception("This enrollment invitation names no verifiable owner. Create a new invitation in the other app.");

        return new PairingEnvelope {
            IsDeviceEnrollment = isEnrollment,
            Invitation = invitation,
            Email = email,
            DisplayName = displayName,
            EnrollmentOwner = owner,
            ExpectedRemotePersonPublicKey = expectedRemotePersonPublicKey
        };
    }
}

sealed class Runtime : IDisposable {
    Process child;
    int sequence;
    readonly ConcurrentDictionary<string, TaskCompletionSource<object>> pending = new ConcurrentDictionary<string, TaskCompletionSource<object>>();
    readonly TaskCompletionSource<bool> ready = new TaskCompletionSource<bool>();
    readonly object inputLock = new object();
    bool stopping;
    bool disposed;
    public event Action<string> Notice;
    bool SafeHasExited() {
        Process proc = child;
        if (proc == null || disposed) return true;
        try { return proc.HasExited; }
        catch (InvalidOperationException) { return true; }
    }
    public bool Running { get { return child != null && !SafeHasExited() && ready.Task.Status == TaskStatus.RanToCompletion && !stopping; } }
    public async Task Start(Dictionary<string, object> config) {
        var info = new ProcessStartInfo(Path.Combine(Program.Bundle, "node.exe"), "\"" + Path.Combine(Program.Bundle, "host.mjs") + "\"") {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = Program.Bundle,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        info.EnvironmentVariables.Remove("NODE_PATH");
        child = new Process {StartInfo = info, EnableRaisingEvents = true};
        child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs line) {
            if (line.Data == null) return;
            try {
                var message = Program.Parse(line.Data);
                if (message.ContainsKey("ready")) { ready.TrySetResult(true); return; }
                if (Program.Text(message, "event") == "nativeOperationError") {
                    Announce(Program.Text(message, "message") + "\n" + Program.Text(message, "path")); return;
                }
                string id = Program.Text(message, "requestId");
                TaskCompletionSource<object> completion;
                if (id.Length > 0 && pending.TryRemove(id, out completion)) {
                    if (message.ContainsKey("success") && Convert.ToBoolean(message["success"])) completion.TrySetResult(message["result"]);
                    else completion.TrySetException(new Exception(Program.Text((Dictionary<string, object>)message["error"], "message")));
                }
            } catch { Fail(new Exception("The private runtime returned an invalid response.")); }
        };
        // Drain stderr without retaining invitation tokens or owner diagnostics in logs.
        child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs line) {
            if (line.Data != null && line.Data.StartsWith("Filer runtime initialization failed")) Announce("Runtime initialization failed. Check your settings and ProjFS installation.");
        };
        child.Exited += delegate {
            try {
                if (!stopping && !disposed) Fail(new Exception("OneFiler runtime stopped unexpectedly."));
            } catch {}
        };
        if (!child.Start()) throw new Exception("Could not start the bundled runtime.");
        child.BeginOutputReadLine(); child.BeginErrorReadLine();
        child.StandardInput.WriteLine(Program.Json(config));
        child.StandardInput.Flush();
        // A startup deadline reports a failed launch; it never retries or drops data.
        if (await Task.WhenAny(ready.Task, Task.Delay(90000)) != ready.Task) throw new Exception("Runtime startup exceeded 90 seconds.");
        await ready.Task;
    }
    void Announce(string message) { var handler = Notice; if (handler != null) handler(message); }
    void Fail(Exception error) {
        ready.TrySetException(error);
        foreach (var item in pending) { TaskCompletionSource<object> completion; if (pending.TryRemove(item.Key, out completion)) completion.TrySetException(error); }
        if (!stopping) Announce(error.Message);
    }
    public async Task<object> Call(string operation, object request) {
        if (!Running) throw new Exception("OneFiler is not running.");
        string id = Interlocked.Increment(ref sequence).ToString();
        var result = new TaskCompletionSource<object>();
        pending[id] = result;
        try {
            lock (inputLock) { child.StandardInput.WriteLine(Program.Json(new {operation, request, requestId = id})); child.StandardInput.Flush(); }
            if (await Task.WhenAny(result.Task, Task.Delay(30000)) != result.Task) throw new Exception("The operation exceeded 30 seconds; its final status is unknown. Refresh before repeating it.");
            return await result.Task;
        } finally { TaskCompletionSource<object> discarded; pending.TryRemove(id, out discarded); }
    }
    public async Task Stop() {
        stopping = true;
        Process proc = child;
        if (proc == null || SafeHasExited()) return;
        try { proc.StandardInput.Close(); } catch {}
        await Task.Run(delegate {
            try { proc.WaitForExit(); }
            catch (InvalidOperationException) {}
        });
        int exitCode = 0;
        try { exitCode = proc.ExitCode; }
        catch (InvalidOperationException) { return; }
        if (exitCode != 0) throw new Exception("The runtime exited with an error.");
    }
    public void Dispose() {
        disposed = true;
        Process proc = child;
        child = null;
        if (proc != null) {
            try { proc.Dispose(); } catch {}
        }
    }
}

sealed class Desktop : Form {
    static readonly MethodInfo ShowTrayContextMenu = typeof(NotifyIcon).GetMethod("ShowContextMenu", BindingFlags.Instance | BindingFlags.NonPublic);
    readonly string profile;
    readonly bool startInTray;
    readonly EventWaitHandle activationEvent;
    readonly RegisteredWaitHandle activationRegistration;
    Runtime runtime;
    Dictionary<string, object> config;
    readonly List<Dictionary<string, object>> cachedDevices = new List<Dictionary<string, object>>();
    readonly List<Dictionary<string, object>> cachedPendingShares = new List<Dictionary<string, object>>();
    readonly Label status = new Label {AutoSize = true, Text = "Starting...", Margin = new Padding(8, 6, 4, 4)};
    readonly ListBox errors = new ListBox {Dock = DockStyle.Bottom, Height = 90};
    readonly TabControl tabs = new TabControl {Dock = DockStyle.Fill};
    readonly ListView devices = new ListView {Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, MultiSelect = false};
    readonly ListView shares = new ListView {Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, MultiSelect = false};
    readonly NotifyIcon tray = new NotifyIcon {Visible = true};
    readonly ContextMenuStrip trayMenu = new ContextMenuStrip();
    Icon currentTrayIcon;
    string runtimeState = "Starting...";
    bool pairing;
    bool signingInWithGlue;
    Process glueEnrollProcess;
    bool glueEnrollCancelled;
    bool quitting;
    bool busy;
    bool trayCleanedUp;

    public Desktop(string profile, bool startInTray) {
        this.profile = profile;
        this.startInTray = startInTray;
        Icon = Program.LoadAppIcon();
        Text = String.IsNullOrEmpty(Program.Version) ? "OneFiler" : "OneFiler " + Program.Version + " · Settings and Devices";
        Width = 760; Height = 480; MinimumSize = new Size(640, 400);
        ShowInTaskbar = !startInTray;
        if (startInTray) {
            WindowState = FormWindowState.Minimized;
            Opacity = 0;
        }

        var actions = new FlowLayoutPanel {Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(8)};
        Add(actions, "Open folder", delegate { OpenFolder(null); return Task.FromResult(true); });
        Add(actions, "Sign in with glue.one…", delegate { BeginGlueSignIn(); return Task.FromResult(true); });
        Add(actions, "Pair device…", PairDevice);
        Add(actions, "Settings…", async delegate { if (Setup()) await Restart(); });
        Add(actions, "Restart", Restart);
        actions.Controls.Add(status);

        var deviceActions = new FlowLayoutPanel {Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(6)};
        Add(deviceActions, "Refresh devices", RefreshDevices);
        Add(deviceActions, "Mount device", MountSelectedDevice);
        Add(deviceActions, "Unmount device", UnmountSelectedDevice);
        Add(deviceActions, "Rename device", RenameDevice);
        Add(deviceActions, "Forget device", ForgetDevice);
        devices.Columns.Add("Device", 220); devices.Columns.Add("Platform", 90); devices.Columns.Add("OS", 140); devices.Columns.Add("App", 110); devices.Columns.Add("Connection", 130);
        var devicesTab = new TabPage("Devices");
        devicesTab.Controls.Add(devices);
        devicesTab.Controls.Add(deviceActions);

        var shareActions = new FlowLayoutPanel {Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(6)};
        Add(shareActions, "Refresh shares", RefreshShares);
        Add(shareActions, "New Group…", CreateGroup);
        Add(shareActions, "Accept Share", AcceptSelectedPendingShare);
        Add(shareActions, "Decline Share", DeclineSelectedPendingShare);
        Add(shareActions, "Share Folder with Group…", ShareFolderWithGroup);
        Add(shareActions, "Share GitHub Repo…", BindGitHubRepo);
        Add(shareActions, "Sync GitHub Folder…", SyncGitHubFolder);
        shares.Columns.Add("Status", 95); shares.Columns.Add("Source / Owner", 170); shares.Columns.Add("Folder", 220); shares.Columns.Add("Access / Details", 200);
        var sharesTab = new TabPage("Shares & GitHub");
        sharesTab.Controls.Add(shares);
        sharesTab.Controls.Add(shareActions);

        tabs.TabPages.Add(devicesTab);
        tabs.TabPages.Add(sharesTab);
        Controls.Add(tabs); Controls.Add(errors); Controls.Add(actions);

        UpdateTrayIcon();
        trayMenu.Opening += delegate {
            try { RebuildTrayMenu(); } catch (Exception error) { Notice(error.Message); }
        };
        tray.ContextMenuStrip = trayMenu;
        tray.MouseUp += delegate(object sender, MouseEventArgs e) {
            if (e.Button == MouseButtons.Left) {
                try {
                    RebuildTrayMenu();
                    if (ShowTrayContextMenu != null) {
                        try { ShowTrayContextMenu.Invoke(tray, null); }
                        catch { trayMenu.Show(Cursor.Position); }
                    } else {
                        trayMenu.Show(Cursor.Position);
                    }
                } catch (Exception error) {
                    Notice(error.Message);
                }
            }
        };
        tray.DoubleClick += delegate {
            try {
                if (config == null) ShowManagementWindow();
                else OpenFolder(null);
            } catch (Exception error) {
                Notice(error.Message);
            }
        };
        SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;

        bool createdNew;
        activationEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ActivationEventName(profile), out createdNew);
        activationRegistration = ThreadPool.RegisterWaitForSingleObject(activationEvent, delegate {
            if (!IsDisposed && IsHandleCreated) BeginInvoke(new Action(ShowManagementWindow));
        }, null, -1, false);

        UpdateStatus("Starting...");

        Shown += async delegate {
            if (startInTray) {
                Hide();
                Opacity = 1;
            }
            await Run(async delegate {
                if (File.Exists(Path.Combine(profile, "profile.dat"))) {
                    config = Program.Load(profile);
                    await Restart();
                } else {
                    UpdateStatus("Not configured");
                    tray.ShowBalloonTip(6000, "OneFiler", "Click the olive icon in the notification area to configure OneFiler.", ToolTipIcon.Info);
                }
            });
        };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (!quitting) {
                e.Cancel = true;
                if (e.CloseReason == CloseReason.UserClosing) HideToTray();
                else Quit();
            }
        };
        FormClosed += delegate {
            SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
            try { activationRegistration.Unregister(null); } catch {}
            try { activationEvent.Dispose(); } catch {}
            CleanupTray();
        };
    }

    internal void CleanupTray() {
        if (trayCleanedUp) return;
        trayCleanedUp = true;
        try { tray.Visible = false; } catch {}
        try { tray.Dispose(); } catch {}
        if (currentTrayIcon != null) {
            try { currentTrayIcon.Dispose(); } catch {}
            currentTrayIcon = null;
        }
    }

    internal void ReportUnhandled(Exception error) {
        if (error == null) return;
        Notice(error.Message);
    }

    void OnUserPreferenceChanged(object sender, UserPreferenceChangedEventArgs e) {
        if (!IsDisposed && IsHandleCreated) BeginInvoke(new Action(UpdateTrayIcon));
    }

    void UpdateTrayIcon() {
        Icon next = Program.LoadTrayIcon();
        Icon previous = currentTrayIcon;
        currentTrayIcon = next;
        tray.Icon = next;
        if (previous != null && previous != Icon) previous.Dispose();
    }

    void UpdateStatus(string state) {
        runtimeState = state;
        status.Text = state;
        string prefix = String.IsNullOrEmpty(Program.Version) ? "OneFiler" : "OneFiler " + Program.Version;
        string tip = prefix + " — " + state;
        if (tip.Length > 63) tip = tip.Substring(0, 63);
        tray.Text = tip;
    }

    void ShowManagementWindow() {
        ShowInTaskbar = true;
        Opacity = 1;
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        BringToFront();
    }

    void HideToTray() {
        Hide();
        ShowInTaskbar = false;
    }

    void RebuildTrayMenu() {
        trayMenu.Items.Clear();

        string headerText = String.IsNullOrEmpty(Program.Version) ? "OneFiler" : "OneFiler " + Program.Version;
        var header = new ToolStripMenuItem(headerText) {Enabled = false};
        header.Font = new Font(header.Font, FontStyle.Bold);
        trayMenu.Items.Add(header);

        trayMenu.Items.Add(new ToolStripMenuItem("Runtime: " + runtimeState) {Enabled = false});

        if (config != null) {
            string email = Program.Text(config, "email");
            string glueApi = Program.Text(config, "glueApiBase");
            string identityText = !String.IsNullOrEmpty(glueApi)
                ? "glue.one: " + email
                : (email.EndsWith("@filer.local", StringComparison.OrdinalIgnoreCase) ? "Local ONE runtime" : "Identity: " + email);
            trayMenu.Items.Add(new ToolStripMenuItem(identityText) {Enabled = false});
            if (!String.IsNullOrEmpty(glueApi)) {
                trayMenu.Items.Add(new ToolStripMenuItem("Sync: glue.one IoM + contacts") {Enabled = false, ToolTipText = glueApi});
            }
        } else {
            trayMenu.Items.Add(new ToolStripMenuItem("Not configured") {Enabled = false});
        }

        trayMenu.Items.Add(new ToolStripSeparator());

        var glueSignInItem = new ToolStripMenuItem(
            signingInWithGlue ? "Signing in with glue.one…" : "Sign in with glue.one…",
            null,
            delegate { BeginGlueSignIn(); }
        );
        glueSignInItem.Enabled = !signingInWithGlue && !quitting;
        trayMenu.Items.Add(glueSignInItem);
        if (signingInWithGlue) {
            trayMenu.Items.Add(new ToolStripMenuItem("Cancel glue.one Sign-In", null, delegate { CancelGlueSignIn(); }));
        }

        trayMenu.Items.Add(new ToolStripSeparator());

        var openFolder = new ToolStripMenuItem("Open Folder", null, async delegate { await Run(delegate { OpenFolder(null); return Task.FromResult(true); }); });
        openFolder.Enabled = config != null;
        trayMenu.Items.Add(openFolder);

        if (config != null) {
            string mount = Program.Text(config, "mountPoint");
            var foldersMenu = new ToolStripMenuItem("Browse Folders");
            foreach (string sub in new [] {"Bilder", "Chats", "Files", "Freigaben", "ONE"}) {
                string folderName = sub;
                var item = new ToolStripMenuItem(folderName, null, async delegate {
                    await Run(delegate { OpenFolder(folderName); return Task.FromResult(true); });
                });
                item.Enabled = runtime != null && runtime.Running && Directory.Exists(Path.Combine(mount, folderName));
                foldersMenu.DropDownItems.Add(item);
            }
            trayMenu.Items.Add(foldersMenu);
        }

        var pairItem = new ToolStripMenuItem(pairing ? "Pairing…" : "Pair with Another Device…", null, async delegate { await Run(PairDevice); });
        pairItem.Enabled = !pairing && runtime != null && runtime.Running;
        trayMenu.Items.Add(pairItem);

        string sharesTitle = cachedPendingShares.Count > 0
            ? "Shares & GitHub (" + cachedPendingShares.Count + " pending)"
            : "Shares & GitHub";
        var sharesMenu = new ToolStripMenuItem(sharesTitle);
        sharesMenu.Enabled = runtime != null && runtime.Running;
        sharesMenu.DropDownItems.Add(new ToolStripMenuItem("Open Shares & Pending…", null, async delegate {
            tabs.SelectedIndex = 1;
            ShowManagementWindow();
            await Run(RefreshShares);
        }));
        sharesMenu.DropDownItems.Add(new ToolStripSeparator());
        sharesMenu.DropDownItems.Add(new ToolStripMenuItem("New Group…", null, async delegate { await Run(CreateGroup); }));
        sharesMenu.DropDownItems.Add(new ToolStripMenuItem("Share Folder with Group…", null, async delegate { await Run(ShareFolderWithGroup); }));
        sharesMenu.DropDownItems.Add(new ToolStripMenuItem("Share GitHub Repo…", null, async delegate { await Run(BindGitHubRepo); }));
        sharesMenu.DropDownItems.Add(new ToolStripMenuItem("Sync GitHub Folder…", null, async delegate { await Run(SyncGitHubFolder); }));
        trayMenu.Items.Add(sharesMenu);

        var devicesMenu = new ToolStripMenuItem("Devices (" + cachedDevices.Count + ")");
        if (cachedDevices.Count == 0) {
            devicesMenu.DropDownItems.Add(new ToolStripMenuItem("No devices loaded") {Enabled = false});
        } else {
            foreach (var item in cachedDevices) {
                bool current = Convert.ToBoolean(item["isCurrentDevice"]);
                string osLabel = Program.Text(item, "os");
                string appLabel = Program.Text(item, "app");
                string context = !String.IsNullOrEmpty(osLabel) ? " · " + osLabel : (!String.IsNullOrEmpty(appLabel) ? " · " + appLabel : "");
                string label = Program.Text(item, "name") + context + (current ? " (this device)" : " · " + Program.Text(item, "connectionState"));
                devicesMenu.DropDownItems.Add(new ToolStripMenuItem(label) {Enabled = false});
            }
        }
        devicesMenu.DropDownItems.Add(new ToolStripSeparator());
        devicesMenu.DropDownItems.Add(new ToolStripMenuItem("Manage Devices…", null, delegate { ShowManagementWindow(); }));
        trayMenu.Items.Add(devicesMenu);

        trayMenu.Items.Add(new ToolStripSeparator());

        trayMenu.Items.Add(new ToolStripMenuItem("Settings and Devices…", null, delegate { ShowManagementWindow(); }));
        trayMenu.Items.Add(new ToolStripMenuItem("Configure Settings…", null, async delegate {
            ShowManagementWindow();
            await Run(async delegate { if (Setup()) await Restart(); });
        }));
        var restartItem = new ToolStripMenuItem("Restart Runtime", null, async delegate { await Run(Restart); });
        restartItem.Enabled = config != null && !busy;
        trayMenu.Items.Add(restartItem);

        trayMenu.Items.Add(new ToolStripSeparator());

        var autostartItem = new ToolStripMenuItem("Start with Windows") {
            Checked = Program.IsAutostartEnabled(),
            CheckOnClick = false
        };
        autostartItem.Click += delegate {
            try { Program.SetAutostart(!Program.IsAutostartEnabled()); }
            catch (Exception error) { Notice(error.Message); }
        };
        trayMenu.Items.Add(autostartItem);

        var updatesMenu = new ToolStripMenuItem("Updates");
        updatesMenu.DropDownItems.Add(new ToolStripMenuItem("Check for Updates…", null, async delegate { await Run(CheckForUpdates); }));
        updatesMenu.DropDownItems.Add(new ToolStripMenuItem("Download & Install Verified Update…", null, async delegate { await Run(DownloadAndInstallVerifiedUpdate); }));
        updatesMenu.DropDownItems.Add(new ToolStripSeparator());
        updatesMenu.DropDownItems.Add(new ToolStripMenuItem("Open Downloads Page…", null, delegate {
            try { Process.Start(Program.DownloadsUrl); } catch (Exception error) { Notice(error.Message); }
        }));
        trayMenu.Items.Add(updatesMenu);

        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add(new ToolStripMenuItem("Quit OneFiler", null, delegate { Quit(); }));
    }

    void Add(FlowLayoutPanel panel, string text, Func<Task> action) {
        var button = new Button {Text = text, AutoSize = true};
        button.Click += async delegate { await Run(action); };
        panel.Controls.Add(button);
    }

    async Task Run(Func<Task> action) {
        if (busy) return;
        busy = true;
        try { await action(); } catch (Exception error) { Notice(error.Message); }
        finally { busy = false; }
    }

    void Notice(string message) {
        if (InvokeRequired) { BeginInvoke(new Action<string>(Notice), message); return; }
        if (errors.Items.Count >= 100) errors.Items.RemoveAt(0);
        errors.Items.Add(DateTime.Now.ToShortTimeString() + "  " + message.Replace('\n', ' '));
        UpdateStatus(runtime != null && runtime.Running ? "Running · error reported" : "Stopped");
        tray.ShowBalloonTip(8000, "OneFiler", message, ToolTipIcon.Error);
    }

    bool Setup() {
        using (var form = new Form {Text = "OneFiler settings", Icon = Icon, Width = 560, Height = 405, FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterScreen, MaximizeBox = false, MinimizeBox = false}) {
            var defaults = config ?? new Dictionary<string, object> {
                {"name", Environment.MachineName}, {"email", ""}, {"secret", ""},
                {"directory", Path.Combine(profile, "storage")}, {"mountPoint", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "OneFiler")},
                {"commServerUrl", "wss://comm10.dev.refinio.one"}, {"inviteUrlPrefix", "https://refinio.one/invite"}, {"glueApiBase", ""}};
            var keys = new [] {"email", "secret", "name", "mountPoint", "commServerUrl", "inviteUrlPrefix", "glueApiBase"};
            var labels = new [] {"ONE email", "Password (blank keeps saved)", "Instance name", "Files folder", "Communication server", "Invitation URL prefix", "glue.one API (optional)"};
            var fields = new List<TextBox>();
            for (int i = 0; i < keys.Length; i++) {
                form.Controls.Add(new Label {Text = labels[i], Left = 12, Top = 16 + i * 39, Width = 185});
                var field = new TextBox {Left = 200, Top = 12 + i * 39, Width = 330, Text = keys[i] == "secret" ? "" : Program.Text(defaults, keys[i]), UseSystemPasswordChar = keys[i] == "secret"};
                fields.Add(field); form.Controls.Add(field);
            }
            var save = new Button {Text = "Save and restart", Left = 355, Top = 305, Width = 175};
            save.Click += delegate {
                try {
                    var next = new Dictionary<string, object>(defaults);
                    for (int i = 0; i < keys.Length; i++) if (keys[i] != "secret" || fields[i].Text.Length > 0) next[keys[i]] = fields[i].Text;
                    Program.Save(profile, next); config = next; form.DialogResult = DialogResult.OK;
                } catch (Exception error) { MessageBox.Show(form, error.Message, "Settings", MessageBoxButtons.OK, MessageBoxIcon.Error); }
            };
            form.Controls.Add(save); form.AcceptButton = save;
            return form.ShowDialog(Visible ? this : null) == DialogResult.OK;
        }
    }

    async Task PairDevice() {
        if (pairing) return;
        if (runtime == null || !runtime.Running || config == null) throw new Exception("Start OneFiler before pairing.");
        string url = null;
        using (var form = new Form {Text = "Pair with Another Device", Icon = Icon, Width = 520, Height = 190, FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterScreen, MaximizeBox = false, MinimizeBox = false}) {
            form.Controls.Add(new Label {
                Text = "Paste the invitation link from Cube, Flexibel, or another ONE device.",
                Left = 14, Top = 12, Width = 478, Height = 36
            });
            var field = new TextBox {Left = 14, Top = 54, Width = 476};
            var pairButton = new Button {Text = "Pair", Left = 320, Top = 96, Width = 80, DialogResult = DialogResult.OK};
            var cancelButton = new Button {Text = "Cancel", Left = 410, Top = 96, Width = 80, DialogResult = DialogResult.Cancel};
            form.Controls.Add(field); form.Controls.Add(pairButton); form.Controls.Add(cancelButton);
            form.AcceptButton = pairButton; form.CancelButton = cancelButton;
            if (form.ShowDialog(Visible ? this : null) != DialogResult.OK) return;
            url = field.Text;
        }

        PairingEnvelope envelope = PairingEnvelope.Parse(url);
        if (envelope.IsDeviceEnrollment) {
            string confirmText = !String.IsNullOrEmpty(envelope.Email)
                ? "This invitation enrolls this device under " + envelope.Email + ". If this instance uses a different primary email, " + envelope.Email + " will be added as a managed identity. Continue?"
                : "This invitation enrolls this device under another identity. Continue?";
            var confirm = MessageBox.Show(
                confirmText,
                "Enroll Device",
                MessageBoxButtons.OKCancel,
                MessageBoxIcon.Question
            );
            if (confirm != DialogResult.OK) return;
        }

        pairing = true;
        UpdateStatus("Pairing...");
        try {
            if (envelope.IsDeviceEnrollment) {
                var enrollPayload = new Dictionary<string, object> {
                    {"invitation", envelope.Invitation},
                    {"expectedOwnerPersonId", envelope.EnrollmentOwner}
                };
                if (!String.IsNullOrEmpty(envelope.Email)) enrollPayload["email"] = envelope.Email;
                if (!String.IsNullOrEmpty(envelope.DisplayName)) enrollPayload["displayName"] = envelope.DisplayName;
                if (!String.IsNullOrEmpty(envelope.ExpectedRemotePersonPublicKey)) enrollPayload["expectedRemotePersonPublicKey"] = envelope.ExpectedRemotePersonPublicKey;
                await runtime.Call("pairing:acceptDeviceEnrollment", enrollPayload);
            } else {
                await runtime.Call("pairing:connectUsingInvitation", new {
                    invitation = envelope.Invitation
                });
            }
            UpdateStatus("Running");
            await RefreshDevices();
            tray.ShowBalloonTip(5000, "OneFiler", "Device paired. Synchronization continues while OneFiler is running.", ToolTipIcon.Info);
        } finally {
            pairing = false;
            if (runtime != null && runtime.Running) UpdateStatus("Running");
        }
    }

    async Task Restart() {
        if (runtime != null) { UpdateStatus("Stopping..."); await runtime.Stop(); runtime.Dispose(); }
        devices.Items.Clear();
        cachedDevices.Clear();
        shares.Items.Clear();
        cachedPendingShares.Clear();
        Program.Validate(config, profile);
        runtime = new Runtime(); runtime.Notice += Notice; UpdateStatus("Starting...");
        await runtime.Start(config); UpdateStatus("Running"); await RefreshDevices(); await RefreshShares();
    }

    async Task RefreshDevices() {
        var list = (IList)await runtime.Call("devices:listDevices", new {});
        devices.Items.Clear();
        cachedDevices.Clear();
        foreach (Dictionary<string, object> item in list) {
            cachedDevices.Add(item);
            bool current = Convert.ToBoolean(item["isCurrentDevice"]);
            var row = new ListViewItem(Program.Text(item, "name") + (current ? " (this device)" : "")) {Tag = item};
            row.SubItems.Add(Program.Text(item, "platform"));
            row.SubItems.Add(Program.Text(item, "os"));
            row.SubItems.Add(Program.Text(item, "app"));
            row.SubItems.Add(current ? "Local" : Program.Text(item, "connectionState"));
            devices.Items.Add(row);
        }
    }

    Dictionary<string, object> Selected() {
        if (devices.SelectedItems.Count != 1) throw new Exception("Select a device first.");
        return (Dictionary<string, object>)devices.SelectedItems[0].Tag;
    }

    async Task MountSelectedDevice() {
        var item = Selected();
        if (Convert.ToBoolean(item["isCurrentDevice"])) throw new Exception("The current device is already local.");
        string name = Program.Text(item, "name");
        await runtime.Call("filer:performAction", new {actionId = "one.filer.action.device.mount", path = "/ONE/devices/" + name});
        await RefreshDevices();
    }

    async Task UnmountSelectedDevice() {
        var item = Selected();
        if (Convert.ToBoolean(item["isCurrentDevice"])) throw new Exception("The current device cannot be unmounted.");
        string name = Program.Text(item, "name");
        await runtime.Call("filer:performAction", new {actionId = "one.filer.action.device.unmount", path = "/ONE/devices/" + name});
        await RefreshDevices();
    }

    async Task RefreshShares() {
        if (runtime == null || !runtime.Running) return;
        var pendingResp = (Dictionary<string, object>)await runtime.Call("folders:listPendingShares", new {});
        var mountedResp = (Dictionary<string, object>)await runtime.Call("folders:listMounted", new {});
        shares.Items.Clear();
        cachedPendingShares.Clear();

        var pendingList = pendingResp != null && pendingResp.ContainsKey("shares") ? pendingResp["shares"] as IList : null;
        if (pendingList != null) {
            foreach (Dictionary<string, object> item in pendingList) {
                cachedPendingShares.Add(item);
                var row = new ListViewItem("Pending") {Tag = item};
                row.SubItems.Add(Program.Text(item, "counterpartName"));
                row.SubItems.Add(Program.Text(item, "label"));
                row.SubItems.Add(Program.Text(item, "mode") == "write" ? "read & write (offer)" : "read-only (offer)");
                shares.Items.Add(row);
            }
        }
        var sharedList = mountedResp != null && mountedResp.ContainsKey("shared") ? mountedResp["shared"] as IList : null;
        if (sharedList != null) {
            foreach (Dictionary<string, object> item in sharedList) {
                var row = new ListViewItem("Shared") {Tag = item};
                string ownerText = Program.Text(item, "owner");
                row.SubItems.Add(ownerText.Length > 12 ? ownerText.Substring(0, 12) : ownerText);
                string label = Program.Text(item, "name");
                if (String.IsNullOrEmpty(label)) label = Program.Text(item, "folderKey");
                row.SubItems.Add(label);
                row.SubItems.Add("Mounted in /Freigaben");
                shares.Items.Add(row);
            }
        }
        var ownedList = mountedResp != null && mountedResp.ContainsKey("owned") ? mountedResp["owned"] as IList : null;
        if (ownedList != null) {
            foreach (Dictionary<string, object> item in ownedList) {
                var row = new ListViewItem("Owned") {Tag = item};
                row.SubItems.Add("Local (/Files)");
                string label = Program.Text(item, "name");
                if (String.IsNullOrEmpty(label)) label = Program.Text(item, "folderKey");
                row.SubItems.Add(label);
                row.SubItems.Add("Owned folder");
                shares.Items.Add(row);
            }
        }
    }

    Dictionary<string, object> SelectedPendingShare() {
        if (shares.SelectedItems.Count != 1) throw new Exception("Select a pending share offer first.");
        var item = shares.SelectedItems[0].Tag as Dictionary<string, object>;
        if (item == null || String.IsNullOrEmpty(Program.Text(item, "supplyKey"))) {
            throw new Exception("The selected row is not a pending incoming share offer.");
        }
        return item;
    }

    async Task AcceptSelectedPendingShare() {
        var item = SelectedPendingShare();
        string supplyKey = Program.Text(item, "supplyKey");
        string label = Program.Text(item, "label");
        await runtime.Call("folders:acceptPendingShare", new {supplyKey = supplyKey});
        await RefreshShares();
        tray.ShowBalloonTip(5000, "OneFiler Share Accepted", "Accepted '" + label + "'. It will mount under Freigaben as soon as sync completes.", ToolTipIcon.Info);
    }

    async Task DeclineSelectedPendingShare() {
        var item = SelectedPendingShare();
        string supplyKey = Program.Text(item, "supplyKey");
        await runtime.Call("folders:declinePendingShare", new {supplyKey = supplyKey});
        await RefreshShares();
    }

    async Task<Dictionary<string, object>> PromptCreateGroup() {
        using (var form = new Form {Text = "New Glue-Signed Group", Width = 470, Height = 230, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, StartPosition = FormStartPosition.CenterParent}) {
            var hint = new Label {
                Text = "Filer creates the canonical ONE Group and signs it with your Glue identity. Enter comma-separated Glue handles (e.g. armin, arne) or Person IDs.",
                Left = 14, Top = 12, Width = 426, Height = 38
            };
            var nameBox = new TextBox {Left = 125, Top = 60, Width = 310};
            var membersBox = new TextBox {Left = 125, Top = 96, Width = 310};
            var ok = new Button {Text = "Create & Sign", Left = 250, Top = 142, Width = 100, DialogResult = DialogResult.OK};
            var cancel = new Button {Text = "Cancel", Left = 358, Top = 142, Width = 77, DialogResult = DialogResult.Cancel};
            form.Controls.AddRange(new Control[] {
                hint,
                new Label {Text = "Group name:", Left = 14, Top = 63, Width = 105}, nameBox,
                new Label {Text = "Members:", Left = 14, Top = 99, Width = 105}, membersBox,
                ok, cancel
            });
            form.AcceptButton = ok;
            form.CancelButton = cancel;
            if (form.ShowDialog(this) != DialogResult.OK) return null;

            string name = nameBox.Text.Trim();
            if (String.IsNullOrEmpty(name)) throw new InvalidOperationException("Enter a group name.");
            var parts = membersBox.Text.Split(new[] {',', ';', ' ', '\t', '\r', '\n'}, StringSplitOptions.RemoveEmptyEntries);
            return (Dictionary<string, object>)await runtime.Call("folders:createGroup", new {name = name, members = parts});
        }
    }

    async Task CreateGroup() {
        var created = await PromptCreateGroup();
        if (created == null) return;
        string name = Program.Text(created, "name");
        var members = created.ContainsKey("members") ? created["members"] as IList : null;
        int count = members != null ? members.Count : 0;
        Notice("Created Glue-signed group \"" + name + "\" (" + count + " members).");
        await RefreshShares();
    }

    async Task ShareFolderWithGroup() {
        var mountedResp = (Dictionary<string, object>)await runtime.Call("folders:listMounted", new {});
        var groupsResp = (Dictionary<string, object>)await runtime.Call("folders:listGroups", new {});
        var ownedList = new List<Dictionary<string, object>>();
        var rawOwned = mountedResp != null && mountedResp.ContainsKey("owned") ? mountedResp["owned"] as IList : null;
        if (rawOwned != null) { foreach (Dictionary<string, object> o in rawOwned) ownedList.Add(o); }
        var groupsList = new List<Dictionary<string, object>>();
        var rawGroups = groupsResp != null && groupsResp.ContainsKey("groups") ? groupsResp["groups"] as IList : null;
        if (rawGroups != null) { foreach (Dictionary<string, object> g in rawGroups) groupsList.Add(g); }

        if (groupsList.Count == 0) {
            var answer = MessageBox.Show(this, "No groups exist yet. Create a new Glue-signed group now?", "No Groups Found", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (answer != DialogResult.Yes) return;
            var created = await PromptCreateGroup();
            if (created == null) return;
            groupsResp = (Dictionary<string, object>)await runtime.Call("folders:listGroups", new {});
            rawGroups = groupsResp != null && groupsResp.ContainsKey("groups") ? groupsResp["groups"] as IList : null;
            if (rawGroups != null) { foreach (Dictionary<string, object> g in rawGroups) groupsList.Add(g); }
            if (groupsList.Count == 0) return;
        }

        using (var form = new Form {Text = "Share Folder with Group", Width = 470, Height = 260, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, StartPosition = FormStartPosition.CenterParent}) {
            var folderBox = new ComboBox {Left = 125, Top = 18, Width = 310, DropDownStyle = ComboBoxStyle.DropDownList};
            foreach (var o in ownedList) {
                string label = Program.Text(o, "name");
                if (String.IsNullOrEmpty(label)) label = Program.Text(o, "folderKey");
                folderBox.Items.Add(label);
            }
            folderBox.Items.Add("Create new folder…");
            folderBox.SelectedIndex = 0;

            var newNameBox = new TextBox {Left = 125, Top = 52, Width = 310};
            var groupBox = new ComboBox {Left = 125, Top = 86, Width = 310, DropDownStyle = ComboBoxStyle.DropDownList};
            foreach (var g in groupsList) {
                var members = g.ContainsKey("members") ? g["members"] as IList : null;
                int count = members != null ? members.Count : 0;
                groupBox.Items.Add(Program.Text(g, "name") + " (" + count + " peers)");
            }
            groupBox.SelectedIndex = 0;

            var modeBox = new ComboBox {Left = 125, Top = 120, Width = 310, DropDownStyle = ComboBoxStyle.DropDownList};
            modeBox.Items.Add("Read-only");
            modeBox.Items.Add("Read & Write");
            modeBox.SelectedIndex = 0;

            var ok = new Button {Text = "Share", Left = 270, Top = 170, Width = 80, DialogResult = DialogResult.OK};
            var cancel = new Button {Text = "Cancel", Left = 355, Top = 170, Width = 80, DialogResult = DialogResult.Cancel};
            form.Controls.AddRange(new Control[] {
                new Label {Text = "Folder:", Left = 16, Top = 21, Width = 104}, folderBox,
                new Label {Text = "New name:", Left = 16, Top = 55, Width = 104}, newNameBox,
                new Label {Text = "Group:", Left = 16, Top = 89, Width = 104}, groupBox,
                new Label {Text = "Access:", Left = 16, Top = 123, Width = 104}, modeBox,
                ok, cancel
            });
            form.AcceptButton = ok; form.CancelButton = cancel;
            if (form.ShowDialog(this) != DialogResult.OK) return;

            var group = groupsList[groupBox.SelectedIndex];
            string groupIdHash = Program.Text(group, "groupIdHash");
            string groupName = Program.Text(group, "name");
            string mode = modeBox.SelectedIndex == 1 ? "write" : "read";

            if (folderBox.SelectedIndex < ownedList.Count) {
                var owned = ownedList[folderBox.SelectedIndex];
                string label = Program.Text(owned, "name");
                if (String.IsNullOrEmpty(label)) label = Program.Text(owned, "folderKey");
                await runtime.Call("folders:publishSupply", new {
                    kind = "folder",
                    folder = Program.Text(owned, "idHash"),
                    folderKey = Program.Text(owned, "folderKey"),
                    label = label,
                    mode = mode,
                    visibility = "known-key",
                    audience = new {type = "group", id = groupIdHash}
                });
                tray.ShowBalloonTip(5000, "Folder Shared", "Shared '" + label + "' with '" + groupName + "'.", ToolTipIcon.Info);
            } else {
                string newName = newNameBox.Text.Trim();
                if (String.IsNullOrEmpty(newName)) throw new Exception("Enter a folder name to create and share.");
                await runtime.Call("folders:createOwnedFolder", new {
                    name = newName,
                    supply = new {
                        mode = mode,
                        visibility = "known-key",
                        audience = new {type = "group", id = groupIdHash}
                    }
                });
                tray.ShowBalloonTip(5000, "Folder Created & Shared", "Created '/Files/" + newName + "' and shared it with '" + groupName + "'.", ToolTipIcon.Info);
            }
            await RefreshShares();
        }
    }

    async Task BindGitHubRepo() {
        var groupsResp = (Dictionary<string, object>)await runtime.Call("folders:listGroups", new {});
        var groupsList = new List<Dictionary<string, object>>();
        var rawGroups = groupsResp != null && groupsResp.ContainsKey("groups") ? groupsResp["groups"] as IList : null;
        if (rawGroups != null) { foreach (Dictionary<string, object> g in rawGroups) groupsList.Add(g); }

        using (var form = new Form {Text = "Share GitHub Repo as Filer Folder", Width = 500, Height = 355, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, StartPosition = FormStartPosition.CenterParent}) {
            var nameBox = new TextBox {Left = 135, Top = 18, Width = 330};
            var repoBox = new TextBox {Left = 135, Top = 52, Width = 330};
            var refBox = new TextBox {Left = 135, Top = 86, Width = 330, Text = "main"};
            var subpathBox = new TextBox {Left = 135, Top = 120, Width = 330};
            var tokenBox = new TextBox {Left = 135, Top = 154, Width = 330, UseSystemPasswordChar = true};

            var groupBox = new ComboBox {Left = 135, Top = 188, Width = 330, DropDownStyle = ComboBoxStyle.DropDownList};
            groupBox.Items.Add("Only me (private)");
            foreach (var g in groupsList) {
                var members = g.ContainsKey("members") ? g["members"] as IList : null;
                int count = members != null ? members.Count : 0;
                groupBox.Items.Add(Program.Text(g, "name") + " (" + count + " peers)");
            }
            groupBox.SelectedIndex = 0;

            var modeBox = new ComboBox {Left = 135, Top = 222, Width = 330, DropDownStyle = ComboBoxStyle.DropDownList};
            modeBox.Items.Add("Read-only");
            modeBox.Items.Add("Read & Write");
            modeBox.SelectedIndex = 0;

            var ok = new Button {Text = "Bind & Sync", Left = 285, Top = 270, Width = 90, DialogResult = DialogResult.OK};
            var cancel = new Button {Text = "Cancel", Left = 385, Top = 270, Width = 80, DialogResult = DialogResult.Cancel};
            form.Controls.AddRange(new Control[] {
                new Label {Text = "Folder name:", Left = 16, Top = 21, Width = 114}, nameBox,
                new Label {Text = "GitHub repo:", Left = 16, Top = 55, Width = 114}, repoBox,
                new Label {Text = "Branch / ref:", Left = 16, Top = 89, Width = 114}, refBox,
                new Label {Text = "Subpath (opt.):", Left = 16, Top = 123, Width = 114}, subpathBox,
                new Label {Text = "Token (opt.):", Left = 16, Top = 157, Width = 114}, tokenBox,
                new Label {Text = "Share with:", Left = 16, Top = 191, Width = 114}, groupBox,
                new Label {Text = "Access:", Left = 16, Top = 225, Width = 114}, modeBox,
                ok, cancel
            });
            form.AcceptButton = ok; form.CancelButton = cancel;
            if (form.ShowDialog(this) != DialogResult.OK) return;

            string remoteUrl = repoBox.Text.Trim();
            if (String.IsNullOrEmpty(remoteUrl)) throw new Exception("Enter a GitHub repository URL or owner/repo.");
            var payload = new Dictionary<string, object> {
                {"remoteUrl", remoteUrl},
                {"ref", String.IsNullOrWhiteSpace(refBox.Text) ? "main" : refBox.Text.Trim()},
                {"sync", true}
            };
            if (!String.IsNullOrWhiteSpace(nameBox.Text)) payload["name"] = nameBox.Text.Trim();
            if (!String.IsNullOrWhiteSpace(subpathBox.Text)) payload["subpath"] = subpathBox.Text.Trim();
            if (!String.IsNullOrWhiteSpace(tokenBox.Text)) payload["token"] = tokenBox.Text.Trim();
            if (groupBox.SelectedIndex > 0 && groupBox.SelectedIndex - 1 < groupsList.Count) {
                var group = groupsList[groupBox.SelectedIndex - 1];
                payload["supply"] = new Dictionary<string, object> {
                    {"mode", modeBox.SelectedIndex == 1 ? "write" : "read"},
                    {"visibility", "known-key"},
                    {"audience", new Dictionary<string, object> {{"type", "group"}, {"id", Program.Text(group, "groupIdHash")}}}
                };
            }
            var result = (Dictionary<string, object>)await runtime.Call("folders:bindGitRepo", payload);
            var syncResult = result != null && result.ContainsKey("syncResult") ? result["syncResult"] as Dictionary<string, object> : null;
            string commit = Program.Text(syncResult, "commitSha");
            if (commit.Length > 8) commit = commit.Substring(0, 8);
            tray.ShowBalloonTip(5000, "GitHub Repo Synced", "Synced commit " + commit + " into OneFiler.", ToolTipIcon.Info);
            await RefreshShares();
        }
    }

    async Task SyncGitHubFolder() {
        var listResp = (Dictionary<string, object>)await runtime.Call("folders:listGitBindings", new {});
        var bindings = new List<Dictionary<string, object>>();
        var rawBindings = listResp != null && listResp.ContainsKey("bindings") ? listResp["bindings"] as IList : null;
        if (rawBindings != null) { foreach (Dictionary<string, object> b in rawBindings) bindings.Add(b); }
        if (bindings.Count == 0) {
            MessageBox.Show(this, "Use 'Share GitHub Repo…' first to bind a GitHub repository to a Filer folder.", "No GitHub Folders Bound", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        using (var form = new Form {Text = "Sync GitHub Folder", Width = 480, Height = 195, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, StartPosition = FormStartPosition.CenterParent}) {
            var repoBox = new ComboBox {Left = 115, Top = 18, Width = 335, DropDownStyle = ComboBoxStyle.DropDownList};
            foreach (var b in bindings) {
                string sub = Program.Text(b, "subpath");
                repoBox.Items.Add(Program.Text(b, "remoteUrl") + "@" + Program.Text(b, "ref") + (String.IsNullOrEmpty(sub) ? "" : " /" + sub));
            }
            repoBox.SelectedIndex = 0;
            var tokenBox = new TextBox {Left = 115, Top = 54, Width = 335, UseSystemPasswordChar = true};
            var ok = new Button {Text = "Sync Now", Left = 275, Top = 105, Width = 85, DialogResult = DialogResult.OK};
            var cancel = new Button {Text = "Cancel", Left = 370, Top = 105, Width = 80, DialogResult = DialogResult.Cancel};
            form.Controls.AddRange(new Control[] {
                new Label {Text = "Repository:", Left = 16, Top = 21, Width = 94}, repoBox,
                new Label {Text = "Token (opt.):", Left = 16, Top = 57, Width = 94}, tokenBox,
                ok, cancel
            });
            form.AcceptButton = ok; form.CancelButton = cancel;
            if (form.ShowDialog(this) != DialogResult.OK) return;

            var payload = new Dictionary<string, object> {{"folder", Program.Text(bindings[repoBox.SelectedIndex], "folder")}};
            if (!String.IsNullOrWhiteSpace(tokenBox.Text)) payload["token"] = tokenBox.Text.Trim();
            var syncResult = (Dictionary<string, object>)await runtime.Call("folders:syncGitFolder", payload);
            bool changed = syncResult != null && syncResult.ContainsKey("changed") && Convert.ToBoolean(syncResult["changed"]);
            string commit = Program.Text(syncResult, "commitSha");
            if (commit.Length > 8) commit = commit.Substring(0, 8);
            tray.ShowBalloonTip(5000, changed ? "GitHub Folder Updated" : "Already Up to Date", "Commit " + commit + ".", ToolTipIcon.Info);
            await RefreshShares();
        }
    }

    async Task<Dictionary<string, object>> RunReleaseVerifier(string args) {
        string verifierPath = Path.Combine(Program.Bundle, "release-verifier.mjs");
        if (!File.Exists(verifierPath)) throw new Exception("Signed update verifier is missing from this installation.");
        string nodeExe = Path.Combine(Program.Bundle, "node.exe");
        var psi = new ProcessStartInfo(nodeExe, "\"" + verifierPath + "\" " + args) {
            WorkingDirectory = Program.Bundle,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        using (var proc = Process.Start(psi)) {
            string stdout = await proc.StandardOutput.ReadToEndAsync();
            string stderr = await proc.StandardError.ReadToEndAsync();
            await Task.Run(delegate { proc.WaitForExit(); });
            if (proc.ExitCode != 0) {
                throw new Exception(String.IsNullOrWhiteSpace(stderr) ? "Release verification failed." : stderr.Trim());
            }
            return Program.Parse(stdout.Trim());
        }
    }

    async Task CheckForUpdates() {
        string current = String.IsNullOrEmpty(Program.Version) ? "0.0.0" : Program.Version;
        var result = await RunReleaseVerifier("check \"" + current + "\"");
        string state = Program.Text(result, "status");
        string version = Program.Text(result, "version");
        if (state == "updateAvailable") {
            tray.ShowBalloonTip(6000, "OneFiler Update Available", "Verified release " + version + " is available. Open Updates to install.", ToolTipIcon.Info);
        } else {
            tray.ShowBalloonTip(4000, "OneFiler is Up to Date", "Running verified version " + current + " (latest " + version + ").", ToolTipIcon.Info);
        }
    }

    async Task DownloadAndInstallVerifiedUpdate() {
        string current = String.IsNullOrEmpty(Program.Version) ? "0.0.0" : Program.Version;
        string updatesDir = Path.Combine(profile, "updates");
        var result = await RunReleaseVerifier("download \"" + current + "\" \"" + updatesDir + "\"");
        string state = Program.Text(result, "status");
        string version = Program.Text(result, "version");
        if (state != "readyToInstall") {
            tray.ShowBalloonTip(4000, "OneFiler is Up to Date", "No newer verified release is available (latest " + version + ").", ToolTipIcon.Info);
            return;
        }
        string installerPath = Program.Text(result, "filePath");
        if (MessageBox.Show(
            "Verified OneFiler " + version + " installer downloaded (SHA-256 verified against pinned root " + Program.Text(result, "rootFingerprint") + "). Install now?",
            "Install Verified Update",
            MessageBoxButtons.OKCancel,
            MessageBoxIcon.Information
        ) != DialogResult.OK) return;
        Process.Start(installerPath);
        Quit();
    }

    async Task RenameDevice() {
        var item = Selected();
        using (var form = new Form {Text = "Rename device", Icon = Icon, Width = 420, Height = 145, StartPosition = FormStartPosition.CenterParent}) {
            var name = new TextBox {Left = 12, Top = 12, Width = 380, Text = Program.Text(item, "name"), MaxLength = 120};
            var save = new Button {Text = "Rename", Left = 290, Top = 50, DialogResult = DialogResult.OK};
            form.Controls.Add(name); form.Controls.Add(save); form.AcceptButton = save;
            if (form.ShowDialog(this) != DialogResult.OK) return;
            await runtime.Call("devices:renameDevice", new {deviceId = item["deviceId"], displayName = name.Text}); await RefreshDevices();
        }
    }

    async Task ForgetDevice() {
        var item = Selected();
        if (Convert.ToBoolean(item["isCurrentDevice"])) throw new Exception("The current device cannot be forgotten.");
        if (MessageBox.Show(this, "Forget this device from your inventory? This does not revoke access or erase its data.", "Forget device", MessageBoxButtons.OKCancel) != DialogResult.OK) return;
        await runtime.Call("devices:removeDevice", new {deviceId = item["deviceId"]}); await RefreshDevices();
    }

    void OpenFolder(string subfolder) {
        if (config == null) throw new Exception("Configure OneFiler first.");
        string target = Program.Text(config, "mountPoint");
        if (!String.IsNullOrEmpty(subfolder)) target = Path.Combine(target, subfolder);
        Process.Start("explorer.exe", "\"" + target + "\"");
    }

    void CancelGlueSignIn() {
        if (!signingInWithGlue) return;
        glueEnrollCancelled = true;
        try {
            if (glueEnrollProcess != null && !glueEnrollProcess.HasExited) {
                glueEnrollProcess.StandardInput.Close();
            }
        } catch {}
    }

    static string RandomHex(int byteLength) {
        byte[] bytes = new byte[byteLength];
        using (var rng = RandomNumberGenerator.Create()) {
            rng.GetBytes(bytes);
        }
        var sb = new StringBuilder(byteLength * 2);
        foreach (byte b in bytes) sb.Append(b.ToString("x2"));
        return sb.ToString();
    }

    async void BeginGlueSignIn() {
        if (signingInWithGlue || quitting) return;

        string defaultMount = config != null && !String.IsNullOrWhiteSpace(Program.Text(config, "mountPoint"))
            ? Program.Text(config, "mountPoint")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "OneFiler");
        string defaultHint = (config != null && !String.IsNullOrWhiteSpace(Program.Text(config, "glueApiBase")))
            ? ""
            : Environment.UserName.ToLowerInvariant();

        string loginHint = null;
        string mountPoint = null;
        using (var form = new Form {
            Text = "Sign in with glue.one",
            Icon = Icon,
            Width = 520,
            Height = 250,
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterScreen,
            MaximizeBox = false,
            MinimizeBox = false
        }) {
            form.Controls.Add(new Label {
                Text = "Enter your registered glue.one name. Your browser will open so you can approve this PC with your glue.one passkey and sync Bilder, Chats, and Files automatically.",
                Left = 14, Top = 12, Width = 478, Height = 44
            });
            form.Controls.Add(new Label {Text = "glue.one name", Left = 14, Top = 68, Width = 120});
            var hintField = new TextBox {Left = 140, Top = 64, Width = 350, Text = defaultHint};
            form.Controls.Add(hintField);

            form.Controls.Add(new Label {Text = "Files folder", Left = 14, Top = 106, Width = 120});
            var mountField = new TextBox {Left = 140, Top = 102, Width = 350, Text = defaultMount};
            form.Controls.Add(mountField);

            var continueButton = new Button {Text = "Continue", Left = 300, Top = 154, Width = 92, DialogResult = DialogResult.OK};
            var cancelButton = new Button {Text = "Cancel", Left = 400, Top = 154, Width = 90, DialogResult = DialogResult.Cancel};
            form.Controls.Add(continueButton);
            form.Controls.Add(cancelButton);
            form.AcceptButton = continueButton;
            form.CancelButton = cancelButton;
            form.Shown += delegate { hintField.Focus(); hintField.SelectAll(); };

            if (form.ShowDialog(Visible ? this : null) != DialogResult.OK) return;
            loginHint = hintField.Text.Trim();
            mountPoint = mountField.Text.Trim();
        }

        if (String.IsNullOrWhiteSpace(loginHint)) {
            MessageBox.Show("Enter your glue.one name (for example, gecko).", "Sign in with glue.one", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        if (String.IsNullOrWhiteSpace(mountPoint)) {
            MessageBox.Show("Choose a local folder for OneFiler.", "Sign in with glue.one", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        string stagingDir = Path.Combine(profile, "glue-" + Guid.NewGuid().ToString("N"));
        string storageSecret = RandomHex(32);
        string previousState = runtimeState;
        bool enrolled = false;
        signingInWithGlue = true;
        glueEnrollCancelled = false;
        UpdateStatus("Signing in with glue.one…");

        try {
            Directory.CreateDirectory(stagingDir);
            var info = new ProcessStartInfo(
                Path.Combine(Program.Bundle, "node.exe"),
                "\"" + Path.Combine(Program.Bundle, "host.mjs") + "\" --glue-enroll"
            ) {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                WorkingDirectory = Program.Bundle,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");

            var resultTcs = new TaskCompletionSource<Dictionary<string, object>>();
            var stderrLines = new StringBuilder();
            using (var proc = new Process {StartInfo = info, EnableRaisingEvents = true}) {
                glueEnrollProcess = proc;
                proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                    if (line.Data == null) return;
                    try {
                        var msg = Program.Parse(line.Data);
                        if (Program.Text(msg, "event") == "openAuthUrl") {
                            string authUrl = Program.Text(msg, "url");
                            if (!String.IsNullOrEmpty(authUrl)) {
                                BeginInvoke(new Action(delegate {
                                    try {
                                        Process.Start(new ProcessStartInfo(authUrl) {UseShellExecute = true});
                                        tray.ShowBalloonTip(6000, "OneFiler", "Approve OneFiler in your browser to finish signing in with glue.one.", ToolTipIcon.Info);
                                    } catch (Exception launchErr) {
                                        resultTcs.TrySetException(new Exception("Could not open your browser: " + launchErr.Message));
                                    }
                                }));
                            }
                            return;
                        }
                        if (msg.ContainsKey("success")) {
                            if (Convert.ToBoolean(msg["success"])) {
                                resultTcs.TrySetResult((Dictionary<string, object>)msg["result"]);
                            } else {
                                string errMsg = Program.Text(msg, "error");
                                resultTcs.TrySetException(new Exception(String.IsNullOrWhiteSpace(errMsg) ? "glue.one sign-in failed." : errMsg));
                            }
                        }
                    } catch (Exception parseErr) {
                        resultTcs.TrySetException(new Exception("Invalid response from glue.one enrollment helper: " + parseErr.Message));
                    }
                };
                proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                    if (line.Data != null && stderrLines.Length < 4000) stderrLines.AppendLine(line.Data);
                };
                proc.Exited += delegate {
                    if (!resultTcs.Task.IsCompleted) {
                        if (glueEnrollCancelled) resultTcs.TrySetCanceled();
                        else resultTcs.TrySetException(new Exception("glue.one enrollment ended unexpectedly."));
                    }
                };

                if (!proc.Start()) throw new Exception("Could not start the glue.one enrollment helper.");
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                proc.StandardInput.WriteLine(Program.Json(new {
                    directory = stagingDir,
                    loginHint,
                    storageSecret,
                    transport = "loopback"
                }));
                proc.StandardInput.Flush();

                var timeout = Task.Delay(TimeSpan.FromMinutes(5));
                if (await Task.WhenAny(resultTcs.Task, timeout) != resultTcs.Task) {
                    try { proc.StandardInput.Close(); } catch {}
                    throw new Exception("glue.one sign-in timed out after 5 minutes.");
                }
                Dictionary<string, object> result = await resultTcs.Task;
                try { proc.StandardInput.Close(); } catch {}
                await Task.Run(delegate { proc.WaitForExit(5000); });

                string email = Program.Text(result, "email");
                string handle = Program.Text(result, "handle");
                string instanceName = Program.Text(result, "instanceName");
                string apiBase = Program.Text(result, "apiBase");
                string commServerUrl = Program.Text(result, "commServerUrl");
                if (String.IsNullOrWhiteSpace(handle)) handle = loginHint;

                var nextConfig = new Dictionary<string, object> {
                    {"email", email},
                    {"secret", storageSecret},
                    {"name", handle},
                    {"instanceName", instanceName},
                    {"displayName", handle},
                    {"directory", stagingDir},
                    {"mountPoint", mountPoint},
                    {"commServerUrl", commServerUrl},
                    {"inviteUrlPrefix", "https://refinio.one/invite"},
                    {"glueApiBase", apiBase}
                };
                Program.Save(profile, nextConfig);
                config = nextConfig;
                enrolled = true;
            }

            await Run(Restart);
            tray.ShowBalloonTip(7000, "Connected to glue.one", "OneFiler is signed in as " + Program.Text(config, "email") + " and syncing to " + Program.Text(config, "mountPoint") + ".", ToolTipIcon.Info);
        } catch (TaskCanceledException) {
            UpdateStatus(runtime != null && runtime.Running ? "Running" : previousState);
        } catch (Exception error) {
            UpdateStatus(runtime != null && runtime.Running ? "Running" : previousState);
            if (!glueEnrollCancelled) {
                Notice("glue.one sign-in failed: " + error.Message);
            }
        } finally {
            glueEnrollProcess = null;
            signingInWithGlue = false;
            if (!enrolled) {
                try { if (Directory.Exists(stagingDir)) Directory.Delete(stagingDir, true); } catch {}
            }
        }
    }

    async void Quit() {
        if (busy || quitting) return;
        busy = true;
        try {
            CancelGlueSignIn();
            UpdateStatus("Stopping...");
            if (runtime != null) { await runtime.Stop(); runtime.Dispose(); }
            quitting = true;
            Close();
        }
        catch (Exception error) { Notice(error.Message); }
        finally { busy = false; }
    }
}
