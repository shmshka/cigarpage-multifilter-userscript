<#
.SYNOPSIS
  Crawls a CigarPage secret-sale page and records each item's real cart price.

.DESCRIPTION
  Attaches to (or starts) a task-owned Chrome via bladebro and, for every
  listing item, adds it to the cart alone, reads the cart's Grand Total /
  Subtotal / Discount, removes it, and moves on. Writes the collected rows as
  JSON and optionally formats them into decoded/<page>.txt with
  write-decoded.mjs (-Write).

  The crawl runs in chunks through `bladebro act eval`; each chunk returns the
  items it decoded. Failed adds are recorded and the crawl aborts after
  -MaxConsecutiveFailures in a row, so a walled session does not hammer the site.

.EXAMPLE
  ./crawl.ps1 -Url "https://www.cigarpage.com/redux-on-fiver-saleacious.html" -Write
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$Url,

  [int]$Port,

  [switch]$Headless,

  [int]$Chunk = 6,

  [int]$PaceMs = 300,

  [int]$MaxItems = 0,

  [int]$StartAt = 0,

  [int[]]$OnlyIndexes,

  [int]$MaxConsecutiveFailures = 8,

  [string]$Captured,

  [string]$RowsPath,

  [switch]$Write,

  [string]$RepoRoot
)

$ErrorActionPreference = 'Stop'
$skillDir = Split-Path $PSScriptRoot -Parent
$repo = if ($RepoRoot) { $RepoRoot } else { Split-Path (Split-Path $skillDir -Parent) -Parent }
if (-not $Captured) { $Captured = (Get-Date).ToString('yyyy-MM-dd') }
if (-not $RowsPath) { $RowsPath = Join-Path $env:TEMP ('cigarpage-decode-rows-' + [guid]::NewGuid().ToString('N') + '.json') }

function Convert-BladebroPayload {
  param([Parameter(Mandatory = $true)]$Result)
  $text = [string]$Result.text
  if ($text.StartsWith('result: ')) { $text = $text.Substring(8) }
  return ($text | ConvertFrom-Json)
}

function Invoke-BladebroEval {
  param([Parameter(Mandatory = $true)][string]$Js)
  $result = & bladebro act eval $Js --port $script:Port --json 2>$null | ConvertFrom-Json
  if (-not $result.ok) { throw "bladebro eval failed: $($result.text)" }
  return (Convert-BladebroPayload -Result $result)
}

# Writes every successfully decoded item to the rows file. Called after each
# chunk so a mid-crawl abort keeps the items decoded so far. -Prior carries
# rows from an earlier run when resuming with -StartAt.
function Save-Rows {
  param(
    [AllowEmptyCollection()][System.Collections.ArrayList]$Items = (New-Object System.Collections.ArrayList),
    [Parameter(Mandatory = $true)][string]$Path,
    [object[]]$Prior = @()
  )
  $successful = @($Items | Where-Object { $null -ne $_.cartPrice -and -not [double]::IsNaN([double]$_.cartPrice) })
  $rows = @($successful | ForEach-Object {
    [ordered]@{
      name      = $_.name
      pack      = $_.pack
      pagePrice = $_.pagePrice
      cartPrice = $_.cartPrice
      discount  = $_.discount
    }
  })
  $allRows = @($Prior) + @($rows)
  ConvertTo-Json -InputObject $allRows -Depth 5 | Set-Content -LiteralPath $Path -Encoding UTF8
  return $allRows.Count
}

function Get-StableListingCount {
  $last = -1
  $stable = 0
  $deadline = (Get-Date).AddSeconds(300)
  while ((Get-Date) -lt $deadline) {
    # Scroll to the bottom each pass so progressively loaded rows keep coming;
    # the expression returns the current button count.
    $result = & bladebro act eval '(window.scrollTo(0, document.body.scrollHeight), document.querySelectorAll("button.addToCart").length)' --port $script:Port --json 2>$null | ConvertFrom-Json
    if (-not $result.ok) { throw "bladebro eval failed: $($result.text)" }
    $count = [int](Convert-BladebroPayload -Result $result)
    if ($count -gt 0 -and $count -eq $last) {
      # Sale pages append items in slow batches; require a long quiet window
      # before treating the listing as complete.
      $stable++
      if ($stable -ge 5) { return $count }
    } else {
      $stable = 0
    }
    $last = $count
    Start-Sleep -Seconds 3
  }
  if ($last -gt 0) { return $last }
  throw 'No add-to-cart buttons appeared on the page'
}

$ownedBrowser = $null
$summary = [ordered]@{
  ok        = $false
  url       = $Url
  total     = 0
  listing   = 0
  decoded   = 0
  failed    = 0
  skipped   = 0
  rowsFile  = $RowsPath
  decodedFile = $null
  errors    = @()
}

