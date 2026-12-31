foreach ($path in '/api/health','/v1/models','/api/asr','/health') {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:9001" + $path) -TimeoutSec 3
    Write-Output ($path + " -> " + $r.StatusCode + " " + $r.Content.Substring(0,[Math]::Min(150,$r.Content.Length)))
  } catch { Write-Output ($path + " err " + $_.Exception.Message.Substring(0,[Math]::Min(60,$_.Exception.Message.Length))) }
}
