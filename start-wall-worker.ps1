param(
    [string]$DataDir = (Join-Path $PSScriptRoot 'data'),
    [string]$PipelineDir = 'C:\3droom_new\room-wall-pipeline',
    [string]$PipelinePython = 'C:\3droom_new\.venv\Scripts\python.exe',
    [string]$Meshroom = 'C:\3d\Meshroom-2023.3.0',
    [string]$Blender = 'C:\blender-4.5.9-windows-x64\blender-4.5.9-windows-x64\blender.exe',
    [string]$VisionPython = 'C:\room3d\.venv\Scripts\python.exe',
    [string]$CheckPhotos,
    [string]$CheckMeasurements
)

$ErrorActionPreference = 'Stop'
$workerScript = Join-Path $PSScriptRoot 'wall_worker.py'
$workerArguments = @('--data', $DataDir, '--pipeline', $PipelineDir, '--meshroom', $Meshroom,
    '--blender', $Blender, '--vision-python', $VisionPython)
if ($CheckPhotos -or $CheckMeasurements) {
    if (-not $CheckPhotos -or -not $CheckMeasurements) {
        throw 'Provide both -CheckPhotos and -CheckMeasurements.'
    }
    $workerArguments += @('--check', $CheckPhotos, $CheckMeasurements)
}
& $PipelinePython -u $workerScript @workerArguments
exit $LASTEXITCODE
