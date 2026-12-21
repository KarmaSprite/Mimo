# Collect local notices for the production dependency trees. No dependency is downloaded here.
param([Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
$notices=[ordered]@{}
$names=[System.Collections.Generic.List[string]]::new()
function Add-MimoNotice($Name,$License,$Folder) {
    $ids=@()
    $files=Get-ChildItem -LiteralPath $Folder -File | Where-Object { $_.Name -match '^(LICEN[SC]E|COPYING|NOTICE|UNLICENSE)([._-].*)?$' -and $_.Length -lt 150000 }
    foreach ($f in $files) {
        $body=[IO.File]::ReadAllText($f.FullName).Trim()
        if (!$body -or $body.Contains([char]0)) {continue}
        $hash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($body))).Substring(0,16)
        $notices[$hash]=$body
        $ids+=$hash
    }
    $names.Add("$Name   $License   $ids")
}
Push-Location $Source
try {
    $tree=cargo tree --locked --offline -p deskplan --edges normal --prefix none --format '{p}' | Sort-Object -Unique
    if ($LASTEXITCODE) {throw 'cargo tree failed'}
    $rust=cargo metadata --format-version 1 --locked --offline --filter-platform x86_64-pc-windows-msvc |ConvertFrom-Json
    if ($LASTEXITCODE) {throw 'cargo metadata failed'}
    foreach ($pkg in $rust.packages) {
        $full=$pkg.name+' v'+$pkg.version
        if ($pkg.source -and $tree -contains $full) {
            Add-MimoNotice $full $pkg.license (Split-Path -Parent $pkg.manifest_path)
        }
    }
    $web=Get-Content -Raw -Encoding utf8 ./package-lock.json | ConvertFrom-Json -AsHashtable
    foreach ($entry in $web.packages.GetEnumerator()) {
        if ($entry.Key -and !$entry.Value.dev -and (Test-Path -LiteralPath $entry.Key -PathType Container)) {
            Add-MimoNotice (($entry.Key -split 'node_modules/')[-1]+' v'+$entry.Value.version) $entry.Value.license $entry.Key
        }
    }
    $display=$web.version -replace '-alpha\.(\d+)$','（α$1）'
    $output=@("mimo $display / Windows x64",'Third-party components from the locked dependency trees. Some dependencies are optional.','')
    $output+=@($names|Sort-Object -Unique)
    foreach ($item in $notices.GetEnumerator()) {
        $output+=@('',('==== '+$item.Key+' ===='),$item.Value)
    }
    [IO.File]::WriteAllLines($Destination,[string[]]$output)
    "Components $($names.Count), distinct notice files $($notices.Count)"
} finally {Pop-Location}
