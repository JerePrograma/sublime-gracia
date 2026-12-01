#requires -Version 5.1
[CmdletBinding()]
param([string]$Repositorio)
$ErrorActionPreference = 'Stop'
if (!$Repositorio) { $Repositorio = Join-Path $PSScriptRoot '..\..' }
$repo = (Resolve-Path -LiteralPath $Repositorio).Path
$gitTrust = 'safe.directory=' + $repo.Replace('\', '/')
$revision = & git -c $gitTrust -C $repo rev-parse --verify 'HEAD^{commit}'
if ($LASTEXITCODE -ne 0 -or $revision -notmatch '^[0-9a-f]{40}$') { throw 'No se pudo verificar la revision de Git.' }

$base = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Scalaris\SublimeGracia'
$configPath = Join-Path $base 'inicio.json'
$config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
if ($config.Revision -notmatch '^[0-9a-f]{40}$') { throw 'La instalacion local no tiene una revision valida.' }
$env:NODE_HOME = $config.NodeHome
$node = Join-Path $env:NODE_HOME 'node.exe'
$dbPath = Join-Path $base 'datos\salon.sqlite'
$dbTool = Join-Path $PSScriptRoot 'upgrade-db.mjs'
$release = Join-Path (Join-Path $base 'versiones') $revision
$shellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
$ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

function Get-ServiceDefinition([string]$Name) {
    $startup = [Environment]::GetFolderPath('Startup')
    $linkPath = Join-Path $startup "Sublime Gracia - $Name.lnk"
    if (![IO.File]::Exists($linkPath)) { throw "Falta el acceso de Inicio de $Name." }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($linkPath)
    $root = Join-Path $base 'arranque'
    if ($link.TargetPath -ine $shellExe -or $link.Description -cne "Sublime Gracia | $Name | Inicio local" -or
        [IO.Path]::GetDirectoryName($link.WorkingDirectory) -ine $root -or
        [IO.Path]::GetFileName($link.WorkingDirectory) -notmatch '^[A-Fa-f0-9]{64}$') { throw "Acceso de Inicio inesperado: $Name." }
    $script = Join-Path $link.WorkingDirectory 'Instalar.ps1'
    $expected = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "{0}" -Servicio {1}' -f $script,$Name
    if ($link.Arguments -ine $expected -or ![IO.File]::Exists($script)) { throw "El acceso $Name no apunta al supervisor instalado." }
    return @{ Name = $Name; Arguments = $expected; WorkingDirectory = $link.WorkingDirectory }
}

function Get-LaunchArguments([string]$CommandLine) {
    # Windows PowerShell 5.1 Start-Process can append a space after the last argument.
    return ($CommandLine -replace '^\s*(?:"[^"]+"|\S+)\s+', '').Trim()
}

function Get-Controllers($Definition) {
    $found = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' AND SessionId=$sessionId" | Where-Object {
        $_.ExecutablePath -ieq $shellExe -and (Get-LaunchArguments $_.CommandLine) -ieq $Definition.Arguments
    })
    if ($found.Count -gt 1) { throw "Hay varios supervisores para $($Definition.Name)." }
    if (!$found.Count) {
        $mutex = $null
        if ([Threading.Mutex]::TryOpenExisting("Local\SublimeGracia-$ownerSid-$($Definition.Name)", [ref]$mutex)) {
            $mutex.Dispose()
            throw "El supervisor de $($Definition.Name) esta activo pero no se pudo identificar su proceso."
        }
    }
    foreach ($item in $found) {
        if ((Invoke-CimMethod -InputObject $item -MethodName GetOwnerSid).Sid -ne $ownerSid) { throw 'El supervisor pertenece a otro usuario.' }
        $process = Get-Process -Id $item.ProcessId -ErrorAction Stop
        [void]$process.Handle
        if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $item.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 10) { throw 'Cambio la identidad del supervisor.' }
        $process
    }
}

function Stop-OwnedService($Definition) {
    foreach ($controller in @(Get-Controllers $Definition)) {
        # Pin the OS handles and check the parent, executable, arguments and
        # start time. Never select application processes for termination by name alone.
        $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($controller.Id) AND SessionId=$sessionId" | Where-Object { $_.Name -in 'node.exe','cloudflared.exe' })
        $handles = @()
        foreach ($child in $children) {
            $arguments = Get-LaunchArguments $child.CommandLine
            if ($Definition.Name -eq 'Aplicacion') { $owned = $child.ExecutablePath -ieq $node -and $arguments -ceq 'server/index.ts' }
            else { $owned = $child.Name -ieq 'cloudflared.exe' -and $arguments -ceq 'tunnel --no-autoupdate run' }
            $childStart = $child.CreationDate.ToUniversalTime()
            if (!$owned -or $childStart -lt $controller.StartTime.ToUniversalTime().AddMilliseconds(-10)) { throw 'El proceso hijo no coincide con Sublime Gracia.' }
            $process = Get-Process -Id $child.ProcessId -ErrorAction Stop
            [void]$process.Handle
            if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $childStart).TotalMilliseconds) -gt 10) { throw 'Cambio la identidad del proceso hijo.' }
            $handles += $process
        }
        foreach ($process in @($controller) + $handles) {
            try {
                if (!$process.HasExited) { $process.Kill() }
                if (!$process.WaitForExit(8000)) { throw "No se detuvo $($Definition.Name)." }
            } finally { $process.Dispose() }
        }
    }
}

