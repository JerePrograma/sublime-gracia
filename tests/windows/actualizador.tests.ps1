#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$shellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if ($PSVersionTable.PSEdition -ne 'Desktop') {
    & $shellExe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $PSCommandPath
    exit $LASTEXITCODE
}

# Load the production matcher without executing the updater or reading the installed application.
$source = Join-Path $PSScriptRoot '..\..\deploy\windows\Actualizar.ps1'
$errors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$null, [ref]$errors)
if ($errors) { throw $errors[0].Message }
foreach ($name in 'Get-LaunchArguments', 'Get-Controllers') {
    $definition = $tree.Find({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }, $false)
    if (!$definition) { throw "Falta $name en el actualizador." }
    . ([scriptblock]::Create($definition.Extent.Text))
}

$folder = Join-Path ([IO.Path]::GetTempPath()) ('Sublime  Gracia ' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($folder)
$script = Join-Path $folder 'Instalar.ps1'
$capture = Join-Path $folder 'native.txt'
$shortcut = Join-Path $folder 'Supervisor.lnk'
try {
    [IO.File]::WriteAllText($script, @'
param([string]$Servicio)
[Console]::Write([Environment]::CommandLine)
'@)
    $shell = New-Object -ComObject WScript.Shell
    foreach ($service in 'Aplicacion', 'Tunel') {
        $link = $shell.CreateShortcut($shortcut)
        $link.TargetPath = $shellExe
        $link.WorkingDirectory = $folder
        $link.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "{0}" -Servicio {1}' -f $script, $service
        $link.Save()
        $saved = $shell.CreateShortcut($shortcut)
        $expected = $saved.Arguments
        if ([IO.File]::Exists($capture)) { [IO.File]::Delete($capture) }
        $child = Start-Process -FilePath $saved.TargetPath -ArgumentList $expected -WorkingDirectory $folder -WindowStyle Hidden -RedirectStandardOutput $capture -PassThru -Wait
        try { if ($child.ExitCode -ne 0) { throw "Fallo el supervisor de prueba $service." } }
        finally { $child.Dispose() }
        $native = [IO.File]::ReadAllText($capture)
        if ((Get-LaunchArguments $native) -cne $expected) { throw "No se reconocio el proceso real de $service." }
        if ((Get-LaunchArguments ("  powershell.exe  " + $expected + [char]9)) -cne $expected) {
            throw 'No se reconocio el ejecutable sin comillas con espacios externos.'
        }
        $other = if ($service -eq 'Tunel') { 'Aplicacion' } else { 'Tunel' }
        $mismatches = @(
            $native.Replace("-Servicio $service", "-Servicio $other")
            $native.Replace('Sublime  Gracia', 'Sublime Gracia')
            $native.Replace('Instalar.ps1', 'Otro.ps1')
            $native.Replace('-NonInteractive', '-NoExit')
            ($native + ' -Extra')
        )
        foreach ($candidate in $mismatches) {
            if ((Get-LaunchArguments $candidate) -ieq $expected) { throw "Se aceptaron argumentos ajenos para $service." }
        }
    }
    # Use this test process and a unique mutex name. No installed supervisor is queried.
    & {
        function Get-CimInstance { param($ClassName, $Filter) $record }
        function Invoke-CimMethod { param($InputObject, $MethodName) @{ Sid = $ownerSid } }
        $ownerSid = 'test-' + [guid]::NewGuid().ToString('N')
        $definition = @{ Name = 'Tunel'; Arguments = $expected }
        $self = [Diagnostics.Process]::GetCurrentProcess()
        $sessionId = $self.SessionId
        $record = [pscustomobject]@{
            ProcessId = $self.Id; ExecutablePath = $shellExe; CommandLine = $native; CreationDate = $self.StartTime
        }
        try {
            $match = Get-Controllers $definition
            if (!$match -or $match.Id -ne $self.Id) { throw 'No se reconocio el PID esperado.' }
            $match.Dispose()
            $record = $null
            if (Get-Controllers $definition) { throw 'Se encontro un supervisor inexistente.' }
            $mutex = [Threading.Mutex]::new($false, "Local\SublimeGracia-$ownerSid-Tunel")
            try {
                $reason = ''
                try { Get-Controllers $definition } catch { $reason = $_.Exception.Message }
                if ($reason -notlike '*no se pudo identificar su proceso*') {
                    throw 'El actualizador debe detenerse si existe el mutex pero falta un PID verificado.'
                }
            } finally { $mutex.Dispose() }
        } finally { $self.Dispose() }
    }
    Write-Output 'OK: argumentos, identidad del supervisor y control de mutex verificados.'
} finally {
    foreach ($file in $script, $capture, $shortcut) { [IO.File]::Delete($file) }
    [IO.Directory]::Delete($folder)
}
