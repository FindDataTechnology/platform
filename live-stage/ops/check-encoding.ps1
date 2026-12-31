$p='D:\live-stage\hall.mjs'
$b=[System.IO.File]::ReadAllBytes($p)
Write-Output ("len=" + $b.Length + " bom=" + [BitConverter]::ToString($b[0..3]))
Write-Output ("idx_ability=" + [System.Text.Encoding]::UTF8.GetString($b).IndexOf('"ability"'))
Write-Output ("idx_introcorpus=" + [System.Text.Encoding]::UTF8.GetString($b).IndexOf('intro-corpus/index.mjs'))
