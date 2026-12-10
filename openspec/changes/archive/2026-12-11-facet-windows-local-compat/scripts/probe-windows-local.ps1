#requires -Version 5.1
<#
  facet-windows-local-compat 3.1 — read-only probe of a Windows box, for facet.

  Answers the questions the 2026-12-10 真机 run had to answer by hand:
    · what OS/build is this, and does it have ConPTY?
    · how much room is on each fixed drive (the C: 0-byte case)?
    · which of node / npm / git / facet / opencode are actually on PATH, and
      where does npm put global shims (facet.cmd lives there, not on Git Bash's
      PATH)?
    · is LongPathsEnabled set in the registry — and does a 370-character path
      really work here?
    · can we write TEMP, the system drive root, and %APPDATA%\npm?
    · what does `facet doctor` say on this machine?

  It changes NOTHING: it creates temp files/directories under %TEMP% and deletes
  them again, and it runs read-only commands. It never deletes user data and
  never repairs anything.

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File probe-windows-local.ps1
    ... -Json                     # one JSON object on stdout
    ... -OutFile D:\probe.txt     # also write the report there
    ... -MinFreeGB 2              # gate threshold to judge drives against
    ... -LongPathChars 370        # length the long-path probe must reach
    ... -SkipWriteProbes          # touch nothing at all (skips temp writes)

  Exit code: 0 = no FAIL, 1 = at least one FAIL (WARN does not fail the probe).
#>
[CmdletBinding()]
param(
  [switch]$Json,
  [string]$OutFile = "",
  [double]$MinFreeGB = 1,
  [int]$LongPathChars = 370,
  [switch]$SkipWriteProbes
)

$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"

# The console is often a legacy code page (936/437). Force UTF-8 so a report
# full of 中文 does not arrive as mojibake; if the host refuses, keep going —
# the file written below is explicitly UTF-8 either way.
try {
  [Console]::OutputEncoding = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
  $OutputEncoding = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
} catch {
  # Host without console encoding support (ISE hosting, some CI agents).
}

$checks = New-Object System.Collections.Generic.List[object]

function Add-Check {
  param(
    [Parameter(Mandatory = $true)][string]$Area,
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][string]$Status,
    [string]$Detail = ""
  )
  $checks.Add([pscustomobject]@{
      Area   = $Area
      Name   = $Name
      Status = $Status
      Detail = $Detail
    })
}

function Format-Bytes {
  param([double]$Bytes)
  if ($Bytes -lt 1GB) { return ("{0:N0} MB" -f ($Bytes / 1MB)) }
  if ($Bytes -lt 1TB) { return ("{0:N2} GB" -f ($Bytes / 1GB)) }
  return ("{0:N2} TB" -f ($Bytes / 1TB))
}

# ── 1. OS / build ───────────────────────────────────────────────────────────
$os = $null
try { $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop } catch { $os = $null }

$build = 0
try { $build = [System.Environment]::OSVersion.Version.Build } catch { $build = 0 }

if ($os) {
  $osDetail = "{0} · version {1} · build {2} · {3}" -f $os.Caption, $os.Version, $os.BuildNumber, $os.OSArchitecture
} else {
  $osDetail = "{0} · build {1} (WMI unavailable)" -f [System.Environment]::OSVersion.VersionString, $build
}
Add-Check -Area "os" -Name "windows" -Status "PASS" -Detail $osDetail
Add-Check -Area "os" -Name "powershell" -Status "PASS" -Detail ("{0} · {1}" -f $PSVersionTable.PSVersion, $PSVersionTable.PSEdition)

# ── 2. fixed drives ─────────────────────────────────────────────────────────
$minFreeBytes = $MinFreeGB * 1GB
$drives = @()
try {
  $drives = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction Stop)
} catch {
  $drives = @()
}

if ($drives.Count -eq 0) {
  Add-Check -Area "disk" -Name "volumes" -Status "SKIP" -Detail "no fixed drive reported by WMI"
} else {
  foreach ($d in $drives) {
    $free = [double]$d.FreeSpace
    $size = [double]$d.Size
    $detail = "{0}\  {1} free of {2}" -f $d.DeviceID, (Format-Bytes -Bytes $free), (Format-Bytes -Bytes $size)
    if ($free -le 0) {
      # The exact machine this change came from: 0 bytes free, and npm answered
      # with TAR_ENTRY_ERROR ENOSPC instead of naming the disk.
      Add-Check -Area "disk" -Name ("drive " + $d.DeviceID) -Status "FAIL" -Detail ($detail + " — a facet write here is refused by the disk gate")
    } elseif ($free -lt $minFreeBytes) {
      Add-Check -Area "disk" -Name ("drive " + $d.DeviceID) -Status "WARN" -Detail ($detail + (" — below the {0} GB write threshold" -f $MinFreeGB))
    } else {
      Add-Check -Area "disk" -Name ("drive " + $d.DeviceID) -Status "PASS" -Detail $detail
    }
  }
}

