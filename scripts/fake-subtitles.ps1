param([string]$Out = "$env:TEMP\subs-trace.tsv", [int]$X = 200, [int]$Y = 200, [int]$Hold = 2500)
# A fake film (1000x260 at X,Y): a moving picture with subtitles that change every $Hold ms,
# logged to $Out. Run beside: QT_LIVE_TRACE=1 QT_LIVE_RECT=200,200,1200,460 cargo test follows_a_region -- --ignored --nocapture
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$subs = @(
  "Where were you last night?",
  "I waited for you at the station`nuntil the last train left.",
  "I never said that",
  "to anyone, I promise.",
  "",
  "The bank is closed today.",
  "Can you hear me?",
  "We should leave before it gets dark.",
  "Stay close to me."
)
$form = New-Object Windows.Forms.Form
$form.FormBorderStyle = 'None'; $form.StartPosition = 'Manual'; $form.TopMost = $true
$form.Location = New-Object Drawing.Point($X, $Y); $form.Size = New-Object Drawing.Size(1000, 260)
$form.ShowInTaskbar = $false
$buffer = New-Object Drawing.Bitmap(1000, 260)
$box = New-Object Windows.Forms.PictureBox; $box.Dock = 'Fill'; $form.Controls.Add($box)
$font = New-Object Drawing.Font("Segoe UI", 26, [Drawing.FontStyle]::Bold)
$script:frame = 0; $script:index = -1; $script:changed = 0
$log = New-Object System.Collections.Generic.List[string]
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
$timer = New-Object Windows.Forms.Timer; $timer.Interval = 40
$timer.Add_Tick({
  $script:frame++
  $now = Now
  if ($script:index -lt 0 -or $now - $script:changed -ge $Hold) {
    $script:index++; $script:changed = $now
    if ($script:index -ge $subs.Count) { $timer.Stop(); $form.Close(); return }
    $log.Add("$now`t$($subs[$script:index] -replace "`n", ' / ')")
  }
  $g = [Drawing.Graphics]::FromImage($buffer)
  $g.TextRenderingHint = 'AntiAliasGridFit'
  # A picture that never stands still: drifting colours and shapes.
  $t = $script:frame / 25.0
  $g.Clear([Drawing.Color]::FromArgb(40 + [int](30 * [math]::Sin($t)), 60 + [int](40 * [math]::Sin($t * 0.7)), 90 + [int](50 * [math]::Cos($t * 0.5))))
  for ($i = 0; $i -lt 6; $i++) {
    $brush = New-Object Drawing.SolidBrush([Drawing.Color]::FromArgb(90, 120 + 20 * $i, 80 + 25 * $i, 160 - 15 * $i))
    $g.FillEllipse($brush, [int](500 + 420 * [math]::Sin($t * 0.6 + $i)), [int](60 + 50 * [math]::Cos($t * 0.9 + $i)), 160, 120)
    $brush.Dispose()
  }
  $text = $subs[$script:index]
  if ($text) {
    $format = New-Object Drawing.StringFormat; $format.Alignment = 'Center'; $format.LineAlignment = 'Far'
    $area = New-Object Drawing.RectangleF(0, 0, 1000, 235)
    $shadow = New-Object Drawing.RectangleF(2, 2, 1000, 235)
    $g.DrawString($text, $font, [Drawing.Brushes]::Black, $shadow, $format)
    $g.DrawString($text, $font, [Drawing.Brushes]::White, $area, $format)
  }
  $g.Dispose()
  $box.Image = $buffer; $box.Refresh()
})
$form.Add_Shown({ $timer.Start() })
[Windows.Forms.Application]::Run($form)
[IO.File]::WriteAllLines($Out, $log)
"$($log.Count) subtitles -> $Out"
