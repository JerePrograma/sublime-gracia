#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName = 'Preparar')]
param(
    [string]$Repositorio,
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string]$Revision,
    [Parameter(ParameterSetName = 'Preparar')][switch]$SoloPreparar,
    [Parameter(ParameterSetName = 'Configurar')][switch]$Configurar
)

$ErrorActionPreference = 'Stop'
$puerto = 4187
$destino = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Scalaris\SublimeGracia'
$datos = Join-Path $destino 'datos'
$secreto = Join-Path $destino 'panel.dpapi'
if (!$Repositorio) { $Repositorio = Join-Path $PSScriptRoot '..\..' }
$repo = (Resolve-Path -LiteralPath $Repositorio).Path
$gitTrust = 'safe.directory=' + $repo.Replace('\', '/')
if (!$Revision) {
    $Revision = & git -c $gitTrust -C $repo rev-parse --verify 'HEAD^{commit}'
    if ($LASTEXITCODE -ne 0 -or $Revision -notmatch '^[0-9a-fA-F]{40}$') {
        throw 'No se pudo resolver HEAD a un commit de Git.'
    }
}
$version = Join-Path (Join-Path $destino 'versiones') $Revision
$marca = Join-Path $version 'preparado.txt'
$pathAnterior = $env:PATH
$proceso = $null
$lock = $null
$buildLock = $null

function Get-ClavePlano([Security.SecureString]$Clave) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Clave)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Get-ClavePanel {
    if (Test-Path -LiteralPath $secreto) {
        return (Get-Content -LiteralPath $secreto -Raw).Trim() | ConvertTo-SecureString
    }
    $primera = Read-Host 'Defini una clave para el panel (12 a 512 caracteres)' -AsSecureString
    $segunda = Read-Host 'Repeti la clave' -AsSecureString
    $texto = Get-ClavePlano $primera
    if ($texto.Length -lt 12 -or $texto.Length -gt 512 -or $texto -cne $texto.Trim() -or $texto -cne (Get-ClavePlano $segunda)) {
        throw 'Las claves deben coincidir, tener entre 12 y 512 caracteres y empezar y terminar sin espacios.'
    }
    $temporal = Join-Path $destino ('panel-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporal, (ConvertFrom-SecureString $primera))
        [IO.File]::Move($temporal, $secreto)
    } finally {
        if (Test-Path -LiteralPath $temporal) { Remove-Item -LiteralPath $temporal }
    }
    return $primera
}

