<#
.SYNOPSIS
Release the Ryzevo panel without downtime on the Windows host (Docker behind IIS).

.DESCRIPTION
Two slots from crewinjob-web/docker-compose.slots.yml: blue (port 3033) and green (port 3034). The IIS site's
rewrite rule points at the live one. The script:
  1. reads the live port from the IIS web.config and finds the container behind it,
  2. builds the new image while that container keeps serving,
  3. starts the new image in the free slot with the live container's volumes and settings,
  4. waits until http://127.0.0.1:<port>/api/health?ready=1 answers 200 (app up, database reachable),
  5. points IIS at the new slot (one atomic swap of web.config) and checks the public address,
  6. lets open requests finish, then stops the old container (stopped, not removed).
If the new container never gets ready, IIS is not touched and the old container keeps serving.
If the public check fails after the switch, IIS is pointed back and the new container is stopped.
Guide (Turkish): deployment/windows/KESINTISIZ-YAYIN.md

.EXAMPLE
.\Publish-Ryzevo.ps1 -WebConfig 'C:\inetpub\ryzevo\web.config' -PublicUrl 'https://ryzevo.com'

.EXAMPLE
# Back to the image that was live before the last release:
.\Publish-Ryzevo.ps1 -WebConfig 'C:\inetpub\ryzevo\web.config' -PublicUrl 'https://ryzevo.com' -SkipBuild -Image crewinjob-marketing:previous
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WebConfig,
    [string]$PublicUrl = '',
    [string]$Image = 'crewinjob-marketing:latest',
    [switch]$SkipBuild,
    [string]$EnvFile = '.env.local',
    [int]$BluePort = 3033,
    [int]$GreenPort = 3034,
    [string]$Project = 'ryzevo',
    [string]$BlueName = 'ryzevo-blue',
    [string]$GreenName = 'ryzevo-green',
    [int]$ReadyTimeoutSeconds = 300,
    [int]$DrainSeconds = 20
)
$ErrorActionPreference = 'Stop'
$web = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$repo = Split-Path -Path $web -Parent
$slotsFile = Join-Path $web 'docker-compose.slots.yml'
$mainFile = Join-Path $web 'docker-compose.yml'
$volumeVariables = [ordered]@{ '/app/data' = 'RYZEVO_VOLUME_DATA'; '/app/public/images/blog' = 'RYZEVO_VOLUME_BLOG'; '/crewinjob-agent/data' = 'RYZEVO_VOLUME_AGENT' }

