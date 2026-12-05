@echo off
rem ЯРБП: локальный запуск двойным кликом. Останов — Ctrl+C в этом окне.
rem Скрипт сам находит Python 3, запускает src/serve.py и держит окно при ошибке:
rem иначе при двойном клике окно закрывается вместе с сообщением и причина не видна.
title ЯРБП
chcp 65001 >nul 2>&1
setlocal
cd /d "%~dp0"

set "PY="

rem Сначала штатный лаунчер py (ставится вместе с Python), затем python из PATH.
py -3 -c "import sys" >nul 2>&1
if not errorlevel 1 set "PY=py -3"

if not defined PY (
  python -c "import sys; raise SystemExit(0 if sys.version_info[0] == 3 else 1)" >nul 2>&1
  if not errorlevel 1 set "PY=python"
)

if not defined PY goto nopython

set "YARBP_SERVE_PAUSE=1"
%PY% "%~dp0serve.py" %*
set "CODE=%ERRORLEVEL%"

if not "%CODE%"=="0" (
  echo.
  echo Сервер завершился с кодом %CODE%. Сообщение об ошибке — выше.
  pause
)
exit /b %CODE%

:nopython
echo.
echo Не найден Python 3 — запускать нечем.
echo Установите его с https://www.python.org/downloads/ и запустите serve.cmd снова.
echo При установке включите галочку "Add python.exe to PATH".
echo.
pause
exit /b 1
