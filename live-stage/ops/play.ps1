param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = "Stop"

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FdMci {
  [DllImport("winmm.dll", CharSet=CharSet.Auto)]
  public static extern int mciSendString(string cmd, StringBuilder ret, int retLen, IntPtr hwnd);
  public static string Send(string cmd) {
    StringBuilder sb = new StringBuilder(256);
    int r = mciSendString(cmd, sb, 256, IntPtr.Zero);
    return r + "|" + sb.ToString();
  }
}
"@

$p = $Path.Replace('\', '/')
$r = [FdMci]::Send("open `"$p`" type mpegvideo alias fdlive")
if ($r -notmatch "^0\|") {
  [FdMci]::Send("close fdlive") | Out-Null
  $r = [FdMci]::Send("open `"$p`" alias fdlive")
}
if ($r -notmatch "^0\|") { Write-Output ("OPEN_FAIL " + $r); exit 2 }

[FdMci]::Send("set fdlive time format milliseconds") | Out-Null
$lenRaw = [FdMci]::Send("status fdlive length")
$len = 0
if ($lenRaw -match "^\d+\|(\d+)") { $len = [int]$Matches[1] }
if ($len -le 0) { $len = 90000 }

# 用状态轮询代替 play wait：play wait 在部分 mp3 上会提前返回，尾音被切
[FdMci]::Send("play fdlive") | Out-Null
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while ($sw.ElapsedMilliseconds -lt ($len + 8000)) {
  $st = [FdMci]::Send("status fdlive mode")
  if ($st -match "idle|stopped|not ready") { break }
  Start-Sleep -Milliseconds 100
}
$elapsed = [int]$sw.ElapsedMilliseconds
[FdMci]::Send("stop fdlive") | Out-Null
[FdMci]::Send("close fdlive") | Out-Null
Write-Output ("PLAYED len=" + $len + " elapsed=" + $elapsed)
