@echo off
rem Starts the U-TradeX platform and opens it in your browser (needs Node.js; the project folder must have been set up with "npm install" once).
cd /d "%~dp0"
if not exist node_modules (
  echo Installing the first time, please wait...
  call npm install
)
start "" "http://localhost:3000/"
call npm run dev