function Start-OwnedService($Definition) {
    $running = Get-Controllers $Definition
    if ($running) { $running.Dispose() } else {
        Start-Process -FilePath $shellExe -ArgumentList $Definition.Arguments -WorkingDirectory $Definition.WorkingDirectory -WindowStyle Hidden
    }
}

function Wait-Agenda([string]$ExpectedRevision) {
    $index = Join-Path (Join-Path (Join-Path $base 'versiones') $ExpectedRevision) 'dist\index.html'
    $asset = [regex]::Match([IO.File]::ReadAllText($index), '/assets/[^"\s]+\.js').Value
    if (!$asset) { throw 'El frontend compilado carece de su archivo JavaScript.' }
    $detail = ''
    for ($i = 0; $i -lt 25; $i++) {
        try {
            $health = Invoke-RestMethod 'http://127.0.0.1:4187/api/health' -TimeoutSec 2
            $html = (Invoke-WebRequest 'http://127.0.0.1:4187/panel' -UseBasicParsing -TimeoutSec 2).Content
            if ($health.ok -ne $true) { $detail = 'La API no confirmo el acceso a la base.' }
            elseif (!$html.Contains($asset)) { $detail = "El panel no sirve el archivo esperado $asset." }
            else {
                $running = Get-Controllers $app
                if ($running) { $running.Dispose(); return }
                $detail = 'La API respondio pero falta el supervisor de la aplicacion.'
            }
        } catch { $detail = $_.Exception.Message }
        Start-Sleep -Milliseconds 500
    }
    throw "No se pudo verificar la agenda local para $ExpectedRevision. $detail"
}

function Set-Revision([string]$Sha) {
    $config.Revision = $Sha
    $temp = Join-Path $base ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temp, ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($true))
        [IO.File]::Replace($temp, $configPath, [System.Management.Automation.Language.NullString]::Value)
    } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
}

$lock = [IO.File]::Open((Join-Path $base 'actualizar.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $app = Get-ServiceDefinition 'Aplicacion'
    $tunnel = Get-ServiceDefinition 'Tunel'
    $previous = $config.Revision
    if ($previous -ne $revision) {
        & (Join-Path $PSScriptRoot 'Iniciar-SublimeGracia.ps1') -Repositorio $repo -Revision $revision -SoloPreparar
        # Identify both supervisors before interrupting either service.
        foreach ($definition in $app, $tunnel) {
            $running = Get-Controllers $definition
            if ($running) { $running.Dispose() }
        }
        $snapshot = Join-Path (Join-Path $base 'respaldos') ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($snapshot)
        $switched = $false
        try {
            Stop-OwnedService $tunnel
            Stop-OwnedService $app
            $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 4187)
            try { $probe.Start() } finally { $probe.Stop() }
            & $node $dbTool prepare $dbPath $snapshot $release
            if ($LASTEXITCODE -ne 0) { throw 'Fallo el respaldo o el ensayo de la migracion.' }
            Write-Host "Respaldo SQLite verificado: $snapshot\respaldo.sqlite"
            Set-Revision $revision
            $switched = $true
            Start-OwnedService $app
            Wait-Agenda $revision
        } catch {
            $failure = $_
            try {
                if ($switched) {
                    Stop-OwnedService $app
                    $state = & $node $dbTool check-rollback $dbPath $snapshot
                    if ($LASTEXITCODE -ne 0) { throw "Revision manual requerida. El tunel sigue detenido. Respaldo: $snapshot" }
                    if ($state -eq 'migrada-sin-cambios') {
                        $restore = Join-Path $snapshot 'restauracion.sqlite'
                        [IO.File]::Copy((Join-Path $snapshot 'respaldo.sqlite'), $restore, $false)
                        [IO.File]::Replace($restore, $dbPath, (Join-Path $snapshot 'version-detenida.sqlite'))
                    } elseif ($state -ne 'original') { throw "Estado SQLite no reconocido. Respaldo: $snapshot" }
                    Set-Revision $previous
                }
                Start-OwnedService $app
                Wait-Agenda $previous
                Start-OwnedService $tunnel
            } catch { throw "Error original: $($failure.Exception.Message) Recuperacion: $($_.Exception.Message)" }
            throw $failure
        }
    } else {
        Start-OwnedService $app
        Wait-Agenda $revision
    }
    Start-OwnedService $tunnel
    Write-Host "Agenda local activa. Revision $revision. El tunel esta iniciando."
} finally { $lock.Dispose() }
