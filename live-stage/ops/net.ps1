$targets = @("https://meet.jit.si/", "https://meet.ffmuc.net/", "https://meeting.tencent.com/web/", "https://vc.feishu.cn/")
foreach ($t in $targets) {
  try {
    $r = Invoke-WebRequest -Uri $t -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 3
    Write-Output ("OK  " + $r.StatusCode + " " + $t)
  } catch {
    Write-Output ("ERR " + $t + " :: " + $_.Exception.Message.Substring(0, [Math]::Min(90, $_.Exception.Message.Length)))
  }
}
