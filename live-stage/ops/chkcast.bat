@echo off
curl.exe -s http://127.0.0.1:8787/cast.html | findstr /C:"object-fit" /C:"width: 1080px"
