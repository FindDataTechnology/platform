@echo off
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --headless=new --remote-debugging-port=9222 --user-data-dir=D:\live-stage\chrome-profile --window-size=1080,1350 --no-first-run --no-default-browser-check --disable-gpu --hide-scrollbars about:blank
