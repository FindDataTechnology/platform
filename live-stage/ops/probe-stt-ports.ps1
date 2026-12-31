foreach ($p in 9000,9001,8080) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:" + $p + "/") -TimeoutSec 3
    Write-Output ("port " + $p + " -> " + $r.StatusCode + " " + $r.Content.Substring(0,[Math]::Min(120,$r.Content.Length)))
  } catch {
    Write-Output ("port " + $p + " err: " + $_.Exception.Message.Substring(0,[Math]::Min(80,$_.Exception.Message.Length)))
  }
}
