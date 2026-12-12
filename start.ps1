param(
    [ValidateRange(1, 65535)]
    [int]$Port = 8000,
    [switch]$Rebuild
)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $room3dPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $room3dPython)) {
        python -m venv .venv
        if ($LASTEXITCODE -ne 0) { throw 'Python environment setup failed.' }
    }

    $sitePackages = Join-Path $PSScriptRoot '.venv\Lib\site-packages'
    if (-not (Test-Path -LiteralPath (Join-Path $sitePackages 'fastapi\__init__.py')) -or
        -not (Test-Path -LiteralPath (Join-Path $sitePackages 'uvicorn\__init__.py')) -or
        -not (Test-Path -LiteralPath (Join-Path $sitePackages 'PIL\__init__.py'))) {
        & $room3dPython -m pip --no-cache-dir --disable-pip-version-check install -r requirements.txt
        if ($LASTEXITCODE -ne 0) { throw 'Python dependency installation failed.' }
    }

    if ($Rebuild -or -not (Test-Path -LiteralPath 'dist\index.html')) {
        if (-not (Test-Path -LiteralPath 'node_modules\.bin\vite.cmd')) {
            $room3dNpmCache = Join-Path ([System.IO.Path]::GetTempPath()) 'room3d-npm-cache'
            npm.cmd ci --cache $room3dNpmCache --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
        }
        npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    }

    Write-Host "Room3D is available at http://127.0.0.1:$Port"
    & $room3dPython -m uvicorn server:app --host 127.0.0.1 --port $Port
}
finally {
    Pop-Location
}