try {
    [IO.Directory]::CreateDirectory($datos) | Out-Null
    if (!$SoloPreparar) {
        try {
            $lock = [IO.File]::Open((Join-Path $destino 'iniciar.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        } catch [IO.IOException] {
            throw 'Otra instancia esta iniciando o ejecutando Sublime Gracia, o el bloqueo local no esta disponible.'
        }
    }

    $candidatos = @()
    if ($env:NODE_HOME) { $candidatos += Join-Path $env:NODE_HOME 'node.exe' }
    $candidatos += @((Get-Command node.exe -All -ErrorAction SilentlyContinue | ForEach-Object Source))
    $node = $null
    foreach ($ruta in $candidatos) {
        if (!(Test-Path -LiteralPath $ruta -PathType Leaf)) { continue }
        $cli = Join-Path (Split-Path $ruta) 'node_modules\npm\bin\npm-cli.js'
        if ((& $ruta --version) -eq 'v24.18.0' -and (Test-Path -LiteralPath $cli -PathType Leaf)) {
            $node = $ruta
            $npm = $cli
            break
        }
    }
    if (!$node) { throw 'Se requiere Node.js 24.18.0 para Windows con npm.' }
    $env:PATH = (Split-Path $node) + [IO.Path]::PathSeparator + $env:PATH

    if (!(Test-Path -LiteralPath $marca -PathType Leaf)) {
        $buildLock = [IO.File]::Open((Join-Path $destino "preparar-$Revision.lock"), 'OpenOrCreate', 'ReadWrite', 'None')
        $archivo = Join-Path $destino ('codigo-' + [guid]::NewGuid().ToString('N') + '.zip')
        try {
            & git -c $gitTrust -C $repo archive --format=zip -o $archivo $Revision
            if ($LASTEXITCODE -ne 0) { throw 'Git no pudo exportar el commit solicitado.' }
            [IO.Directory]::CreateDirectory($version) | Out-Null
            Expand-Archive -LiteralPath $archivo -DestinationPath $version -Force
        } finally {
            if (Test-Path -LiteralPath $archivo) { Remove-Item -LiteralPath $archivo }
        }
        Push-Location -LiteralPath $version
        try {
            & $node $npm ci --include=dev --no-audit --no-fund --fetch-retries=2
            if ($LASTEXITCODE -ne 0) { throw 'Fallo npm ci. Se puede reintentar ejecutando el iniciador de nuevo.' }
            & $node $npm test
            if ($LASTEXITCODE -ne 0) { throw 'Fallaron las pruebas de la aplicacion.' }
            & $node $npm run build
            if ($LASTEXITCODE -ne 0) { throw 'Fallo la compilacion.' }
            [IO.File]::WriteAllText($marca, $Revision)
        } finally { Pop-Location }
        $buildLock.Dispose()
        $buildLock = $null
    }
    if ($SoloPreparar) { Write-Host "Version preparada: $Revision"; return }
    if ($Configurar) {
        $clave = Get-ClavePanel
        $clave.Dispose()
        Write-Host 'La aplicacion y la clave del panel quedaron preparadas para esta cuenta de Windows.'
        return
    }

    $sonda = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $puerto)
    try { $sonda.Start() } catch { throw "El puerto local $puerto esta ocupado o no esta disponible." }
    finally { $sonda.Stop() }

    $clave = Get-ClavePanel
    $inicio = New-Object Diagnostics.ProcessStartInfo
    $inicio.FileName = $node
    $inicio.Arguments = 'server/index.ts'
    $inicio.WorkingDirectory = $version
    $inicio.UseShellExecute = $false
    $inicio.CreateNoWindow = $true
    $inicio.EnvironmentVariables['NODE_ENV'] = 'production'
    $inicio.EnvironmentVariables['HOST'] = '127.0.0.1'
    $inicio.EnvironmentVariables['PORT'] = [string]$puerto
    $inicio.EnvironmentVariables['DATABASE_PATH'] = Join-Path $datos 'salon.sqlite'
    $inicio.EnvironmentVariables['SECURE_COOKIES'] = 'true'
    $inicio.EnvironmentVariables['ADMIN_PASSWORD'] = Get-ClavePlano $clave
    try { $proceso = [Diagnostics.Process]::Start($inicio) }
    finally { $inicio.EnvironmentVariables.Remove('ADMIN_PASSWORD'); $clave.Dispose() }

    $url = "http://127.0.0.1:$puerto"
    $listo = $false
    for ($intento = 0; $intento -lt 25; $intento++) {
        if ($proceso.HasExited) { throw "El servidor termino al arrancar (codigo $($proceso.ExitCode))." }
        try {
            $salud = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 2
            if ($salud.ok -eq $true -and !$proceso.HasExited) { $listo = $true; break }
        } catch { }
        Start-Sleep -Milliseconds 400
    }
    if (!$listo) { throw 'La API no respondio con una base disponible.' }
    Write-Host "Sublime Gracia activo en $url. Mantene esta ventana abierta mientras atiende el tunel."
    while (!$proceso.WaitForExit(1000)) { }
    if ($proceso.ExitCode -ne 0) { throw "El servidor se detuvo (codigo $($proceso.ExitCode))." }
} finally {
    if ($null -ne $proceso) {
        try { if (!$proceso.HasExited) { $proceso.Kill(); $proceso.WaitForExit() } }
        finally { $proceso.Dispose() }
    }
    if ($null -ne $buildLock) { $buildLock.Dispose() }
    if ($null -ne $lock) { $lock.Dispose() }
    $env:PATH = $pathAnterior
}
