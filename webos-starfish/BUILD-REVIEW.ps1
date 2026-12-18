# Build an opt-in, separate review app from committed sources. Does not modify
# the checkout, existing builds, TV, or release packaging.
param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot 'fixed'),
    [ValidateSet('normal','modern')][string]$Frontend = 'normal'
)
$ErrorActionPreference = 'Stop'
function Check-Exit($Step) { if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit $LASTEXITCODE)" } }
function To-WslPath([string]$Path) {
    $p = [IO.Path]::GetFullPath($Path)
    if ($p -notmatch '^[A-Za-z]:\\') { throw "Expected a Windows drive path: $p" }
    return ('/mnt/' + $p.Substring(0,1).ToLowerInvariant() + '/' + $p.Substring(3).Replace('\','/'))
}
$repo = Split-Path $PSScriptRoot -Parent
$dest = [IO.Path]::GetFullPath($OutputDirectory)
$stage = Join-Path ([IO.Path]::GetTempPath()) ('litefin-starfish-review-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$archive = Join-Path $stage 'source.zip'
$src = Join-Path $stage 'source'
$oldService = $env:LITEFIN_PHASE4_SERVICE
try {
    & git -C $repo archive --format=zip "-o$archive" HEAD; Check-Exit 'Export committed source'
    Expand-Archive -LiteralPath $archive -DestinationPath $src
    $sf = Join-Path $src 'webos-starfish'
    & wsl.exe python3 (To-WslPath (Join-Path $sf 'PREPARE-STAGING.py')) (To-WslPath $src); Check-Exit 'Experimental staging identity'
    & wsl.exe bash (To-WslPath (Join-Path $sf 'native/tests/run-security-test.sh')); Check-Exit 'Native security checks'
    & wsl.exe bash (To-WslPath (Join-Path $sf 'native/tests/run-track-metadata-test.sh')); Check-Exit 'Track title checks'
    & wsl.exe bash (To-WslPath (Join-Path $sf 'native/tests/run-http-test.sh')); Check-Exit 'HTTP integration tests'
    & wsl.exe bash (To-WslPath (Join-Path $sf 'native/tests/run-mock.sh')); Check-Exit 'Native mock tests'
    & wsl.exe python3 (To-WslPath (Join-Path $sf 'native/tests/run-usb-test.py')); Check-Exit 'USB tests'
    & wsl.exe python3 (To-WslPath (Join-Path $sf 'native/tests/run-usb-resume-test.py')); Check-Exit 'USB resume tests'
    # Existing Phase3C2 FFmpeg prefix is reused if its configuration matches.
    & wsl.exe bash (To-WslPath (Join-Path $sf 'BUILD-HTTP-FFMPEG.sh')); Check-Exit 'HTTP FFmpeg'
    & wsl.exe bash (To-WslPath (Join-Path $sf 'native/BUILD-NATIVE.sh')); Check-Exit 'ARM service build'
    Push-Location $src
    try {
        & npm.cmd ci; Check-Exit 'npm ci'
        & node --test tests/Phase4Starfish.test.js tests/Phase4Ui.test.js tests/Phase4Usb.test.js tests/StarfishAvailability.test.js; Check-Exit 'Starfish JS tests'
        $env:LITEFIN_PHASE4_SERVICE = Join-Path $sf 'native/service'
        $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
        & npm.cmd run "package:webos-$Frontend"; Check-Exit 'webOS experimental package'
        $variant = (Get-Culture).TextInfo.ToTitleCase($Frontend)
        $ipk = Join-Path $src "Litefin-$version-webOS-$variant.ipk"
        if (!(Test-Path -LiteralPath $ipk)) { throw "Missing IPK: $ipk" }
        $output = Join-Path $dest "Litefin-$version-webOS-Starfish-Experimental-$variant.ipk"
        & wsl.exe python3 (To-WslPath (Join-Path $sf 'VERIFY-AND-FIX-IPK.py')) (To-WslPath $ipk) (To-WslPath $output); Check-Exit 'Package checks'
        Write-Host "READY: $output" -ForegroundColor Green
    } finally { Pop-Location }
} finally {
    if ($null -eq $oldService) { Remove-Item Env:LITEFIN_PHASE4_SERVICE -ErrorAction SilentlyContinue }
    else { $env:LITEFIN_PHASE4_SERVICE = $oldService }
    Remove-Item -LiteralPath $stage -Recurse -Force
}
