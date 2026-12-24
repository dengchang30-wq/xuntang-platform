@echo off
chcp 65001 >nul
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose Run as administrator.
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="XuntangPlatform-3000" >nul 2>&1
netsh advfirewall firewall delete rule name="XuntangPlatform-3443" >nul 2>&1
netsh advfirewall firewall add rule name="XuntangPlatform-3000" dir=in action=allow protocol=TCP localport=3000
netsh advfirewall firewall add rule name="XuntangPlatform-3443" dir=in action=allow protocol=TCP localport=3443
echo Ports 3000 (HTTP) and 3443 (HTTPS Voice) are now open for LAN devices!
pause
