#requires -Version 5.1
[CmdletBinding()]
param([switch] $Configure)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function ConvertFrom-HiddenInput {
    param([Security.SecureString] $Value)
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

function Get-CloudflareToken {
    param([string] $Text)

    # Parse only the literal Windows command shown by the Cloudflare dashboard or its token.
    $pattern = '\A(?:(?i:cloudflared(?:\.exe)?[ \t]+service[ \t]+install)[ \t]+)?(?<token>[A-Za-z0-9+/_-]{32,8192}={0,2})\z'
    $match = [regex]::Match($Text.Trim(), $pattern)
    if (!$match.Success) { throw 'Invalid tunnel token.' }
    return $match.Groups['token'].Value
}

function Get-ConnectorPath {
    $fromPath = Get-Command -Name 'cloudflared.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($fromPath) { return $fromPath.Source }
    $installed = Join-Path $env:LOCALAPPDATA 'Programs\cloudflared\cloudflared.exe'
    if ([IO.File]::Exists($installed)) { return $installed }
    throw 'cloudflared.exe missing.'
}

$failure = 'No se pudo acceder al perfil de Windows.'
try {
    if (!$env:LOCALAPPDATA) { throw 'LOCALAPPDATA missing.' }
    $storage = Join-Path $env:LOCALAPPDATA 'Scalaris\SublimeGracia\tunnel'
    $secretFile = Join-Path $storage 'token.dpapi'

    if ($Configure) {
        $failure = 'Pegue el token del tunel dedicado o el comando cloudflared.exe service install que entrega Cloudflare.'
        $inputSecret = Read-Host 'Token o comando de Windows del tunel dedicado (entrada oculta)' -AsSecureString
        try {
            $token = Get-CloudflareToken (ConvertFrom-HiddenInput $inputSecret)
        } finally {
            if ($inputSecret) { $inputSecret.Dispose() }
        }

        $failure = 'No se pudo proteger el token bajo esta cuenta de Windows.'
        $secret = ConvertTo-SecureString $token -AsPlainText -Force
        try {
            # With no key parameter, Windows PowerShell and pwsh use DPAPI CurrentUser.
            $encrypted = ConvertFrom-SecureString $secret
        } finally {
            $secret.Dispose()
            $token = $null
        }

        [void] [IO.Directory]::CreateDirectory($storage)
        $tempFile = Join-Path $storage ([IO.Path]::GetRandomFileName())
        try {
            [IO.File]::WriteAllText($tempFile, $encrypted, [Text.Encoding]::ASCII)
            if ([IO.File]::Exists($secretFile)) {
                [IO.File]::Replace($tempFile, $secretFile, [System.Management.Automation.Language.NullString]::Value)
            } else {
                [IO.File]::Move($tempFile, $secretFile)
            }
        } finally {
            if ([IO.File]::Exists($tempFile)) { [IO.File]::Delete($tempFile) }
        }
        Write-Output 'Token de Sublime Gracia guardado para esta cuenta de Windows.'
        return
    }

    $failure = 'Falta cloudflared.exe. Instale el conector oficial de Cloudflare.'
    $executable = Get-ConnectorPath
    $failure = 'Ejecute este script con -Configure desde la misma cuenta de Windows que inicia el tunel.'
    $secret = ConvertTo-SecureString -String ([IO.File]::ReadAllText($secretFile))
    try {
        $start = New-Object System.Diagnostics.ProcessStartInfo
        $start.FileName = $executable
        $start.Arguments = 'tunnel --no-autoupdate run'
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $start.EnvironmentVariables['TUNNEL_TOKEN'] = ConvertFrom-HiddenInput $secret
        $failure = 'No se pudo iniciar el conector de Sublime Gracia.'
        $child = [Diagnostics.Process]::Start($start)
    } finally {
        if (Get-Variable start -Scope Local -ErrorAction SilentlyContinue) {
            $start.EnvironmentVariables.Remove('TUNNEL_TOKEN')
        }
        $secret.Dispose()
    }

    try {
        # Drain both streams without recording output or retaining a growing buffer.
        $outputDrain = $child.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
        $errorDrain = $child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
        $child.WaitForExit()
        [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]] @($outputDrain, $errorDrain))
        $status = $child.ExitCode
    } finally {
        if (!$child.HasExited) { $child.Kill() }
        $child.Dispose()
    }
    if ($status -ne 0) {
        [Console]::Error.WriteLine("El conector de Sublime Gracia termino con codigo $status.")
    }
    exit $status
} catch {
    # Never relay input, subprocess output or exception data that may contain credentials.
    [Console]::Error.WriteLine($failure)
    exit 1
}
