@echo off
setlocal
if defined TOOLGATE_NODE (
  "%TOOLGATE_NODE%" "%~dp0bin\toolgate.mjs" %*
) else (
  node "%~dp0bin\toolgate.mjs" %*
)
