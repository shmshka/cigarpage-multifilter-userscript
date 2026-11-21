@echo off
rem Copy this script into a repo and run it there: it creates symlinks in the
rem current directory (.opencode, opencode-launcher.cmd) pointing back to the
rem base config repo, and ensures a visible .git folder exists. Behavior rules
rem travel with .opencode/instructions, so AGENTS.md is left to each repo. It
rem refuses to run from the base repo itself. Creating symlinks needs
rem Administrator rights or Windows Developer Mode.
setlocal
set "BASE=C:\Dev\config"

if /i "%~dp0"=="%BASE%\" (
  echo Refusing to run inside the base config repo: "%~dp0"
  echo Copy this script into a target repo and run it there.
  exit /b 1
)

for %%F in (.opencode opencode-launcher.cmd) do (
  if not exist "%BASE%\%%F" (
    echo Missing target: "%BASE%\%%F"
    exit /b 1
  )
)

if exist ".opencode" (echo .opencode already exists, skipping) else mklink /D ".opencode" "%BASE%\.opencode"
if exist "opencode-launcher.cmd" (echo opencode-launcher.cmd already exists, skipping) else mklink "opencode-launcher.cmd" "%BASE%\opencode-launcher.cmd"

if exist ".git" (
  attrib -h -s ".git" >nul 2>&1
  echo .git already exists, ensured visible
) else (
  mkdir ".git" 2>nul
  if exist ".git" (echo .git created) else (echo Failed to create .git)
)
