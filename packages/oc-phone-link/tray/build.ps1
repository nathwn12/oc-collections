$ErrorActionPreference = "Stop"

Push-Location -LiteralPath $PSScriptRoot
try {
    $env:GOOS = "windows"
    $env:GOARCH = "amd64"
    $env:CGO_ENABLED = "0"

    & go build -trimpath -buildvcs=false -ldflags "-s -w -H=windowsgui" -o oc-phone-link-tray.exe .
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }

    $exe = Get-Item -LiteralPath (Join-Path $PSScriptRoot "oc-phone-link-tray.exe")
    if ($exe.Length -ge 4MB) {
        throw "oc-phone-link-tray.exe is $($exe.Length) bytes; expected under 4 MB"
    }
    Write-Host ("Built {0} ({1:N0} bytes)" -f $exe.FullName, $exe.Length)
}
finally {
    Pop-Location
}
