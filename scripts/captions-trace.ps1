param([int]$Seconds = 40, [string]$Out = "$env:TEMP\captions-trace.tsv")
# Polls Windows Live Captions' text every 150 ms (like `listen` in capture.rs) and
# writes "ms<TAB>text" each time it changes (Unix ms). Play speech meanwhile, then
# replay the trace: QT_CAPTIONS_TRACE=<file> cargo test replays_a_captions_trace -- --ignored --nocapture
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class W { [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); }
"@
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
$h = [W]::FindWindow("LiveCaptionsDesktopWindow", [NullString]::Value)
if ($h -eq [IntPtr]::Zero) { Start-Process "$env:WINDIR\System32\LiveCaptions.exe"; Start-Sleep 4; $h = [W]::FindWindow("LiveCaptionsDesktopWindow", [NullString]::Value) }
if ($h -eq [IntPtr]::Zero) { "no captions window"; exit 1 }
$win = [System.Windows.Automation.AutomationElement]::FromHandle($h)
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, "CaptionsTextBlock")
$last = $null; $end = (Now) + $Seconds * 1000
$lines = New-Object System.Collections.Generic.List[string]
while ((Now) -lt $end) {
  $el = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $text = if ($el) { $el.Current.Name } else { "" }
  if ($text -ne $last) { $last = $text; $lines.Add("$(Now)`t$($text -replace "`r?`n", ' ')") }
  Start-Sleep -Milliseconds 150
}
[IO.File]::WriteAllLines($Out, $lines)
"$($lines.Count) changes -> $Out"
