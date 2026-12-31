Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object { "$($_.ProcessId)  $($_.CommandLine.Substring(0, [Math]::Min(100, $_.CommandLine.Length)))" }