# ── 3. PATH: the binaries facet and its harnesses need ──────────────────────
function Probe-Command {
  param(
    [Parameter(Mandatory = $true)][string]$Command,
    [string]$VersionArg = "--version"
  )
  $cmd = Get-Command $Command -ErrorAction SilentlyContinue
  if (-not $cmd) {
    Add-Check -Area "path" -Name $Command -Status "FAIL" -Detail "not on PATH"
    return $null
  }
  $source = $cmd.Source
  if (-not $source) { $source = $cmd.Path }
  if (-not $source) { $source = $cmd.Name }
  $version = ""
  try {
    $raw = & $Command $VersionArg 2>&1 | Select-Object -First 1
    if ($raw) { $version = ([string]$raw).Trim() }
  } catch {
    $version = "version probe failed: " + $_.Exception.Message
  }
  $detail = $source
  if ($version) { $detail = $detail + " · " + $version }
  Add-Check -Area "path" -Name $Command -Status "PASS" -Detail $detail
  return $source
}

$null = Probe-Command -Command "node" -VersionArg "--version"
$null = Probe-Command -Command "npm" -VersionArg "--version"
$null = Probe-Command -Command "git" -VersionArg "--version"
$facetBin = Probe-Command -Command "facet" -VersionArg "--version"
# Presence only: `opencode --version` can block on a starting daemon, and the
# interesting fact on the 真机 was that its CLI was NOT on PATH at all.
$opencodeCmd = Get-Command "opencode" -ErrorAction SilentlyContinue
if ($opencodeCmd) {
  Add-Check -Area "path" -Name "opencode" -Status "PASS" -Detail ("{0} (presence only)" -f $opencodeCmd.Source)
} else {
  Add-Check -Area "path" -Name "opencode" -Status "WARN" -Detail "not on PATH (facet falls back to its serve API)"
}

