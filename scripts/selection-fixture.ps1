#requires -Version 7.2
# Isolated foreground fixture for the ignored Rust UI Automation integration test.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$sample = (Get-Content -LiteralPath "$PSScriptRoot/../examples/acceptance.json" -Encoding UTF8 -Raw |
    ConvertFrom-Json).cases | Where-Object id -EQ 'M05'
$form = [Windows.Forms.Form]::new()
$form.Text = 'DeskPlan · 合成通知选区测试（若未激活请点标题栏）'
$form.Width = 570
$form.Height = 160
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$field = [Windows.Forms.TextBox]::new()
$field.Dock = 'Fill'
$field.Multiline = $true
$field.Text = '前缀' + $sample.action_or_input + '后缀'
$form.Controls.Add($field)
$password = [Windows.Forms.TextBox]::new()
$password.UseSystemPasswordChar = $true
$password.Text = 'fixture only'
$password.Dock = 'Bottom'
$form.Controls.Add($password)
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 100
$elapsed = [Diagnostics.Stopwatch]::StartNew()
$phase = [pscustomobject]@{ Step = 0 }
$timer.Add_Tick({
    if ($elapsed.Elapsed.TotalSeconds -gt 25) { $form.Close(); return }
    if ($form -ne [Windows.Forms.Form]::ActiveForm) { return }
    switch ($phase.Step) {
        0 {
            $null = $field.Focus()
            $field.Select(2, $sample.action_or_input.Length)
        }
        1 { $field.Select(2, 0) }
        2 {
            $null = $password.Focus()
            $password.SelectAll()
        }
        default { $form.Close(); return }
    }
    $phase.Step++
    $timer.Interval = 2000
    [Console]::Out.WriteLine($form.Handle.ToInt64())
    [Console]::Out.Flush()
})
$form.Add_Shown({
    $form.BringToFront()
    $form.Activate()
    $timer.Start()
})
try { [Windows.Forms.Application]::Run($form) }
finally { $timer.Dispose(); $form.Dispose() }
