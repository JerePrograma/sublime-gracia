#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName = 'Instalar')]
param(
    [Parameter(ParameterSetName = 'Instalar')]
    [string]$Repositorio,
    [Parameter(ParameterSetName = 'Instalar')][string]$NodeHome = $env:NODE_HOME,
    [Parameter(Mandatory, ParameterSetName = 'Ejecutar')]
    [ValidateSet('Aplicacion', 'Tunel')][string]$Servicio
)

$ErrorActionPreference = 'Stop'
$base = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Scalaris\SublimeGracia'
$configFile = Join-Path $base 'inicio.json'
$powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

function Test-Agenda {
    try {
        $respuesta = Invoke-RestMethod -Uri 'http://127.0.0.1:4187/api/health' -TimeoutSec 2
        $catalogo = Invoke-RestMethod -Uri 'http://127.0.0.1:4187/api/catalog' -TimeoutSec 2
        return ($respuesta.ok -eq $true -and $null -ne $catalogo.treatments -and $null -ne $catalogo.slots)
    } catch { return $false }
}

function Test-Supervisor([string]$Nombre) {
    $mutex = $null
    if (![Threading.Mutex]::TryOpenExisting("Local\SublimeGracia-$sid-$Nombre", [ref]$mutex)) { return $false }
    $mutex.Dispose()
    return $true
}

if ($Servicio) {
    $nuevo = $false
    $mutex = [Threading.Mutex]::new($true, "Local\SublimeGracia-$sid-$Servicio", [ref]$nuevo)
    if (!$nuevo) { $mutex.Dispose(); return }
    try {
        $config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
        $env:NODE_HOME = $config.NodeHome
        $version = Join-Path (Join-Path $base 'versiones') $config.Revision
        $ultimoError = Join-Path $base ("ultimo-error-$Servicio.txt")
        while ($true) {
            try {
                if ($Servicio -eq 'Aplicacion') {
                    & (Join-Path $PSScriptRoot 'Iniciar-SublimeGracia.ps1') -Revision $config.Revision -Repositorio $version
                } elseif ((Test-Supervisor 'Aplicacion') -and (Test-Agenda)) {
                    & (Join-Path $PSScriptRoot 'cloudflare-tunnel.ps1')
                    if ($LASTEXITCODE -ne 0) { throw "cloudflared finalizo con codigo $LASTEXITCODE." }
                }
            } catch {
                [IO.File]::WriteAllText($ultimoError, "$(Get-Date -Format s) $($_.Exception.Message)")
            }
            Start-Sleep -Seconds 10
        }
    } finally {
        $mutex.ReleaseMutex()
        $mutex.Dispose()
    }
    return
}

if (!$Repositorio) { $Repositorio = Join-Path $PSScriptRoot '..\..' }
$repo = (Resolve-Path -LiteralPath $Repositorio).Path
$revision = & git -C $repo rev-parse --verify 'HEAD^{commit}'
if ($LASTEXITCODE -ne 0 -or $revision -notmatch '^[0-9a-f]{40}$') { throw 'No se pudo identificar el commit de la aplicacion.' }
if ($NodeHome) { $env:NODE_HOME = (Resolve-Path -LiteralPath $NodeHome).Path }
$anterior = if (Test-Path -LiteralPath $configFile) { Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json }
$activa = Test-Supervisor 'Aplicacion'
if ($activa -and $anterior.Revision -ne $revision) {
    throw 'Hay otra version ejecutandose. Cierre los supervisores de Sublime Gracia antes de instalar una nueva revision.'
}
if (!$activa) {
    & (Join-Path $PSScriptRoot 'Iniciar-SublimeGracia.ps1') -Repositorio $repo -Revision $revision -Configurar
}
if (!(Test-Path -LiteralPath (Join-Path $base 'tunnel\token.dpapi'))) {
    & (Join-Path $PSScriptRoot 'cloudflare-tunnel.ps1') -Configure
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo configurar el token de Cloudflare.' }
}

# Keep the startup scripts in the user profile even when the source checkout moves.
$scripts = 'Instalar.ps1', 'Iniciar-SublimeGracia.ps1', 'cloudflare-tunnel.ps1'
$hashes = foreach ($nombre in $scripts) { (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $nombre)).Hash }
$sha = [Security.Cryptography.SHA256]::Create()
try { $lote = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes(($hashes -join '')))).Replace('-', '') }
finally { $sha.Dispose() }
$destino = Join-Path (Join-Path $base 'arranque') $lote
[void][IO.Directory]::CreateDirectory($destino)
foreach ($nombre in $scripts) {
    $origen = Join-Path $PSScriptRoot $nombre
    $copia = Join-Path $destino $nombre
    if (!(Test-Path -LiteralPath $copia)) { Copy-Item -LiteralPath $origen -Destination $copia }
    if ((Get-FileHash -LiteralPath $origen).Hash -ne (Get-FileHash -LiteralPath $copia).Hash) { throw "Copia local invalida: $nombre" }
}
$configNueva = @{ Revision = $revision; NodeHome = $env:NODE_HOME } | ConvertTo-Json
$temporal = Join-Path $base ([IO.Path]::GetRandomFileName())
try {
    [IO.File]::WriteAllText($temporal, $configNueva, [Text.UTF8Encoding]::new($true))
    if (Test-Path -LiteralPath $configFile) {
        [IO.File]::Replace($temporal, $configFile, [System.Management.Automation.Language.NullString]::Value)
    } else { [IO.File]::Move($temporal, $configFile) }
} finally { if ([IO.File]::Exists($temporal)) { [IO.File]::Delete($temporal) } }

$inicio = [Environment]::GetFolderPath('Startup')
if (!$inicio) { throw 'Windows no devolvio la carpeta Inicio de este usuario.' }
[void][IO.Directory]::CreateDirectory($inicio)
$shell = New-Object -ComObject WScript.Shell
foreach ($nombre in 'Aplicacion', 'Tunel') {
    $ruta = Join-Path $inicio "Sublime Gracia - $nombre.lnk"
    $acceso = $shell.CreateShortcut($ruta)
    $descripcion = "Sublime Gracia | $nombre | Inicio local"
    if ((Test-Path -LiteralPath $ruta) -and $acceso.Description -ne $descripcion) { throw "Hay otro acceso directo con el nombre $ruta." }
    $acceso.Description = $descripcion
    $acceso.TargetPath = $powershellExe
    $acceso.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "{0}" -Servicio {1}' -f (Join-Path $destino 'Instalar.ps1'), $nombre
    $acceso.WorkingDirectory = $destino
    $acceso.Save()
    if (!(Test-Supervisor $nombre)) { Start-Process -FilePath $powershellExe -ArgumentList $acceso.Arguments -WindowStyle Hidden }
}
for ($intento = 0; $intento -lt 30; $intento++) {
    if ((Test-Supervisor 'Aplicacion') -and (Test-Supervisor 'Tunel') -and (Test-Agenda)) {
        Write-Host 'Agenda activa en 127.0.0.1:4187. El conector intenta conectarse a Cloudflare.'
        return
    }
    Start-Sleep -Seconds 1
}
throw "El inicio local no se pudo verificar. Revise los archivos ultimo-error en $base."
