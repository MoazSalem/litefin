# Build an opt-in, separate review app from committed sources. Does not modify
# the checkout, existing builds, TV, or release packaging.
param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'fixed'))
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
    # Identity is changed only in this staging copy, never in upstream source.
    $files = @('appinfo.json','services/package.json','services/services.json',
        'services/service.js','src/api/ApiClient.js','src/index.js',
        'src/webos/WebOSAdapter.js','src/webos/LaunchTargetManager.js')
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    foreach ($relative in $files) {
        $file = Join-Path $src $relative
        $contents = [IO.File]::ReadAllText($file)
        if ($relative -eq 'appinfo.json') {
            $manifest = $contents | ConvertFrom-Json
            if ($manifest.id -ne 'org.litefin.app') { throw 'Unexpected source app ID' }
            $manifest.title = 'Litefin Phase4'
            $contents = $manifest | ConvertTo-Json -Depth 30
        }
        [IO.File]::WriteAllText($file, $contents.Replace('org.litefin.app','org.litefin.phase4'), $utf8)
    }
    $sf = Join-Path $src 'webos-starfish'
    & wsl.exe bash (To-WslPath (Join-Path $sf 'native/tests/run-mock.sh')); Check-Exit 'Native mock tests'
    & wsl.exe python3 (To-WslPath (Join-Path $sf 'native/tests/run-usb-test.py')); Check-Exit 'USB tests'
    # Existing Phase3C2 FFmpeg prefix is reused if its configuration matches.
    & wsl.exe bash (To-WslPath (Join-Path $sf 'BUILD-HTTP-FFMPEG.sh')); Check-Exit 'HTTP FFmpeg'
    & wsl.exe bash (To-WslPath (Join-Path $sf 'native/BUILD-NATIVE.sh')); Check-Exit 'ARM service build'
    Push-Location $src
    try {
        & npm.cmd ci; Check-Exit 'npm ci'
        & node --test tests/Phase4Starfish.test.js tests/Phase4Ui.test.js tests/Phase4Usb.test.js tests/StarfishAvailability.test.js; Check-Exit 'Starfish JS tests'
        $env:LITEFIN_PHASE4_SERVICE = Join-Path $sf 'native/service'
        $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
        & npm.cmd run package:webos-normal; Check-Exit 'webOS normal package'
        $ipk = Join-Path $src "Litefin-$version-webOS-Normal.ipk"
        if (!(Test-Path -LiteralPath $ipk)) { throw "Missing IPK: $ipk" }
        $output = Join-Path $dest "Litefin-$version-Starfish-Review.ipk"
        & wsl.exe python3 (To-WslPath (Join-Path $sf 'VERIFY-AND-FIX-IPK.py')) (To-WslPath $ipk) (To-WslPath $output); Check-Exit 'Package checks'
        Write-Host "READY: $output" -ForegroundColor Green
    } finally { Pop-Location }
} finally {
    if ($null -eq $oldService) { Remove-Item Env:LITEFIN_PHASE4_SERVICE -ErrorAction SilentlyContinue }
    else { $env:LITEFIN_PHASE4_SERVICE = $oldService }
    Remove-Item -LiteralPath $stage -Recurse -Force
}
