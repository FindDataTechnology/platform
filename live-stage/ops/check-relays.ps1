Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | ForEach-Object {
  Write-Output ("pid=" + $_.ProcessId + " cmd=" + $_.CommandLine)
}
