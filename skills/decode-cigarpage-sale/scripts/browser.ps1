<#
.SYNOPSIS
  Start or stop the task-owned Chrome instance used by the decode-cigarpage-sale skill.

.DESCRIPTION
  Start launches a Chrome with a unique temp profile and a loopback-only remote
  debugging port, waits until the DevTools endpoint answers, then prints a JSON
  object ({pid, port, profile}) on stdout. Every bladebro call attaches to that
  browser with --port.

  Stop kills only the process tree started by Start (when the PID still belongs
  to a chrome.exe) and removes only its own temp profile directory. It refuses
  to touch a directory outside the temp root or not named cigarpage-decode-*.

.PARAMETER Action
  Start or Stop.

.PARAMETER ProcessId
  Chrome PID returned by Start (required for Stop).

.PARAMETER Profile
  Temp profile directory returned by Start (optional for Stop; removed when given).

.PARAMETER Headed
  Start a visible window instead of headless. Use when a login or a bot check
  needs a human.

.EXAMPLE
  $browser = ./browser.ps1 Start | ConvertFrom-Json
  bladebro nav https://www.cigarpage.com --port $browser.port --json

.EXAMPLE
  ./browser.ps1 Stop -ProcessId 1234 -Profile $browser.profile
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('Start', 'Stop')]
  [string]$Action,

  [int]$ProcessId,

  [string]$Profile,

  [switch]$Headed
)

$ErrorActionPreference = 'Stop'

function Get-FreeLoopbackPort {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  try {
    return $listener.LocalEndpoint.Port
  } finally {
    $listener.Stop()
  }
}

function Start-TaskBrowser {
  param([switch]$Headed)

  $chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
  if (-not (Test-Path -LiteralPath $chrome)) {
    throw "Chrome not found at $chrome"
  }

  $profileDir = Join-Path $env:TEMP ('cigarpage-decode-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $profileDir | Out-Null
  $port = Get-FreeLoopbackPort

  $arguments = @(
    '--remote-debugging-address=127.0.0.1',
    "--remote-debugging-port=$port",
    "--user-data-dir=`"$profileDir`"",
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    'about:blank'
  )
  if (-not $Headed) {
    $arguments = @('--headless=new') + $arguments
  }

  $process = Start-Process -FilePath $chrome -ArgumentList $arguments -PassThru

  $deadline = (Get-Date).AddSeconds(20)
  $ready = $false
  while ((Get-Date) -lt $deadline) {
    try {
      $null = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 2
      $ready = $true
      break
    } catch {
      Start-Sleep -Milliseconds 300
    }
  }
  if (-not $ready) {
    try { taskkill /PID $process.Id /T /F | Out-Null } catch {}
    throw "Chrome did not expose a DevTools endpoint on port $port"
  }

  [pscustomobject]@{
    pid     = $process.Id
    port    = $port
    profile = $profileDir
  } | ConvertTo-Json -Compress
}

function Stop-TaskBrowser {
  param([int]$ProcessId, [string]$Profile)

  if (-not $ProcessId) {
    throw 'Stop requires -ProcessId'
  }

  $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if ($process -and $process.ProcessName -eq 'chrome') {
    taskkill /PID $ProcessId /T /F | Out-Null
  }

  if ($Profile) {
    $resolved = [System.IO.Path]::GetFullPath($Profile)
    $tempRoot = [System.IO.Path]::GetFullPath($env:TEMP)
    $leaf = Split-Path $resolved -Leaf
    if (-not $resolved.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
        $leaf -notlike 'cigarpage-decode-*') {
      throw "Refusing to remove profile outside the task-owned temp area: $resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
  }

  'stopped'
}

switch ($Action) {
  'Start' { Start-TaskBrowser -Headed:$Headed }
  'Stop'  { Stop-TaskBrowser -ProcessId $ProcessId -Profile $Profile }
}
