param(
    [string]$ArmccBin = 'D:\Keil\Keil_V5\ARM\ARMCC\bin',
    [string]$OutputHex = (Join-Path $PSScriptRoot 'ethernet_probe.hex')
)
$ErrorActionPreference = 'Stop'
$ArmccBin = (Resolve-Path -LiteralPath $ArmccBin).Path
$OutputHex = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputHex)
$work = Join-Path (Split-Path -Parent $PSScriptRoot) 'build\ethernet-probe'
New-Item -ItemType Directory -Path $work -Force | Out-Null

Push-Location $work
try {
    & "$ArmccBin\armcc.exe" --cpu Cortex-M4 --c99 -O1 --split_sections -c "$PSScriptRoot\ethernet_probe.c" -o ethernet_probe.o
    if ($LASTEXITCODE) { throw 'ARMCC5 Ethernet probe compilation failed' }
    & "$ArmccBin\armlink.exe" "--scatter=$PSScriptRoot\keil.sct" --entry=Reset_Handler --no_scanlib ethernet_probe.o --output=ethernet_probe.axf --map --list=ethernet_probe.map
    if ($LASTEXITCODE) { throw 'ARMCC5 Ethernet probe linking failed' }
    & "$ArmccBin\fromelf.exe" --i32combined --output=ethernet_probe.hex ethernet_probe.axf
    if ($LASTEXITCODE) { throw 'ARMCC5 Ethernet probe HEX export failed' }
    Copy-Item -LiteralPath ethernet_probe.hex -Destination $OutputHex
    Get-FileHash -LiteralPath $OutputHex -Algorithm SHA256
} finally {
    Pop-Location
}
