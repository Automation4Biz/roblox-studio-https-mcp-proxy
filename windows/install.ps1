<#
Installs the bridge on the Windows machine that runs Roblox Studio. Run it as administrator (or SYSTEM).
Running it again updates the settings.

  -Token      Shared secret, at least 32 characters; the gateway uses the same one
  -AllowFrom  The only IP address (or addresses) that may reach the bridge: the gateway's machine
  -User       Windows user whose desktop session has Studio open
  -IdleMinutes  Close Studio after this long without calls or an open place; 0 keeps it open
#>
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]{32,}$')][string]$Token,
    [Parameter(Mandatory)][string[]]$AllowFrom,
    [Parameter(Mandatory)][string]$User,
    [int]$Port = 8790,
    [ValidateRange(0, 1440)][int]$IdleMinutes = 20
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$task = 'Roblox Studio MCP bridge'
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
if (-not (Test-Path $node)) { throw "Node.js 22 or later is needed in $node" }
$account = (New-Object System.Security.Principal.NTAccount $User).Translate([System.Security.Principal.SecurityIdentifier])

Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue | Stop-ScheduledTask
# Stopping the task can leave its children behind, and the old bridge would keep the port. The loop goes first.
foreach ($file in 'run.cmd', 'bridge.js') {
    Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*$root*$file*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

Push-Location $root
try {
    & (Join-Path $env:ProgramFiles 'nodejs\npm.cmd') ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
} finally { Pop-Location }

# Only administrators change the code; the Studio user writes in places and logs. S-1-5-18 = SYSTEM, S-1-5-32-544 = Administrators.
foreach ($folder in 'places', 'logs') {
    New-Item -ItemType Directory -Force (Join-Path $root $folder) | Out-Null
}
& icacls.exe $root /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($account):(OI)(CI)RX" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls failed' }
foreach ($folder in 'places', 'logs') {
    & icacls.exe (Join-Path $root $folder) /grant "*$($account):(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'icacls failed' }
}

$settings = @("BRIDGE_TOKEN=$Token", "PORT=$Port", 'START_STUDIO=1', "STUDIO_IDLE_MINUTES=$IdleMinutes")
[System.IO.File]::WriteAllLines((Join-Path $root 'bridge.env'), $settings)

Get-NetFirewallRule -DisplayName $task -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $task -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -RemoteAddress $AllowFrom | Out-Null
# Windows offers to allow node.exe the first time it listens, which would open the port to everyone.
Get-NetFirewallApplicationFilter -Program $node -ErrorAction SilentlyContinue | Get-NetFirewallRule |
    Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' } | Disable-NetFirewallRule

# Studio needs a desktop, so this is a task in the user's session and not a service.
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -Command `"& '$PSScriptRoot\run.cmd'`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
$options = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $options -Force | Out-Null
Start-ScheduledTask -TaskName $task
Write-Output "Installed. The bridge runs on port $Port while $User is signed in; log in $root\logs\bridge.log"
