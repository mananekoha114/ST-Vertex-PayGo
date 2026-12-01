# Installation logic lives in scripts/install.mjs. Keep all arguments intact.
$ErrorActionPreference = 'Stop'
$installerArgs = @($args)
$helpRequested = $installerArgs -ccontains '--help' -or $installerArgs -ccontains '-h'
$nodeExe = $null
$useElectronNode = $false
$nodeCommand = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($nodeCommand) {
    $nodeVersion = & $nodeCommand.Source --version 2>$null
    if ($LASTEXITCODE -eq 0 -and "$nodeVersion" -match '^v(\d+)\.' -and [int]$Matches[1] -ge 20) {
        $nodeExe = $nodeCommand.Source
    }
}
if (-not $nodeExe) {
    $hostArg = $env:PAYGO_HOST
    for ($i = 0; $i -lt $installerArgs.Count - 1; $i++) {
        if ($installerArgs[$i] -ceq '--host') { $hostArg = $installerArgs[$i + 1] }
    }
    $candidates = @()
    if ($hostArg) {
        $candidates += (Join-Path $hostArg 'Luker.exe'), (Join-Path $hostArg '..\..\Luker.exe')
    }
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\luker-desktop\Luker.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\Luker\Luker.exe')
    }
    foreach ($pf in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ($pf) { $candidates += (Join-Path $pf 'Luker\Luker.exe'), (Join-Path $pf 'luker-desktop\Luker.exe') }
    }
    foreach ($hive in @('HKCU:', 'HKLM:')) {
        $regPath = "$hive\Software\Microsoft\Windows\CurrentVersion\Uninstall\8fe6e67c-5eb5-57fb-8642-49d8ee257d23"
        $uninstall = (Get-ItemProperty -LiteralPath $regPath -Name UninstallString -ErrorAction SilentlyContinue).UninstallString
        if ($uninstall -match '^(?:"([^"]+)"|([^\s]+?\.(?:exe|cmd)))') {
            $exePath = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
            $candidates += (Join-Path ([IO.Path]::GetDirectoryName($exePath)) 'Luker.exe')
        }
    }
    $prevElectronNode = $env:ELECTRON_RUN_AS_NODE
    try {
        $env:ELECTRON_RUN_AS_NODE = '1'
        foreach ($cand in $candidates) {
            if ($cand -and (Test-Path -LiteralPath $cand -PathType Leaf)) {
                $ver = (& $cand --version 2>&1 | Out-String).Trim()
                if ($LASTEXITCODE -eq 0 -and "$ver" -match '^v(\d+)\.' -and [int]$Matches[1] -ge 20) {
                    $nodeExe = $cand
                    $useElectronNode = $true
                    break
                }
            }
        }
    } finally {
        if ($null -eq $prevElectronNode) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
        else { $env:ELECTRON_RUN_AS_NODE = $prevElectronNode }
    }
}
if (-not $nodeExe) {
    if ($helpRequested) {
        Write-Output "Usage: .\install.ps1 --host PATH [options]`nRequires an existing host environment and Node.js 20 or newer.`nOptions: --host PATH, --branch NAME, --local-source PATH, --config PATH,`n         --data-root PATH, --plugins-path PATH, --extensions-path PATH,`n         --update, --replace-modified, --dry-run, --help"
        exit 0
    }
    [Console]::Error.WriteLine('Node.js 20 or newer is required; use the existing host environment.')
    exit 1
}
$scriptPath = Join-Path $PSScriptRoot 'scripts/install.mjs'
if ($useElectronNode) {
    $prevElectronNode = $env:ELECTRON_RUN_AS_NODE
    try {
        $env:ELECTRON_RUN_AS_NODE = '1'
        & $nodeExe $scriptPath @installerArgs 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($_.Exception.Message) }
            else { Write-Host "$_" }
        }
    } finally {
        if ($null -eq $prevElectronNode) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
        else { $env:ELECTRON_RUN_AS_NODE = $prevElectronNode }
    }
} else {
    & $nodeExe $scriptPath @installerArgs
}
exit $LASTEXITCODE
