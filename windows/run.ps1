# Keeps the bridge running. Started at logon by the scheduled task that install.ps1 creates.
$root = Split-Path $PSScriptRoot
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$log = Join-Path $root 'logs\bridge.log'
while ($true) {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
    # cmd does the redirection: PowerShell 5 would wrap each stderr line in an error record.
    & cmd.exe /d /c "`"`"$node`" `"--env-file=$root\bridge.env`" `"$root\src\bridge.js`" >> `"$log`" 2>&1`""
    Start-Sleep -Seconds 5
}
