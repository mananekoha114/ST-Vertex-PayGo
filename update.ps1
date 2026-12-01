# Generated from bootstrap.ps1 by scripts/sync-update-launchers.mjs; do not edit directly.
# A complete script block must arrive before Invoke-Expression can execute it.
& {
    $ErrorActionPreference = 'Stop'
    $forwardArgs = @('--update') + @($args)
    if ($forwardArgs -ccontains '--help' -or $forwardArgs -ccontains '-h') {
        Write-Output 'Usage: .\update.ps1 [update options]'
        Write-Output 'Updates an existing PayGo installation. Requires Node.js 20+ and Git. PAYGO_HOST selects the host; PAYGO_BRANCH overrides the installed branch.'
        Write-Output 'PAYGO_INSTALLER_REF selects the installer branch/tag (default: main).'
        $global:LASTEXITCODE = 0
        return
    }
    $tempDirectory = $null
    $tempBase = $null
    $tempCreated = $false
    $installerExit = $null
    try {
        $nodeExe = $null
        $useElectronNode = $false
        $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($node) {
            $version = & $node.Source --version 2>$null
            if ($LASTEXITCODE -eq 0 -and "$version" -match '^v(\d+)\.' -and [int]$Matches[1] -ge 20) {
                $nodeExe = $node.Source
            }
        }
        if (-not $nodeExe) {
            $hostArg = $env:PAYGO_HOST
            for ($i = 0; $i -lt $forwardArgs.Count - 1; $i++) {
                if ($forwardArgs[$i] -ceq '--host') { $hostArg = $forwardArgs[$i + 1] }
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
        if (-not $nodeExe) { throw 'Node.js 20 or newer is required.' }
        $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $git) { throw 'Git is required.' }
        $installerRef = $env:PAYGO_INSTALLER_REF
        if ([string]::IsNullOrEmpty($installerRef)) { $installerRef = 'main' }
        if ($installerRef -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]*$' -or $installerRef.Contains('..')) { throw 'Invalid PAYGO_INSTALLER_REF.' }
        $tempBase = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) 'paygo-bootstrap'))
        [IO.Directory]::CreateDirectory($tempBase) | Out-Null
        if ((Get-Item -LiteralPath $tempBase).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe temporary directory.' }
        $tempDirectory = [IO.Path]::GetFullPath((Join-Path $tempBase ('run.' + [Guid]::NewGuid().ToString('N'))))
        New-Item -ItemType Directory -Path $tempDirectory | Out-Null
        $tempCreated = $true
        $source = Join-Path $tempDirectory 'source'
        # Capture clone diagnostics without exposing credential-bearing environment messages.
        Write-Host 'Downloading the PayGo updater...'
        $previousPreference = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $cloneOutput = & $git.Source clone --depth 1 --single-branch --branch $installerRef -- https://github.com/mananekoha114/ST-Vertex-PayGo.git $source 2>&1
        $cloneExit = $LASTEXITCODE
        $ErrorActionPreference = $previousPreference
        if ($cloneExit -ne 0) { throw 'Unable to download the PayGo installer.' }
        $onlineScript = Join-Path $source 'scripts/install-online.mjs'
        if ($useElectronNode) {
            $prevElectronNode = $env:ELECTRON_RUN_AS_NODE
            $previousPreference = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $env:ELECTRON_RUN_AS_NODE = '1'
                & $nodeExe $onlineScript @forwardArgs 2>&1 | ForEach-Object {
                    if ($_ -is [System.Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($_.Exception.Message) }
                    else { Write-Host "$_" }
                }
                $installerExit = $LASTEXITCODE
            } finally {
                $ErrorActionPreference = $previousPreference
                if ($null -eq $prevElectronNode) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
                else { $env:ELECTRON_RUN_AS_NODE = $prevElectronNode }
            }
        } else {
            & $nodeExe $onlineScript @forwardArgs
            $installerExit = $LASTEXITCODE
        }
        $global:LASTEXITCODE = $installerExit
        if ($installerExit -ne 0) { throw "PayGo installer failed (exit $installerExit)." }
    } catch {
        if (-not $installerExit -or $installerExit -eq 0) { $global:LASTEXITCODE = 1 }
        throw
    } finally {
        if ($tempCreated -and $tempDirectory -and $tempBase) {
            $fullDirectory = [IO.Path]::GetFullPath($tempDirectory)
            $basePrefix = [IO.Path]::GetFullPath($tempBase).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
            if ($fullDirectory.StartsWith($basePrefix, [StringComparison]::OrdinalIgnoreCase) -and
                [IO.Path]::GetFileName($fullDirectory) -match '^run\.[0-9a-f]{32}$' -and
                (Test-Path -LiteralPath $fullDirectory)) {
                try {
                    Remove-Item -LiteralPath $fullDirectory -Recurse -Force
                } catch {
                    Write-Warning 'Unable to clean the temporary installer directory.'
                }
            }
        }
    }
} @args
