param(
    [string]$Version = '',
    [string]$WindowsFile = '',
    [string]$RefinioWorkspaceRoot = '',
    [string]$Channel = 'latest',
    [string]$RemoteHost = 'juergen@89.167.55.116',
    [switch]$SkipPublicDeploy
)

$ErrorActionPreference = 'Stop'

$filerRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $RefinioWorkspaceRoot) {
    $RefinioWorkspaceRoot = [IO.Path]::GetFullPath((Join-Path $filerRoot '..\refinio'))
}
if (-not $Version) {
    $pkg = Get-Content -LiteralPath (Join-Path $filerRoot 'one.provider\package.json') -Raw | ConvertFrom-Json
    $Version = [string]$pkg.version
}
if (-not $Version) {
    throw 'Missing OneFiler release version.'
}
if (-not $WindowsFile) {
    $WindowsFile = Join-Path $filerRoot "dist\OneFiler-$Version-setup.exe"
}
$WindowsFile = [IO.Path]::GetFullPath($WindowsFile)
if (-not (Test-Path -LiteralPath $WindowsFile -PathType Leaf)) {
    throw "Missing OneFiler Windows installer: $WindowsFile (run pnpm package:windows first)"
}

$checksumFile = "$WindowsFile.sha256"
if (Test-Path -LiteralPath $checksumFile -PathType Leaf) {
    $expected = ((Get-Content -LiteralPath $checksumFile -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    $actual = (Get-FileHash -LiteralPath $WindowsFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expected -ne $actual) {
        throw "Installer SHA-256 mismatch against $checksumFile (expected $expected, got $actual)"
    }
}

$publishScript = Join-Path $RefinioWorkspaceRoot 'packages\refinio.one\scripts\deploy-filer-downloads.sh'
if (-not (Test-Path -LiteralPath $publishScript -PathType Leaf)) {
    throw "Missing refinio.one OneFiler publisher: $publishScript"
}

$gitBash = 'C:\Program Files\Git\bin\bash.exe'
if (-not (Test-Path -LiteralPath $gitBash -PathType Leaf)) {
    throw "Git Bash not found at $gitBash"
}

$argsList = @(
    $publishScript,
    '--version', $Version,
    '--channel', $Channel,
    '--host', $RemoteHost,
    '--windows-file', $WindowsFile,
    '--windows-arch', 'x64'
)
if ($SkipPublicDeploy) {
    $argsList += '--skip-public-deploy'
}

& $gitBash @argsList
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