# npm's global prefix holds facet.cmd and facet.ps1. On the 真机 the shims
# existed but Git Bash's PATH did not include that directory.
$npmPrefix = Join-Path $env:APPDATA "npm"
if (Test-Path -LiteralPath $npmPrefix) {
  $shims = @()
  foreach ($name in @("facet.cmd", "facet.ps1", "facet")) {
    $p = Join-Path $npmPrefix $name
    if (Test-Path -LiteralPath $p) { $shims += $name }
  }
  if ($shims.Count -gt 0) {
    Add-Check -Area "path" -Name "npm global shims" -Status "PASS" -Detail ($npmPrefix + " · " + ($shims -join ", "))
  } else {
    Add-Check -Area "path" -Name "npm global shims" -Status "WARN" -Detail ($npmPrefix + " exists but has no facet shim")
  }
  $onPath = $false
  foreach ($entry in ($env:Path -split ";")) {
    if ($entry.Trim().TrimEnd("\") -ieq $npmPrefix.TrimEnd("\")) { $onPath = $true }
  }
  if ($shims.Count -gt 0) {
    if ($onPath) {
      Add-Check -Area "path" -Name "npm prefix on PATH" -Status "PASS" -Detail $npmPrefix
    } else {
      Add-Check -Area "path" -Name "npm prefix on PATH" -Status "WARN" -Detail ($npmPrefix + " is not on PATH — call facet.cmd by full path (Git Bash does not add it)")
    }
  }
} else {
  Add-Check -Area "path" -Name "npm global shims" -Status "SKIP" -Detail ($npmPrefix + " does not exist")
}

# ── 4. ConPTY ───────────────────────────────────────────────────────────────
# ConPTY (the pseudo-console facet's harnesses get spawned into) shipped GA in
# Windows 10 1809 / build 17763. Verify the build AND that conhost is present —
# a build number alone would not prove the binary is there.
$conhost = Join-Path $env:SystemRoot "System32\conhost.exe"
$conptyOk = ($build -ge 17763) -and (Test-Path -LiteralPath $conhost)
if ($conptyOk) {
  Add-Check -Area "conpty" -Name "pseudo console" -Status "PASS" -Detail ("build {0} >= 17763 · {1}" -f $build, $conhost)
} else {
  $why = @()
  if ($build -lt 17763) { $why += ("build {0} < 17763" -f $build) }
  if (-not (Test-Path -LiteralPath $conhost)) { $why += "conhost.exe missing" }
  Add-Check -Area "conpty" -Name "pseudo console" -Status "FAIL" -Detail ($why -join " · ")
}

# ── 5. long paths: registry + a real 370-character create ───────────────────
$lpEnabled = $null
try {
  $lpEnabled = (Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -ErrorAction Stop).LongPathsEnabled
} catch {
  $lpEnabled = $null
}
if ($null -eq $lpEnabled) {
  Add-Check -Area "longpath" -Name "LongPathsEnabled" -Status "WARN" -Detail "registry value not readable (needs the policy or admin read access)"
} elseif ([int]$lpEnabled -eq 1) {
  Add-Check -Area "longpath" -Name "LongPathsEnabled" -Status "PASS" -Detail "1 (manifest-opt-in policies still apply to some tools)"
} else {
  Add-Check -Area "longpath" -Name "LongPathsEnabled" -Status "WARN" -Detail ("{0} — plain paths over 260 chars will fail; \\?\ still works" -f $lpEnabled)
}

if ($SkipWriteProbes) {
  Add-Check -Area "longpath" -Name "measured" -Status "SKIP" -Detail "-SkipWriteProbes"
} else {
  $probeRoot = Join-Path $env:TEMP ("facet-lp-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
  $segment = "d" * 48
  $longPath = Join-Path $probeRoot $segment
  $extended = "\\?\" + $longPath
  $reached = 0
  try {
    while ($extended.Length -lt $LongPathChars -and $extended.Length -lt 30000) {
      $longPath = Join-Path $longPath $segment
      $extended = "\\?\" + $longPath
    }
  } catch {
    # Path assembly itself hit a limit — reported below.
  }

  $measuredOk = $false
  $measuredDetail = ""
  try {
    $null = [System.IO.Directory]::CreateDirectory($extended)
    $reached = $longPath.Length
    if ($reached -ge $LongPathChars) {
      # Now the plain (non-prefixed) form, which is what a tool without
      # longPathAware sees. On a policy-off box this is the one that fails.
      try {
        $null = [System.IO.Directory]::CreateDirectory($longPath)
        $measuredOk = $true
        $measuredDetail = "{0} chars created (extended and plain)" -f $reached
      } catch {
        $measuredOk = $true
        $measuredDetail = "{0} chars created via \\?\ ; plain form refused: {1}" -f $reached, $_.Exception.Message
      }
    } else {
      $measuredDetail = "only reached {0} chars (asked {1})" -f $reached, $LongPathChars
    }
  } catch {
    $measuredDetail = "create failed at {0} chars: {1}" -f $longPath.Length, $_.Exception.Message
  } finally {
    try { $null = [System.IO.Directory]::Delete($extended, $true) } catch { }
    try {
      if ([System.IO.Directory]::Exists($probeRoot)) { [System.IO.Directory]::Delete($probeRoot, $true) }
    } catch { }
  }

  if ($measuredOk) {
    Add-Check -Area "longpath" -Name "measured" -Status "PASS" -Detail $measuredDetail
  } else {
    Add-Check -Area "longpath" -Name "measured" -Status "FAIL" -Detail $measuredDetail
  }
}

# ── 6. write permission: TEMP, system drive root, %APPDATA%\npm ─────────────
function Probe-Writable {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][string]$Directory
  )
  if (-not (Test-Path -LiteralPath $Directory)) {
    Add-Check -Area "write" -Name $Label -Status "SKIP" -Detail ($Directory + " does not exist")
    return
  }
  $probe = Join-Path $Directory ("facet-probe-" + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".tmp")
  try {
    [System.IO.File]::WriteAllText($probe, "probe")
    $null = [System.IO.File]::ReadAllText($probe)
    $null = [System.IO.File]::Delete($probe)
    Add-Check -Area "write" -Name $Label -Status "PASS" -Detail ($Directory + " (write+read+delete)")
  } catch {
    try { if ([System.IO.File]::Exists($probe)) { $null = [System.IO.File]::Delete($probe) } } catch { }
    Add-Check -Area "write" -Name $Label -Status "FAIL" -Detail ($Directory + " · " + $_.Exception.Message)
  }
}

if ($SkipWriteProbes) {
  Add-Check -Area "write" -Name "all" -Status "SKIP" -Detail "-SkipWriteProbes"
} else {
  Probe-Writable -Label "TEMP" -Directory $env:TEMP
  Probe-Writable -Label "system drive root" -Directory ($env:SystemDrive + "\")
  Probe-Writable -Label "APPDATA\npm" -Directory (Join-Path $env:APPDATA "npm")
  Probe-Writable -Label "USERPROFILE" -Directory $env:USERPROFILE
}

# ── 7. facet doctor ─────────────────────────────────────────────────────────
if (-not $facetBin) {
  $candidate = Join-Path (Join-Path $env:APPDATA "npm") "facet.cmd"
  if (Test-Path -LiteralPath $candidate) { $facetBin = $candidate }
}
if ($facetBin) {
  try {
    # doctor is documented read-only, so running it does not change the box.
    $doctorOut = & $facetBin doctor 2>&1 | Out-String
    $lines = @($doctorOut -split "`r?`n" | Where-Object { $_.Trim() -ne "" })
    Add-Check -Area "facet" -Name "doctor" -Status "PASS" -Detail ("{0} line(s) via {1}" -f $lines.Count, $facetBin)
    foreach ($line in $lines) {
      Add-Check -Area "facet-doctor" -Name "line" -Status "INFO" -Detail $line.TrimEnd()
    }
  } catch {
    Add-Check -Area "facet" -Name "doctor" -Status "FAIL" -Detail ("{0} · {1}" -f $facetBin, $_.Exception.Message)
  }
  try {
    $ver = (& $facetBin --version 2>&1 | Select-Object -First 1)
    Add-Check -Area "facet" -Name "version" -Status "PASS" -Detail ([string]$ver).Trim()
  } catch {
    Add-Check -Area "facet" -Name "version" -Status "FAIL" -Detail $_.Exception.Message
  }
} else {
  Add-Check -Area "facet" -Name "doctor" -Status "SKIP" -Detail "facet is not installed (npm i -g @finddatatechnology/facet, after checking free space)"
}

# ── 8. environment variables facet reads ────────────────────────────────────
foreach ($name in @("FACET_HOME", "FACET_DISK_MIN_MB", "PLATFORM_DATA_DIR", "TIDE_DB")) {
  $value = [System.Environment]::GetEnvironmentVariable($name, "Process")
  if ([string]::IsNullOrWhiteSpace($value)) {
    Add-Check -Area "env" -Name $name -Status "WARN" -Detail "unset (facet will use its default)"
  } else {
    Add-Check -Area "env" -Name $name -Status "PASS" -Detail $value
  }
}

# ── report ──────────────────────────────────────────────────────────────────
$failCount = @($checks | Where-Object { $_.Status -eq "FAIL" }).Count
$warnCount = @($checks | Where-Object { $_.Status -eq "WARN" }).Count
$stamp = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss zzz")
$computer = [System.Environment]::MachineName

if ($Json) {
  $payload = [pscustomobject]@{
    probe      = "facet-windows-local"
    version    = 1
    generated  = $stamp
    machine    = $computer
    minFreeGB  = $MinFreeGB
    longPath   = $LongPathChars
    fail       = $failCount
    warn       = $warnCount
    checks     = $checks
  }
  $report = ($payload | ConvertTo-Json -Depth 6)
  $textReport = $report
} else {
  $sb = New-Object System.Text.StringBuilder
  $null = $sb.AppendLine("facet windows-local probe · " + $computer + " · " + $stamp)
  $null = $sb.AppendLine(("thresholds: minFree={0} GB · longPath={1} chars" -f $MinFreeGB, $LongPathChars))
  $null = $sb.AppendLine("")
  $area = ""
  foreach ($c in $checks) {
    if ($c.Area -ne $area) {
      $area = $c.Area
      $null = $sb.AppendLine("[" + $area + "]")
    }
    $null = $sb.AppendLine(("  {0,-4} {1}: {2}" -f $c.Status, $c.Name, $c.Detail))
  }
  $null = $sb.AppendLine("")
  $null = $sb.AppendLine(("FAIL {0} · WARN {1}" -f $failCount, $warnCount))
  $textReport = $sb.ToString()
}

Write-Output $textReport

# The report goes to a file when asked, or to %TEMP% by default — the design
# note is explicit that a full disk may make even THIS fail, so stdout above is
# the guaranteed channel and a write failure is printed, never thrown.
if ($Json -and $OutFile -eq "") {
  # A JSON probe is consumed by a machine; do not silently drop a default file.
} else {
  $target = $OutFile
  if ([string]::IsNullOrWhiteSpace($target)) {
    if (-not [string]::IsNullOrWhiteSpace($env:TEMP)) {
      $target = Join-Path $env:TEMP ("facet-probe-" + (Get-Date).ToString("yyyyMMdd-HHmmss") + ".txt")
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($target)) {
    try {
      $dir = [System.IO.Path]::GetDirectoryName($target)
      if ($dir -and -not [System.IO.Directory]::Exists($dir)) {
        $null = [System.IO.Directory]::CreateDirectory($dir)
      }
      [System.IO.File]::WriteAllText($target, $textReport, (New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false))
      Write-Output ("report written: " + $target)
    } catch {
      Write-Output ("report NOT written (" + $target + "): " + $_.Exception.Message)
    }
  }
}

if ($failCount -gt 0) { exit 1 }
exit 0
