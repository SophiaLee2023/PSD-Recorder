// PSD Recorder Setup: installs or removes the plugin and its panel. Everything it needs is embedded, see
// tools/build-installer.sh. C# 5, because it is built with the compiler that is part of Windows.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("PSD Recorder Setup")]
[assembly: AssemblyProduct("PSD Recorder")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class Program
{
    const string Relaunched = "/relaunched";

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            if (!args.Contains(Relaunched)) { Relaunch(args); return; }
            bool admin = new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
            if (!admin) throw new InvalidOperationException("Setup needs administrator rights.");
            Application.Run(new SetupForm(new Installer(), args.Contains("/uninstall")));
        }
        catch (Exception e)
        {
            MessageBox.Show(e.Message, "PSD Recorder Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    // Continues as administrator, from a local copy: network and WSL folders may be out of reach for an
    // administrator, and the uninstaller could not delete itself.
    static void Relaunch(string[] args)
    {
        string copy = Path.Combine(Path.GetTempPath(), "PSDRecorderSetup", Installer.SetupName);
        Directory.CreateDirectory(Path.GetDirectoryName(copy));
        try { File.Copy(Application.ExecutablePath, copy, true); }
        catch (IOException) { throw new InvalidOperationException("Setup is already running."); }
        try
        {
            Process.Start(new ProcessStartInfo(copy, string.Join(" ", args.Concat(new[] { Relaunched })))
                { UseShellExecute = true, Verb = "runas" });
        }
        catch (Win32Exception e)
        {
            if (e.NativeErrorCode != 1223) throw;       // 1223: the user said no
        }
    }
}

public class Installer
{
    public const string SetupName = "setup.exe";
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\PSDRecorder";

    // What versions from before the project was renamed left behind.
    const string OldUninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Timelapse";
    string OldOwnFolder { get { return Path.Combine(ProgramFiles, "Timelapse"); } }
    string OldPanelFolder { get { return Path.Combine(CommonFiles, @"Adobe\CEP\extensions\com.canvastimelapse"); } }
    static string OldPluginFolder(string photoshop) { return Path.Combine(photoshop, @"Plug-ins\Generator\canvas-timelapse"); }

    // Fields, so that the tests can use other places.
    public string ProgramFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
    public string CommonFiles = Environment.GetFolderPath(Environment.SpecialFolder.CommonProgramFilesX86);
    public RegistryKey Registry = Microsoft.Win32.Registry.LocalMachine;

    string OwnFolder { get { return Path.Combine(ProgramFiles, "PSD Recorder"); } }
    string PanelFolder { get { return Path.Combine(CommonFiles, @"Adobe\CEP\extensions\com.psdrecorder"); } }
    static string PluginFolder(string photoshop) { return Path.Combine(photoshop, @"Plug-ins\Generator\psd-recorder"); }

    public static bool IsPhotoshop(string folder) { return File.Exists(Path.Combine(folder, "Photoshop.exe")); }

    // Photoshop in its usual place, and wherever the plugin was installed before.
    public List<string> FindPhotoshops()
    {
        var found = new List<string>();
        string adobe = Path.Combine(ProgramFiles, "Adobe");
        if (Directory.Exists(adobe)) found.AddRange(Directory.GetDirectories(adobe, "Adobe Photoshop*"));
        foreach (string name in new[] { UninstallKey, OldUninstallKey })
        {
            using (RegistryKey key = Registry.OpenSubKey(name))
            {
                if (key != null) found.AddRange((string[])key.GetValue("Targets", new string[0]));
            }
        }
        return found.Where(IsPhotoshop).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    public void Install(IList<string> photoshops, Action<int, string> report)
    {
        Assembly self = Assembly.GetExecutingAssembly();
        string[] files = self.GetManifestResourceNames().Where(n => n.StartsWith("plugin/")).ToArray();
        int done = 0, total = photoshops.Count * files.Length + 2;
        Action<string> step = text => report(100 * done++ / total, text);

        foreach (string photoshop in photoshops)
        {
            Replace(PluginFolder(photoshop), folder =>
            {
                foreach (string name in files)
                {
                    step("Adding the plugin to " + Path.GetFileName(photoshop) + "...");
                    string file = Path.Combine(folder, name.Substring("plugin/".Length).Replace('/', '\\'));
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    using (Stream from = self.GetManifestResourceStream(name))
                    using (Stream to = File.Create(file)) from.CopyTo(to);
                }
            });
        }

        step("Adding the panel...");
        Replace(PanelFolder, folder =>
        {
            using (var zip = new ZipArchive(self.GetManifestResourceStream("panel.zxp"))) zip.ExtractToDirectory(folder);
        });

        step("Finishing...");
        Directory.CreateDirectory(OwnFolder);
        string setup = Path.Combine(OwnFolder, SetupName);
        File.Copy(self.Location, setup, true);
        using (RegistryKey key = Registry.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", "PSD Recorder");
            key.SetValue("DisplayVersion", self.GetName().Version.ToString(3));
            key.SetValue("Publisher", "PSD Recorder");
            key.SetValue("DisplayIcon", setup);
            key.SetValue("UninstallString", "\"" + setup + "\" /uninstall");
            key.SetValue("EstimatedSize", (int)(new FileInfo(setup).Length / 512), RegistryValueKind.DWord);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            key.SetValue("Targets", photoshops.ToArray(), RegistryValueKind.MultiString);
        }
        RemoveOld();
        report(100, "");
    }

    public void Uninstall(Action<int, string> report)
    {
        report(0, "Removing...");
        foreach (string photoshop in FindPhotoshops()) Delete(PluginFolder(photoshop));
        RemoveOld();
        report(40, "Removing...");
        Delete(PanelFolder);
        report(80, "Removing...");
        Delete(OwnFolder);
        Registry.DeleteSubKeyTree(UninstallKey, false);
        report(100, "");
    }

    // Both versions at once would capture everything twice.
    void RemoveOld()
    {
        foreach (string photoshop in FindPhotoshops()) Delete(OldPluginFolder(photoshop));
        Delete(OldPanelFolder);
        Delete(OldOwnFolder);
        Registry.DeleteSubKeyTree(OldUninstallKey, false);
    }

    // Prepares the new folder first and swaps it in at the end, so a failure leaves the old one working.
    // Temporary folders are two levels up, where Photoshop doesn't look for plugins or panels.
    static void Replace(string folder, Action<string> fill)
    {
        string parent = Path.GetDirectoryName(folder), name = Path.GetFileName(folder);
        string added = Path.Combine(Path.GetDirectoryName(parent), name + ".new");
        string old = Path.Combine(Path.GetDirectoryName(parent), name + ".old");
        Directory.CreateDirectory(parent);
        Delete(added);
        Delete(old);
        try
        {
            Directory.CreateDirectory(added);
            fill(added);
            bool existed = Directory.Exists(folder);
            if (existed) Retry(() => Directory.Move(folder, old));
            try { Retry(() => Directory.Move(added, folder)); }
            catch
            {
                if (existed) Directory.Move(old, folder);
                throw;
            }
        }
        catch
        {
            try { Delete(added); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            throw;
        }
        try { Delete(old); } catch (IOException) { } catch (UnauthorizedAccessException) { }     // next time
    }

    static void Delete(string folder)
    {
        if (Directory.Exists(folder)) Retry(() => Directory.Delete(folder, true));
    }

    // Virus scanners and Explorer may hold on to files for a moment.
    static void Retry(Action action)
    {
        for (int attempt = 1; ; attempt++)
        {
            try { action(); return; }
            catch (IOException) { if (attempt == 8) throw; }
            catch (UnauthorizedAccessException) { if (attempt == 8) throw; }
            Thread.Sleep(250);
        }
    }
}

public class SetupForm : Form
{
    readonly Installer installer;
    readonly bool uninstall;
    readonly Label heading = new Label(), text = new Label(), status = new Label();
    readonly CheckedListBox list = new CheckedListBox();
    readonly LinkLabel browse = new LinkLabel();
    readonly ProgressBar progress = new ProgressBar();
    readonly Button action = new Button(), close = new Button();
    bool working;

    public SetupForm(Installer installer, bool uninstall)
    {
        this.installer = installer;
        this.uninstall = uninstall;
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Segoe UI", 9);
        Text = "PSD Recorder Setup";
        Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
        ClientSize = new Size(480, 330);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.White;

        var picture = new PictureBox { Bounds = new Rectangle(24, 24, 48, 48), SizeMode = PictureBoxSizeMode.Zoom,
            Image = new Icon(Assembly.GetExecutingAssembly().GetManifestResourceStream("setup.ico"), 48, 48).ToBitmap() };
        heading.SetBounds(86, 20, 370, 30);
        heading.Font = new Font("Segoe UI Semibold", 14);
        text.SetBounds(88, 54, 368, 64);
        list.SetBounds(90, 124, 366, 76);
        list.CheckOnClick = true;
        list.BorderStyle = BorderStyle.FixedSingle;
        list.IntegralHeight = false;
        browse.SetBounds(88, 204, 368, 20);
        browse.Text = "Photoshop is somewhere else...";
        status.SetBounds(88, 146, 368, 22);
        progress.SetBounds(90, 170, 366, 18);

        var footer = new Panel { Bounds = new Rectangle(0, 274, 480, 56), BackColor = SystemColors.Control };
        action.SetBounds(276, 14, 88, 28);
        close.SetBounds(372, 14, 88, 28);
        footer.Controls.AddRange(new Control[] { action, close });
        Controls.AddRange(new Control[] { picture, heading, text, list, browse, status, progress, footer });
        ResumeLayout(false);

        browse.LinkClicked += (s, e) => Browse();
        list.ItemCheck += (s, e) => action.Enabled = list.CheckedItems.Count + (e.NewValue == CheckState.Checked ? 1 : -1) > 0;
        action.Click += async (s, e) => await Run();
        close.Click += (s, e) => Close();
        FormClosing += (s, e) => e.Cancel = working;
        AcceptButton = action;
        CancelButton = close;
        ShowStart();
    }

    void ShowStart()
    {
        list.Visible = browse.Visible = !uninstall;
        status.Visible = progress.Visible = false;
        close.Text = "Cancel";
        if (uninstall)
        {
            heading.Text = "Remove PSD Recorder?";
            text.Text = "The plugin and its panel are removed from Photoshop. Your recordings and videos are kept.";
            action.Text = "Remove";
            return;
        }
        heading.Text = "Install PSD Recorder";
        action.Text = "Install";
        action.Enabled = false;
        foreach (string folder in installer.FindPhotoshops()) list.Items.Add(folder, true);
        text.Text = list.Items.Count > 0
            ? "Records a timelapse of your canvas while you work in Photoshop.\n\nInstall for:"
            : "Photoshop was not found in its usual place. Choose its folder below.";
    }

    void Browse()
    {
        using (var dialog = new FolderBrowserDialog { Description = "Choose the folder that contains Photoshop.exe",
            ShowNewFolderButton = false })
        {
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            if (!Installer.IsPhotoshop(dialog.SelectedPath))
                MessageBox.Show(this, "There is no Photoshop.exe in this folder.", Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
            else if (!list.Items.Contains(dialog.SelectedPath))
                list.Items.Add(dialog.SelectedPath, true);
        }
    }

    public async Task Run()
    {
        List<string> targets = list.CheckedItems.Cast<string>().ToList();
        working = true;
        list.Visible = browse.Visible = false;
        status.Visible = progress.Visible = true;
        action.Enabled = close.Enabled = false;
        heading.Text = uninstall ? "Removing PSD Recorder" : "Installing PSD Recorder";
        text.Text = "";
        var report = new Progress<KeyValuePair<int, string>>(p => { progress.Value = p.Key; status.Text = p.Value; });
        Action<int, string> tell = (percent, what) => ((IProgress<KeyValuePair<int, string>>)report)
            .Report(new KeyValuePair<int, string>(percent, what));
        try
        {
            await Task.Run(() => { if (uninstall) installer.Uninstall(tell); else installer.Install(targets, tell); });
            ShowDone();
        }
        catch (Exception e) { ShowError(e.Message); }
        working = false;
        close.Enabled = true;
        close.Focus();
    }

    void ShowDone()
    {
        status.Visible = progress.Visible = action.Visible = false;
        close.Text = "Close";
        heading.Text = uninstall ? "PSD Recorder was removed" : "PSD Recorder is installed";
        text.Height = 200;
        bool open = Process.GetProcessesByName("Photoshop").Any(p => p.MainWindowHandle != IntPtr.Zero);
        text.Text = uninstall ? "Your recordings and videos were kept." + (open ? "\n\nRestart Photoshop to finish." : "")
            : "1.  " + (open ? "Restart" : "Start") + " Photoshop.\n\n" +
              "2.  Open the panel: Window > Extensions > Recorder.\n\n" +
              "If the panel says \"Not connected\", turn on\nPreferences > Plug-ins > Enable Generator.";
    }

    void ShowError(string message)
    {
        status.Visible = progress.Visible = false;
        heading.Text = uninstall ? "Could not remove it" : "Could not install";
        text.Height = 200;
        text.Text = message + "\n\nClose Photoshop and try again.";
        action.Text = "Try Again";
        action.Enabled = true;
        close.Text = "Close";
    }
}
