#requires -Version 7.2
param(
    [string]$Source = 'target\g08',
    [string]$Destination = 'release\mimo-0.1.0-preview',
    [string]$Compiler = '..\.toolchain\nsis-3.13\makensis.exe'
)
$ErrorActionPreference='Stop'
$payload=(Resolve-Path -LiteralPath $Source).Path
$nsis=(Resolve-Path -LiteralPath $Compiler).Path
$revision=(Get-Content -LiteralPath "$payload\commit.txt" -Raw).Trim()
if ($revision -notmatch '^[a-f0-9]{40}$') {throw 'Missing source revision'}
if (Test-Path -LiteralPath $Destination) {throw 'Choose an unused output directory'}
$out=(New-Item -ItemType Directory -Path $Destination).FullName
$portable=(New-Item -ItemType Directory -Path "$payload\bundle-$([guid]::NewGuid())").FullName
$note=@"
mimo 0.1.0  |  Windows x64  |  本地预览
构建源码 $revision

仅供本人验收。需要 Microsoft Edge WebView2 运行时。先彻底退出旧版本，一次运行一份。
便携版请完整解压到可写目录，保留 portable.flag，再运行 mimo.exe。
安装版请从开始菜单打开 mimo 预览版。只为当前用户安装，无需管理员权限。
初次可跳过引导直接写。按 Alt + Q 快记，遇到冲突可在设置改键。关闭窗口会留在托盘。
主窗「悬浮窗」和托盘单击打开小窗。点时间开始或暂停，点箭头展开双栏。设置 → 外观与桌面可调玻璃通透度。
退出请从设置页底部或托盘选择「彻底退出」。有未保存内容时，先处理草稿再退出。

便携数据在同目录的 data 和 webview。安装版使用 %LOCALAPPDATA%\local.deskplan.desktop.preview，与开发版隔离。
卸载预览版保留数据。设置中可手动创建、校验和恢复备份。遮挡和备份均为明文，请妥善保管。
默认仅本地。请勿填入个人密钥或使用私密内容验收。Windows 听写由用户按 Win + H 主动启动，需要联网。
便携版用应用内提醒，安装版需系统允许通知。游戏、跨屏、麦克风等兼容性待复核。可在设置中导入本地课表文件，实际学校导出样本待验证。
本构建未签名，未正式交测。不要上传或转发。第三方组件清单见 THIRD-PARTY.txt。
"@
Set-Content -Encoding utf8BOM -LiteralPath "$portable\README.txt" -Value $note
foreach ($file in 'mimo.exe','THIRD-PARTY.txt') {
    Copy-Item -LiteralPath "$payload\$file" -Destination $portable
}
Set-Content -LiteralPath "$portable\portable.flag" -Value 'mimo' -Encoding ascii
$zip="$out\mimo-0.1.0-preview-x64-portable.zip"
$exe="$out\mimo-0.1.0-preview-x64-setup.exe"
$previousTemp=$env:TEMP
$previousTmp=$env:TMP
try {
    $stage=(New-Item -ItemType Directory -Path (Join-Path $env:TEMP "mimo-setup-$([guid]::NewGuid())")).FullName
    $env:TMP=$env:TEMP=$stage
    $setup=Join-Path $stage 'mimo-setup.exe'
    & $nsis /INPUTCHARSET UTF8 /V2 "/DPAYLOAD=$portable" "/DOUTPUT=$setup" "$PSScriptRoot\mimo.nsi"
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath $setup)) {throw "NSIS failed $LASTEXITCODE"}
    Copy-Item -LiteralPath $setup -Destination $exe
} finally {
    $env:TEMP=$previousTemp
    $env:TMP=$previousTmp
}
Compress-Archive -LiteralPath $portable\mimo.exe,$portable\README.txt,$portable\THIRD-PARTY.txt,$portable\portable.flag -DestinationPath $zip
$hashes=Get-FileHash -LiteralPath $zip,$exe
$hashes | ForEach-Object { $_.Hash+'  '+[IO.Path]::GetFileName($_.Path) } | Set-Content -LiteralPath "$out\SHA256SUMS.txt" -Encoding ascii
Get-Content -LiteralPath "$out\SHA256SUMS.txt"
