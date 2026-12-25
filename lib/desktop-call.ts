import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
class AppActivator {}
[ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
  void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string app, [MarshalAs(UnmanagedType.LPWStr)] string args, uint options, out uint pid);
}
public static class DotWindow {
  [DllImport("ole32.dll")] static extern int CoAllowSetForegroundWindow([MarshalAs(UnmanagedType.IUnknown)] object obj, IntPtr reserved);
  public static void Open() {
    var activation = (IApplicationActivationManager)new AppActivator();
    CoAllowSetForegroundWindow(activation, IntPtr.Zero);
    uint pid;
    activation.ActivateApplication("OpenAI.Codex_2p2nqsd0c76g0!App", "codex://dots", 0, out pid);
  }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  public static bool Unlocked() {
    IntPtr desktop = OpenInputDesktop(0, false, 0x0100);
    if (desktop == IntPtr.Zero) return false;
    CloseDesktop(desktop);
    return true;
  }
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint rights, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)] static extern int GetPackageFamilyName(IntPtr process, ref uint length, StringBuilder name);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static bool IsCodex(IntPtr window) {
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    IntPtr process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return false;
    try {
      uint length = 128;
      StringBuilder name = new StringBuilder((int)length);
      return GetPackageFamilyName(process, ref length, name) == 0 && name.ToString() == "OpenAI.Codex_2p2nqsd0c76g0";
    } finally { CloseHandle(process); }
  }
}
'@
$button = [System.Windows.Automation.ControlType]::Button
$element = [System.Windows.Automation.AutomationElement]
$buttons = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, $button)
$scope = [System.Windows.Automation.TreeScope]::Descendants
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$start = @('Start call','Начать звонок','Начать вызов')
$active = @('Hang up','Завершить звонок','Завершить вызов','Положить трубку')
$names = foreach ($label in ($start + $active)) {
  [System.Windows.Automation.PropertyCondition]::new($element::NameProperty, $label)
}
$controls = [System.Windows.Automation.AndCondition]::new($buttons, [System.Windows.Automation.OrCondition]::new([System.Windows.Automation.Condition[]]$names))
if (![DotWindow]::Unlocked()) { return 'locked' }
$target = [IntPtr]::Zero
[DotWindow]::Open()
$clock = [Diagnostics.Stopwatch]::StartNew()
$initial = [DotWindow]::GetForegroundWindow()
while ($clock.ElapsedMilliseconds -lt 9000) {
  Start-Sleep -Milliseconds 200
  $front = [DotWindow]::GetForegroundWindow()
  if ($front -ne $initial -and ![DotWindow]::IsCodex($front)) { return 'focus-lost' }
  $windows = @(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | ForEach-Object {
    $hw = $_.MainWindowHandle
    if ($hw -ne [IntPtr]::Zero -and [DotWindow]::IsCodex($hw) -and [DotWindow]::IsWindowVisible($hw) -and ![DotWindow]::IsIconic($hw)) { $hw }
  })
  if ($windows.Count -gt 1) { return 'ambiguous' }
  if ($windows.Count -ne 1) { continue }
  $window = $windows[0]
  if ($target -ne [IntPtr]::Zero -and $window -ne $target) { return 'focus-lost' }
  $target = $window
  try {
    $root = $element::FromHandle($window)
    $found = @()
    foreach ($control in $root.FindAll($scope, $controls)) {
      if ($control.Current.IsOffscreen) { continue }
      if ($control.Current.Name -in $active) { return 'active' }
      if ($control.Current.Name -notin $start -or !$control.Current.IsEnabled) { continue }
      $parent = $control
      for ($i = 0; $parent -and $i -lt 30; $i++) {
        $classes = $parent.Current.ClassName -split '\s+'
        if ('shell-header-controls' -in $classes) {
          $found += $control
          break
        }
        $parent = $walker.GetParent($parent)
      }
    }
    if ($found.Count -eq 0) { continue }
    if ($found.Count -ne 1) { return 'ambiguous' }
    $call = $found[0]
    $toggle = $null
    if (!$call.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) { return 'unavailable' }
    if ($toggle.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off) { return 'active' }
    if ($call.Current.Name -notin $start -or !$call.Current.IsEnabled -or $call.Current.IsOffscreen) { continue }
    if ([DotWindow]::GetForegroundWindow() -ne $front -or ![DotWindow]::Unlocked()) { return 'focus-lost' }
    if (!$dial) { return 'ready' }
    if (![DotWindow]::IsCodex($target) -or [DotWindow]::IsIconic($target) -or ![DotWindow]::IsWindowVisible($target)) { return 'not-visible' }
    if ($toggle.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off) { return 'active' }
  } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
  $toggle.Toggle()
  return 'requested'
}
if ($target -eq [IntPtr]::Zero) { return 'not-visible' }
return 'unavailable'
`;

export async function desktopCall(dial: boolean, signal: AbortSignal) {
  if (process.platform !== "win32") return "unsupported";
  const exe = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const source = "$dial = " + (dial ? "$true" : "$false") + "\n" + script;
  const { stdout } = await execute(
    exe,
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(source, "utf16le").toString("base64"),
    ],
    { windowsHide: true, signal, timeout: 15000 },
  );
  return stdout.trim();
}
