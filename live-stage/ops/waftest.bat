@echo off
curl.exe -s -o D:\live-stage\out\waf.html -w "%{http_code} %{size_download}\n" https://www.finddatatech.cloud/zh/
findstr /C:"Access Forbidden" D:\live-stage\out\waf.html >NUL && echo WAF_BLOCKED || echo OK
