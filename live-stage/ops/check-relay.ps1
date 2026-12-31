Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Select-Object ProcessId,CommandLine | Format-List
