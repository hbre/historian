@echo off
rem historian: start the standalone Historian app from cmd or PowerShell.
rem It is also part of the app (folder bin). Git Bash uses the script without an extension.
setlocal DisableDelayedExpansion

if "%~1"=="-h" goto usage
if "%~1"=="--help" goto usage
if not "%~2"=="" (
  >&2 echo historian: only one path is supported
  exit /b 2
)

set "app=%HISTORIAN_APP%"
if defined app goto found
for %%p in (
  "%~dp0..\historian.exe"
  "%~dp0..\src-tauri\target\release\historian.exe"
  "%LOCALAPPDATA%\Historian\historian.exe"
) do if not defined app if exist "%%~fp" set "app=%%~fp"
:found
if not exist "%app%" (
  >&2 echo historian: historian.exe not found. Install the app or set HISTORIAN_APP.
  exit /b 1
)

set "target=%~1"
if defined target goto path
git rev-parse --show-toplevel >nul 2>&1
if errorlevel 1 (
  >&2 echo historian: not inside a Git working tree: "%CD%"
  exit /b 1
)
rem Without the output of this script: who reads it would wait for the end of the app.
start "" "%app%" <nul >nul 2>&1
exit /b

:path
rem A backslash at the end would escape the quote.
if "%target:~-1%"=="\" set "target=%target%."
start "" "%app%" "%target%" <nul >nul 2>&1
exit /b

:usage
echo Usage: historian [path]
echo        historian --help
echo.
echo Opens the log of the Git repository that contains the current directory, or the
echo log of a file or directory, in a window of the Historian app.
echo.
echo The app is searched in this order: %%HISTORIAN_APP%% (path of historian.exe), the app or
echo the build of the repository this script belongs to, %%LOCALAPPDATA%%\Historian.
exit /b 0
