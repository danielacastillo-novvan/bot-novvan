@echo off
chcp 65001 >nul
cd /d "%~dp0..\.."
for /f "usebackq" %%i in (`powershell -NoProfile -Command "(Get-Date).ToString('dd/MM/yyyy')"`) do set HOY=%%i
for /f "usebackq" %%i in (`powershell -NoProfile -Command "(Get-Date).AddDays(-1).ToString('dd/MM/yyyy')"`) do set AYER=%%i
for /f "usebackq" %%i in (`powershell -NoProfile -Command "(Get-Date).AddDays(-2).ToString('dd/MM/yyyy')"`) do set HACE2=%%i
for /f "usebackq" %%i in (`powershell -NoProfile -Command "(Get-Date).AddDays(-12).ToString('dd/MM/yyyy')"`) do set HACE12=%%i
echo.
echo ================= 1. Tapeo fallido (sin TAP) - tarjeta 3567788101 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788101 monto=10 "fecha_recarga=%AYER% 19:05" ya_tapeo=si
echo.
echo ================= 2. Tapeo no reflejado (TAP no sumo) - tarjeta 3567788102 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788102 monto=20 "fecha_recarga=%AYER% 08:00" ya_tapeo=si
echo.
echo ================= 3. Aun no esta en lista blanca - tarjeta 3567788103 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788103 monto=15 "fecha_recarga=%HOY%" ya_tapeo=si
echo.
echo ================= 4. En lista blanca, aun no tapea - tarjeta 3567788104 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788104 monto=10 "fecha_recarga=%AYER% 12:00" ya_tapeo=no
echo.
echo ================= 5. Recarga vencida (12 dias) - tarjeta 3567788105 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788105 monto=10 "fecha_recarga=%HACE12% 10:00" ya_tapeo=si
echo.
echo ================= 6. Autoextorno - tarjeta 3567788106 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788106 monto=10 "fecha_recarga=%HACE2% 09:00" ya_tapeo=si
echo.
echo ================= 7. Recarga aplicada correctamente - tarjeta 3567788107 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788107 monto=20 "fecha_recarga=%HACE2% 08:00" ya_tapeo=si
echo.
echo ================= 8. Tarjeta bloqueada - tarjeta 3567788108 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788108 monto=5 "fecha_recarga=%AYER% 10:00" ya_tapeo=si
echo.
echo ================= 9. Monto equivocado (dice 15) - tarjeta 3567788109 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788109 monto=15 "fecha_recarga=%AYER% 11:00" ya_tapeo=si
echo.
echo ================= 10. Monto corregido (10) - tarjeta 3567788109 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788109 monto=10 "fecha_recarga=%AYER% 11:00" ya_tapeo=si
echo.
echo ================= 11. Sin movimiento en el historico (TI) - tarjeta 3567788110 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788110 monto=10 "fecha_recarga=%AYER% 16:00" ya_tapeo=si
echo.
echo ================= 12. Sin recargas virtuales (TI) - tarjeta 3567788111 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788111 monto=10 "fecha_recarga=%AYER%" ya_tapeo=si
echo.
echo ================= 13. Tarjeta que no existe - tarjeta 3567788199 =================
call npm run --silent oracle -- verificar tapeo_fallido numero_tarjeta=3567788199 monto=10 "fecha_recarga=%AYER%" ya_tapeo=si
echo.
pause
