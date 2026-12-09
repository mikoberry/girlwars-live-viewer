@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
title Girl Wars Live Viewer - Cloudflare Pages Deploy

if "%GIRLWARS_PAGES_PROJECT%"=="" set "GIRLWARS_PAGES_PROJECT=girlwars-live-viewer"

:menu
cls
echo.
echo  ============================================================
echo    Girl Wars Live Viewer  -  Cloudflare Pages Deploy
echo  ============================================================
echo.
echo    Project  %GIRLWARS_PAGES_PROJECT%
echo    Hidden   live2d,battle,story (edit GIRLWARS_HIDDEN_CATEGORIES in .env)
echo.
echo    [1] Show remote deploy status
echo    [2] Incremental publish (refresh -^> plan -^> build -^> upload)
echo    [3] Only generate the publish plan
echo    [4] Refresh local model manifest
echo    [0] Exit
echo.
set "choice="
set /p "choice=Choose [0-4]: "

if "%choice%"=="1" goto :status
if "%choice%"=="2" goto :publish
if "%choice%"=="3" goto :plan
if "%choice%"=="4" goto :refresh
if "%choice%"=="0" goto :end
goto :menu

:status
cls
echo.
echo  [Remote deploy status]
echo.
node scripts/deploy-cf.mjs status
if errorlevel 1 goto :fail
echo.
pause
goto :menu

:refresh
cls
echo.
echo  [Refresh local model manifest]
echo.
call npm run model:list
if errorlevel 1 goto :fail
echo.
pause
goto :menu

:plan
cls
echo.
set "count="
set /p "count=Models to add this batch (Enter = 30): "
if "%count%"=="" set "count=30"
echo.
node scripts/deploy-cf.mjs next %count%
if errorlevel 1 goto :fail
echo.
pause
goto :menu

:publish
cls
echo.
echo  [1/5] Refreshing local model manifest...
call npm run model:list
if errorlevel 1 goto :fail
echo.
echo  [2/5] Computing incremental plan...
set "count="
set /p "count=Models to add this batch (Enter = 30): "
if "%count%"=="" set "count=30"
echo.
node scripts/deploy-cf.mjs next %count%
if errorlevel 1 goto :fail
echo.
echo  [3/5] Plan ready. Cloudflare Pages replaces the whole site;
echo         previously published models are redeployed together.
set "confirm=Y"
set /p "confirm=Continue? [Y/N, default Y]: "
if /i not "%confirm%"=="Y" goto :menu
echo.
echo  [4/5] Building static assets...
call npm run build
if errorlevel 1 goto :fail
call node scripts/build-cf.mjs
if errorlevel 1 goto :fail
echo.
echo  [5/5] Uploading to Cloudflare Pages...
call npx --yes wrangler pages deploy dist --project-name %GIRLWARS_PAGES_PROJECT% --branch main
if errorlevel 1 goto :fail
echo.
echo  Publish finished. Remote status:
echo.
node scripts/deploy-cf.mjs status
echo.
pause
goto :menu

:fail
echo.
echo  Previous step failed. Check the log above.
echo.
pause
goto :menu

:end
endlocal