function Write-Step([string]$Text) { Write-Host ('[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $Text) }

# Docker writes progress to stderr; Windows PowerShell would turn that into errors under 'Stop'.
function Invoke-Docker {
    param([string[]]$Arguments, [switch]$Stream, [switch]$AllowFailure)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($Stream) { & docker @Arguments 2>&1 | ForEach-Object { Write-Host ('    ' + $_) }; $lines = @() }
        else { $lines = @(& docker @Arguments 2>&1 | ForEach-Object { "$_" }) }
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previous }
    if ($code -ne 0 -and -not $AllowFailure) {
        $tail = ($lines | Select-Object -Last 15) -join [Environment]::NewLine
        throw ('docker {0} failed (exit {1}).{2}{3}' -f ($Arguments -join ' '), $code, [Environment]::NewLine, $tail)
    }
    return $lines
}

function Test-Ready([string]$Url) {
    try { return (Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 10).StatusCode -eq 200 } catch { return $false }
}

function Get-Inspect([string]$Name) {
    return @((Invoke-Docker -Arguments @('inspect', $Name)) -join "`n" | ConvertFrom-Json)[0]
}

$upstream = '(http://(?:127\.0\.0\.1|localhost):)({0})(/)'
function Set-Upstream([int]$From, [int]$To) {
    $bytes = [IO.File]::ReadAllBytes($configPath)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $text = [IO.File]::ReadAllText($configPath)
    $next = [regex]::Replace($text, ($upstream -f $From), ('${1}' + $To + '${3}'))
    if ($next -eq $text) { throw "web.config has no upstream on port $From." }
    $temp = $configPath + '.next'
    $backup = Join-Path $env:TEMP ('ryzevo-web.config.{0}.bak' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    [IO.File]::WriteAllText($temp, $next, (New-Object System.Text.UTF8Encoding($bom)))
    # One atomic replace: IIS never reads a half-written file. The previous file is kept in %TEMP%.
    [IO.File]::Replace($temp, $configPath, $backup)
    Write-Step "IIS now points at port $To (previous web.config: $backup)."
}

try {
    $configPath = (Resolve-Path -LiteralPath $WebConfig).Path
    if ($BluePort -eq $GreenPort) { throw 'Blue and green need different ports.' }
    if ($Image -ne 'crewinjob-marketing:latest' -and -not $SkipBuild) { throw 'Use -Image only with -SkipBuild (the build always makes crewinjob-marketing:latest).' }
    foreach ($file in @($slotsFile, $mainFile)) { if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing $file." } }
    $envPath = if ([IO.Path]::IsPathRooted($EnvFile)) { $EnvFile } else { Join-Path $web $EnvFile }
    if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) { throw "Environment file not found: $envPath" }

    # 1. The live port, from the IIS rewrite rule.
    $ports = @([regex]::Matches([IO.File]::ReadAllText($configPath), ($upstream -f '\d{2,5}')) | ForEach-Object { [int]$_.Groups[2].Value } | Sort-Object -Unique)
    if ($ports.Count -ne 1 -or ($ports[0] -ne $BluePort -and $ports[0] -ne $GreenPort)) {
        throw "web.config must send traffic to exactly one of http://127.0.0.1:$BluePort/ or :$GreenPort/ (found: $($ports -join ', '))."
    }
    $livePort = $ports[0]
    if ($livePort -eq $BluePort) { $service = 'green'; $newPort = $GreenPort; $newName = $GreenName } else { $service = 'blue'; $newPort = $BluePort; $newName = $BlueName }

    $live = @(Invoke-Docker -Arguments @('ps', '--filter', "publish=$livePort", '--format', '{{.Names}}') | Where-Object { $_ })
    if ($live.Count -ne 1) { throw "Expected one running container on port $livePort, found $($live.Count). Start the site normally first." }
    $liveName = $live[0]
    $busy = @(Invoke-Docker -Arguments @('ps', '--filter', "publish=$newPort", '--format', '{{.Names}}') | Where-Object { $_ -and $_ -ne $newName })
    if ($busy.Count) { throw "Port $newPort is used by $($busy -join ', '). Stop it first." }
    Write-Step "Live: $liveName on port $livePort. New release goes to the $service slot ($newName, port $newPort)."

    # Same volumes and public address as the live container.
    $liveInfo = Get-Inspect $liveName
    foreach ($mount in @($liveInfo.Mounts)) {
        $variable = $volumeVariables[$mount.Destination]
        if (-not $variable) { throw "The live container mounts $($mount.Destination), which docker-compose.slots.yml does not. Add it there first." }
        if ($mount.Type -ne 'volume' -or -not $mount.Name) { throw "$($mount.Destination) is not a named Docker volume on the live container." }
        Set-Item -Path "Env:$variable" -Value $mount.Name
    }
    foreach ($destination in $volumeVariables.Keys) {
        if (-not (Get-Item -Path ("Env:" + $volumeVariables[$destination]) -ErrorAction SilentlyContinue)) { throw "The live container has no volume on $destination." }
    }
    $liveEnv = @{}
    foreach ($pair in @($liveInfo.Config.Env)) { $at = $pair.IndexOf('='); if ($at -gt 0) { $liveEnv[$pair.Substring(0, $at)] = $pair.Substring($at + 1) } }
    if ($liveEnv.ContainsKey('NEXT_PUBLIC_APP_URL')) { $env:NEXT_PUBLIC_APP_URL = $liveEnv['NEXT_PUBLIC_APP_URL'] }
    $env:RYZEVO_SLOT_ENV_FILE = $envPath
    $env:RYZEVO_BLUE_PORT = "$BluePort"; $env:RYZEVO_GREEN_PORT = "$GreenPort"
    $env:RYZEVO_BLUE_NAME = $BlueName; $env:RYZEVO_GREEN_NAME = $GreenName
    $env:RYZEVO_IMAGE = $Image

    # 2. Build while the live container keeps serving. The image it runs stays available as :previous.
    if (-not $SkipBuild) {
        Invoke-Docker -Arguments @('tag', $liveInfo.Image, 'crewinjob-marketing:previous') | Out-Null
        $previous = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        try { $commit = (& git -C $repo rev-parse HEAD 2>$null) } finally { $ErrorActionPreference = $previous }
        if ($LASTEXITCODE -eq 0 -and "$commit" -match '^[a-f0-9]{40}$') { $env:RYZEVO_BUILD_COMMIT = "$commit" } else { $env:RYZEVO_BUILD_COMMIT = ''; Write-Step 'git commit unknown; the Operations page will show it as unknown.' }
        Write-Step "Building the new image (commit $($env:RYZEVO_BUILD_COMMIT)). The site stays up."
        Invoke-Docker -Arguments @('compose', '-f', $mainFile, 'build', 'app') -Stream | Out-Null
    }

    # 3. Start the new release next to the live one.
    Write-Step "Starting $newName from $Image."
    Invoke-Docker -Arguments @('compose', '-p', $Project, '-f', $slotsFile, 'up', '-d', '--no-build', '--force-recreate', $service) -Stream | Out-Null

    # 4. Wait until it can serve (database included).
    $readyUrl = "http://127.0.0.1:$newPort/api/health?ready=1"
    $deadline = (Get-Date).AddSeconds($ReadyTimeoutSeconds)
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        $state = (Invoke-Docker -Arguments @('inspect', '-f', '{{.State.Status}}', $newName) -AllowFailure | Select-Object -First 1)
        if ($state -ne 'running') { Write-Step "$newName is $state."; break }
        if (Test-Ready $readyUrl) { $ready = $true; break }
        Start-Sleep -Seconds 3
    }
    if ($ready) {
        $newEnv = @{}
        foreach ($pair in @((Get-Inspect $newName).Config.Env)) { $at = $pair.IndexOf('='); if ($at -gt 0) { $newEnv[$pair.Substring(0, $at)] = $true } }
        $missing = @($liveEnv.Keys | Where-Object { -not $newEnv.ContainsKey($_) } | Sort-Object)
        if ($missing.Count) { $ready = $false; Write-Step ("The new container lacks settings the live one has: {0}. Add them to {1} (or the slot file) first." -f ($missing -join ', '), $EnvFile) }
    }
    if (-not $ready) {
        Write-Step "$newName did not get ready. Its last log lines:"
        Invoke-Docker -Arguments @('logs', '--tail', '40', $newName) -AllowFailure | ForEach-Object { Write-Host ('    ' + $_) }
        Invoke-Docker -Arguments @('stop', $newName) -AllowFailure | Out-Null
        throw "Nothing was switched; $liveName keeps serving on port $livePort."
    }
    Write-Step "$newName is ready on port $newPort."

    # 5. Switch IIS, then check the public address.
    Set-Upstream $livePort $newPort
    if ($PublicUrl) {
        $publicReady = "$($PublicUrl.TrimEnd('/'))/api/health?ready=1"
        $until = (Get-Date).AddSeconds(30)
        $ok = $false
        while ((Get-Date) -lt $until) { if (Test-Ready $publicReady) { $ok = $true; break }; Start-Sleep -Seconds 2 }
        if (-not $ok) {
            Set-Upstream $newPort $livePort
            Invoke-Docker -Arguments @('stop', $newName) -AllowFailure | Out-Null
            throw "$publicReady did not answer after the switch. IIS points back at $liveName; the new container is stopped."
        }
        Write-Step "$PublicUrl answers."
    }

    # 6. Let requests that were already running on the old container finish, then stop it (kept for a rollback).
    Write-Step "Waiting $DrainSeconds s for open requests, then stopping $liveName."
    Start-Sleep -Seconds $DrainSeconds
    Invoke-Docker -Arguments @('stop', '-t', '30', $liveName) | Out-Null
    Write-Step "Done. Live: $newName on port $newPort. $liveName is stopped, not removed."
    if (-not $SkipBuild) { Write-Step 'Rollback, if needed: run this script again with -SkipBuild -Image crewinjob-marketing:previous' }
    exit 0
} catch {
    Write-Host ''
    Write-Host ('FAILED: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