try {
  if (-not $Port) {
    $browserArgs = @('Start')
    if (-not $Headless) { $browserArgs += '-Headed' }
    $ownedBrowser = & "$PSScriptRoot\browser.ps1" @browserArgs | ConvertFrom-Json
    $script:Port = $ownedBrowser.port
  } else {
    $script:Port = $Port
  }

  Write-Host "browser port: $script:Port"
  $nav = & bladebro nav $Url --port $script:Port --json 2>$null | ConvertFrom-Json
  if (-not $nav.ok) { throw "navigation failed: $($nav.text)" }
  if ([string]$nav.text -match 'blocked: cloudflare') {
    throw 'Cloudflare challenge did not clear; retry with -Headless:$false or solve it in the task-owned window'
  }

  $listingCount = Get-StableListingCount
  Write-Host "listing items: $listingCount"

  # Which button indexes to decode: an explicit list (-OnlyIndexes), or the
  # range from -StartAt for -MaxItems items (default: to the end).
  $indexList = @()
  if ($OnlyIndexes -and $OnlyIndexes.Count -gt 0) {
    $indexList = @($OnlyIndexes | Where-Object { $_ -ge 0 -and $_ -lt $listingCount } | Sort-Object -Unique)
    Write-Host "targeted indexes: $($indexList.Count)"
  } else {
    $endIndex = if ($MaxItems -gt 0) { [Math]::Min($listingCount - 1, $StartAt + $MaxItems - 1) } else { $listingCount - 1 }
    if ($StartAt -le $endIndex) { $indexList = @($StartAt..$endIndex) }
  }
  $summary.total = $indexList.Count
  $summary.listing = $listingCount

  $clear = Invoke-BladebroEval -Js (Get-Content "$PSScriptRoot\clear-cart.js" -Raw)
  Write-Host "cart cleared before crawl (removed $($clear.removed), lines $($clear.lines))"

  $template = Get-Content "$PSScriptRoot\crawl-chunk.js" -Raw
  $allItems = New-Object System.Collections.ArrayList
  $consecutiveFailures = 0
  $abortReason = $null

  # Resuming: keep the rows an earlier run already decoded.
  $priorRows = @()
  if (($StartAt -gt 0 -or $indexList.Count -lt $listingCount) -and (Test-Path -LiteralPath $RowsPath)) {
    $priorRows = @(ConvertFrom-Json -InputObject (Get-Content -LiteralPath $RowsPath -Raw))
    Write-Host "resuming with $($priorRows.Count) previously decoded rows"
  }

  for ($offset = 0; $offset -lt $indexList.Count; $offset += $Chunk) {
    $lastOffset = [Math]::Min($offset + $Chunk, $indexList.Count) - 1
    $chunkIndexes = @($indexList[$offset..$lastOffset])
    $indexesJson = '[' + (($chunkIndexes | ForEach-Object { [string]$_ }) -join ',') + ']'
    $js = $template.Replace('__INDEXES__', $indexesJson).Replace('__PACE_MS__', [string]$PaceMs)
    $result = & bladebro act eval $js --port $script:Port --json 2>$null | ConvertFrom-Json
    if (-not $result.ok) {
      $abortReason = "eval failed at indexes $indexesJson`: $($result.text)"
      break
    }
    $chunkResult = Convert-BladebroPayload -Result $result
    foreach ($item in $chunkResult.items) { [void]$allItems.Add($item) }

    $chunkFailures = @($chunkResult.items | Where-Object { $null -eq $_.cartPrice -or [double]::IsNaN([double]$_.cartPrice) })
    if ($chunkFailures.Count -eq 0) {
      $consecutiveFailures = 0
    } else {
      $consecutiveFailures += $chunkFailures.Count
    }
    $okCount = $chunkResult.items.Count - $chunkFailures.Count
    Write-Host ("items {0}-{1}: {2} ok, {3} failed" -f $chunkIndexes[0], $chunkIndexes[-1], $okCount, $chunkFailures.Count)
    $decodedSoFar = Save-Rows -Items $allItems -Path $RowsPath -Prior $priorRows

    if ($consecutiveFailures -ge $MaxConsecutiveFailures) {
      $abortReason = "aborted after $consecutiveFailures consecutive item failures"
      break
    }
  }

  $successful = @($allItems | Where-Object { $null -ne $_.cartPrice -and -not [double]::IsNaN([double]$_.cartPrice) })
  $failed = @($allItems | Where-Object { $null -eq $_.cartPrice -or [double]::IsNaN([double]$_.cartPrice) })
  $totalDecoded = Save-Rows -Items $allItems -Path $RowsPath -Prior $priorRows

  $summary.decoded = $totalDecoded
  $summary.failed = $failed.Count
  $summary.errors = @($allItems | Where-Object { $_.error } | ForEach-Object { "item $($_.index): $($_.error)" }) |
    Select-Object -First 25
  if ($abortReason) { $summary.errors += $abortReason }

  if ($Write -and $successful.Count -gt 0) {
    $writerArgs = @(
      "$PSScriptRoot\write-decoded.mjs", 'write',
      '--url', $Url,
      '--rows', $RowsPath,
      '--captured', $Captured,
      '--repo', $repo
    )
    $writerOutput = & node @writerArgs 2>&1
    $writerText = ($writerOutput | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) {
      $summary.errors += "writer failed: $writerText"
    } else {
      # Warnings (skipped rows) may precede the single JSON result line.
      $writeResult = ($writerText -split "`n")[-1] | ConvertFrom-Json
      $summary.decodedFile = $writeResult.file
      $summary.skipped = [int]$writeResult.skipped
    }
  }

  $summary.ok = ($successful.Count -gt 0 -and -not $abortReason)
} finally {
  if ($ownedBrowser) {
    & "$PSScriptRoot\browser.ps1" Stop -ProcessId $ownedBrowser.pid -Profile $ownedBrowser.profile | Out-Null
  }
}

$summary | ConvertTo-Json -Depth 5
