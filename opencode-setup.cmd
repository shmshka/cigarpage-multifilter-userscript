@echo off
rem Copy this script into a repo and run it there: it creates symlinks in the
rem current directory (.opencode, AGENTS.md, opencode-launcher.cmd) pointing
rem back to the base config repo. It refuses to run from the base repo itself.
rem Creating symlinks needs Administrator rights or Windows Developer Mode.
setlocal
set "BASE=C:\Dev\config"

if /i "%~dp0"=="%BASE%\" (
  echo Refusing to run inside the base config repo: "%~dp0"
  echo Copy this script into a target repo and run it there.
  exit /b 1
)

for %%F in (.opencode AGENTS.md opencode-launcher.cmd) do (
  if not exist "%BASE%\%%F" (
    echo Missing target: "%BASE%\%%F"
    exit /b 1
  )
)

if exist ".opencode" (echo .opencode already exists, skipping) else mklink /D ".opencode" "%BASE%\.opencode"
if exist "AGENTS.md" (echo AGENTS.md already exists, skipping) else mklink "AGENTS.md" "%BASE%\AGENTS.md"
if exist "opencode-launcher.cmd" (echo opencode-launcher.cmd already exists, skipping) else mklink "opencode-launcher.cmd" "%BASE%\opencode-launcher.cmd"
