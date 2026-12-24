$ErrorActionPreference = 'Stop'
$check = Join-Path $PSScriptRoot 'check-index.ps1'
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ('oc-collections-check-index-selftest-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $temp | Out-Null
$fail = 0
try {
    $emptyFixture = Join-Path $temp 'no-index-rows.md'
    Set-Content -LiteralPath $emptyFixture -Encoding utf8 -Value @(
        '# Not an index',
        '',
        'This file has a heading and prose, but no index table rows.',
        ''
    )
    $phantomFixture = Join-Path $temp 'phantom-package.md'
    $realReadme = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..' 'README.md') -Raw
    $phantomRow = '| phantom-pkg | Phantom package. | not on npm | [repo](https://example.com) |'
    Set-Content -LiteralPath $phantomFixture -Encoding utf8 -Value ($realReadme.TrimEnd() + "`n`n" + $phantomRow + "`n")

    $phaseA = @(
        [pscustomobject]@{ Key = 0; Kind = 'empty' }
        [pscustomobject]@{ Key = 1; Kind = 'phantom' }
        [pscustomobject]@{ Key = 2; Kind = 'positive' }
    ) | ForEach-Object -Parallel {
        $key = $_.Key
        $kind = $_.Kind
        $ck = $using:check
        $emptyFx = $using:emptyFixture
        $phantomFx = $using:phantomFixture
        $lines = @()
        $f = 0
        $out = @()
        $exit = 0
        if ($kind -eq 'empty') {
            $out = @(& pwsh -NoProfile -File $ck --structural -Path $emptyFx 2>&1)
            $exit = $LASTEXITCODE
            $lines += ('negative control (zero rows): exit={0}' -f $exit)
            $out | ForEach-Object { $lines += ('  ' + $_) }
            if ($exit -eq 0) {
                $lines += 'FAIL: a zero-row input exited 0'
                $f++
            }
            if (-not ($out -match 'no index rows recognised')) {
                $lines += 'FAIL: a zero-row input did not name the failure'
                $f++
            }
        } elseif ($kind -eq 'phantom') {
            $out = @(& pwsh -NoProfile -File $ck --structural -Path $phantomFx 2>&1)
            $exit = $LASTEXITCODE
            $lines += ('negative control (phantom package): exit={0}' -f $exit)
            $out | Where-Object { $_ -match 'phantom-pkg|no such package' } | ForEach-Object { $lines += ('  ' + $_) }
            if ($exit -eq 0) {
                $lines += 'FAIL: a table naming a non-existent package exited 0'
                $f++
            }
            if (-not ($out -match 'phantom-pkg' -and $out -match 'no such package')) {
                $lines += 'FAIL: the phantom-package failure was not named'
                $f++
            }
        } else {
            $out = @(& pwsh -NoProfile -File $ck --structural 2>&1)
            $exit = $LASTEXITCODE
            $sum = ($out | Where-Object { $_ -match '^structural:' } | Select-Object -Last 1)
            $lines += ('positive control (README): exit={0}; {1}' -f $exit, $sum)
            if ($exit -ne 0) {
                $lines += 'FAIL: the real README did not pass the structural check'
                $f++
            }
            if ($sum -notmatch '^structural: rows=(\d+) .* failed=0$' -or [int]$Matches[1] -lt 1) {
                $lines += 'FAIL: the structural run recognised no rows'
                $f++
            }
        }
        [pscustomobject]@{ Key = $key; Lines = $lines; Fail = $f; Out = $out; Exit = $exit }
    } -ThrottleLimit 8
    foreach ($r in ($phaseA | Sort-Object Key)) {
        $r.Lines | ForEach-Object { Write-Output $_ }
        $fail += $r.Fail
    }
    $posResult = @($phaseA | Where-Object { $_.Key -eq 2 })[0]
    $posOut = @($posResult.Out)
    $posExit = $posResult.Exit
    $summary = ($posOut | Where-Object { $_ -match '^structural:' } | Select-Object -Last 1)

    $tableLines = @($realReadme -split "`r?`n" | Where-Object { $_ -match '^\|' })
    $readmeRows = 0
    $readmePackages = 0
    if ($summary -match '^structural: rows=(\d+) packages=(\d+) omitted=(\d+) ') {
        $readmeRows = [int]$Matches[1]
        $readmePackages = [int]$Matches[2]
        $readmeOmitted = [int]$Matches[3]
    }
    $headerCases = @(
        [pscustomobject]@{ Label = 'Package'; Exit = 0; Rows = $readmeRows; Packages = $readmePackages; Omitted = $readmeOmitted; Extra = 0; Failed = 0 }
        [pscustomobject]@{ Label = 'Bogus'; Exit = 1; Rows = $readmeRows + 1; Packages = $readmePackages; Omitted = $readmeOmitted; Extra = 1; Failed = 1 }
    )
    $headerResults = @($headerCases | ForEach-Object -Parallel {
        $label = $_.Label
        $wantExit = $_.Exit
        $wantRows = $_.Rows
        $wantPkgs = $_.Packages
        $wantOmitted = $_.Omitted
        $wantExtra = $_.Extra
        $wantFailed = $_.Failed
        $ck = $using:check
        $tp = $using:temp
        $tl = $using:tableLines
        $lines = @()
        $f = 0
        $fixture = Join-Path $tp ('header-' + $label + '.md')
        $table = @(($tl[0] -replace '^\|[^|]*\|', ('| ' + $label + ' |'))) + @($tl | Select-Object -Skip 1)
        Set-Content -LiteralPath $fixture -Encoding utf8 -Value $table
        $headerOut = @(& pwsh -NoProfile -File $ck --structural -Path $fixture 2>&1)
        $headerExit = $LASTEXITCODE
        $headerSummary = ($headerOut | Where-Object { $_ -match '^structural:' } | Select-Object -Last 1)
        $lines += ('header token ({0}): exit={1}; {2}' -f $label, $headerExit, $headerSummary)
        $headerOut | Where-Object { $_ -match 'no such package' } | ForEach-Object { $lines += ('  ' + $_) }
        if ($headerExit -ne $wantExit) {
            $lines += ('FAIL: header {0} exited {1}, expected {2}' -f $label, $headerExit, $wantExit)
            $f++
        }
        if ($headerSummary -notmatch ('^structural: rows={0} packages={1} omitted={2} missing=0 extra={3} failed={4}$' -f $wantRows, $wantPkgs, $wantOmitted, $wantExtra, $wantFailed)) {
            $lines += ('FAIL: header {0} did not produce the expected summary' -f $label)
            $f++
        }
        if ($wantExit -ne 0 -and -not ($headerOut -match ('FAIL ' + $label) -and $headerOut -match 'no such package')) {
            $lines += ('FAIL: header {0} did not fail as a phantom package' -f $label)
            $f++
        }
        [pscustomobject]@{ Label = $label; Lines = $lines; Fail = $f }
    } -ThrottleLimit 8)
    foreach ($label in @('Package', 'Bogus')) {
        $hr = @($headerResults | Where-Object { $_.Label -eq $label })[0]
        $hr.Lines | ForEach-Object { Write-Output $_ }
        $fail += $hr.Fail
    }

    $fakeRoot = Join-Path $temp 'synthetic-root'
    $fakeScripts = Join-Path $fakeRoot 'scripts'
    New-Item -ItemType Directory -Force -Path $fakeScripts | Out-Null
    Copy-Item -LiteralPath $check -Destination $fakeScripts
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'index-registry.ps1') -Destination $fakeScripts
    $fakeCheck = Join-Path $fakeScripts 'check-index.ps1'
    $realRootManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..' 'package.json') -Raw | ConvertFrom-Json
    Set-Content -LiteralPath (Join-Path $fakeRoot 'package.json') -Encoding utf8 -Value ('{ "name": "' + $realRootManifest.name + '", "version": "' + $realRootManifest.version + '" }')
    $fakePackages = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..' 'packages') -Directory |
        Where-Object { Test-Path (Join-Path $_.FullName 'package.json') } |
        Sort-Object Name |
        ForEach-Object { $_.Name })
    function Set-FakePackage([string]$name) {
        $dir = Join-Path $fakeRoot ('packages/' + $name)
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $realManifest = Join-Path $PSScriptRoot '..' 'packages' $name 'package.json'
        $real = Get-Content -LiteralPath $realManifest -Raw | ConvertFrom-Json
        Set-Content -LiteralPath (Join-Path $dir 'package.json') -Encoding utf8 -Value ('{ "name": "' + $real.name + '", "version": "' + $real.version + '" }')
    }
    foreach ($name in $fakePackages) { Set-FakePackage $name }

    function Set-VersionCell([string]$text, [string]$name, [string]$cell) {
        $out = foreach ($line in ($text -split "`r?`n")) {
            if ($line -match ('^\| ' + [regex]::Escape($name) + ' \|')) {
                $cells = $line.Trim().Trim('|').Split('|')
                $cells[2] = ' ' + $cell + ' '
                '|' + ($cells -join '|') + '|'
            } else { $line }
        }
        return ($out -join "`n")
    }
    $versionCases = @(
        [pscustomobject]@{
            What   = 'released package, version literal in static cell'
            Name   = 'oc-harness-setup'
            Cell   = '`0.0.1`'
            Needle = 'version cell carries a version literal'
        }
    )
    foreach ($case in $versionCases) {
        $versionFixture = Join-Path $temp ('version-' + $case.Name + '.md')
        Set-Content -LiteralPath $versionFixture -Encoding utf8 -Value (Set-VersionCell $realReadme $case.Name $case.Cell)
        $versionOut = @(& pwsh -NoProfile -File $fakeCheck --structural -Path $versionFixture 2>&1)
        $versionExit = $LASTEXITCODE
        $versionSummary = ($versionOut | Where-Object { $_ -match '^structural:' } | Select-Object -Last 1)
        Write-Output ('version guard ({0}): exit={1}; {2}' -f $case.What, $versionExit, $versionSummary)
        $versionOut | Where-Object { $_ -match ('FAIL ' + $case.Name) } | ForEach-Object { Write-Output ('  ' + $_) }
        if ($versionExit -eq 0) {
            Write-Output ('FAIL: {0} exited 0' -f $case.What)
            $fail++
        }
        if (-not ($versionOut -match [regex]::Escape($case.Name) -and $versionOut -match $case.Needle)) {
            Write-Output ('FAIL: {0} was not named as {1}' -f $case.What, $case.Needle)
            $fail++
        }
        if ($versionSummary -notmatch 'failed=1$') {
            Write-Output ('FAIL: {0} did not report one failure' -f $case.What)
            $fail++
        }
    }

    . (Join-Path $PSScriptRoot 'index-registry.ps1')
    $script:RegistryScope['external-fixture'] = [pscustomobject]@{
        Scope  = 'external'
        Reason = 'selftest fixture: released from its own repository'
    }
    $scopeCases = @(
        [pscustomobject]@{ Name = 'released package, stale repository metadata'; Expected = $false; Actual = (Test-RepositoryMetadata '@nathwn12/oc-bifrost' 'git+https://github.com/nathwn12/oc-bifrost.git') }
        [pscustomobject]@{ Name = 'released package, monorepo metadata'; Expected = $true; Actual = (Test-RepositoryMetadata '@nathwn12/oc-bifrost' 'git+https://github.com/nathwn12/oc-collections.git') }
        [pscustomobject]@{ Name = 'externally released package, original metadata'; Expected = $true; Actual = (Test-RepositoryMetadata 'external-fixture' 'git+https://github.com/nathwn12/external-fixture.git') }
        [pscustomobject]@{ Name = 'unclassified package'; Expected = $false; Actual = (Test-RepositoryMetadata 'mystery-pkg' 'git+https://github.com/nathwn12/oc-collections.git') }
    )
    foreach ($case in $scopeCases) {
        Write-Output ('scope control ({0}): expected={1} actual={2}' -f $case.Name, $case.Expected, $case.Actual)
        if ($case.Actual -ne $case.Expected) {
            Write-Output ('FAIL: ' + $case.Name)
            $fail++
        }
    }

    $shelfFixture = Join-Path $temp 'shelf.md'
    $shelfLines = @(
        '# Shelf index',
        '',
        '| Package | Kind | Version | What it does | Install |',
        '| --- | --- | --- | --- | --- |',
        '| oc-bifrost | plugin | `1.6.13` | Scoped fixture row. | Add `@nathwn12/oc-bifrost` to your `plugins`. |',
        '| oc-flight-deck | plugin | `0.21.0` | Fixture row with a published pin. | Add `oc-flight-deck` to your `plugins`. |',
        '| oc-harness-setup | CLI | `1.0.0` | Fixture row. | `npx -y oc-harness-setup setup` |',
        '| oc-talk | private | not published | Private fixture row. | Nothing installs it. |',
        '| oc-collections | repo | — | The index itself. | — |',
        ''
    )
    Set-Content -LiteralPath $shelfFixture -Encoding utf8 -Value $shelfLines
    $shelfText = Get-Content -LiteralPath $shelfFixture -Raw
    $shelfRepoLinks = [regex]::Matches($shelfText, '\[repo\]\(http').Count
    $shelfNpmLinks = [regex]::Matches($shelfText, '\[npm\]\(http').Count
    Write-Output ('shelf fixture: repo-links={0} npm-links={1}' -f $shelfRepoLinks, $shelfNpmLinks)
    if ($shelfRepoLinks -ne 0 -or $shelfNpmLinks -ne 0) {
        Write-Output 'FAIL: the shelf fixture carries a link, so it cannot prove the old filter saw no rows'
        $fail++
    }

    $registryDir = Join-Path $temp 'registry'
    New-Item -ItemType Directory -Force -Path $registryDir | Out-Null
    function Set-RegistryDoc([string]$file, [string]$name, [string]$version) {
        $doc = '{ "name": "' + $name + '", "versions": { "' + $version + '": {} }, "repository": { "type": "git", "url": "git+https://github.com/nathwn12/oc-collections.git" } }'
        Set-Content -LiteralPath (Join-Path $registryDir $file) -Encoding utf8 -Value $doc
    }
    Set-RegistryDoc 'nathwn12__oc-bifrost.json' '@nathwn12/oc-bifrost' '1.6.13'
    Set-RegistryDoc 'oc-flight-deck.json' 'oc-flight-deck' '0.21.0'
    Set-RegistryDoc 'oc-harness-setup.json' 'oc-harness-setup' '1.0.0'

    $staticFixture = Join-Path $temp 'static-index.md'
    Set-Content -LiteralPath $staticFixture -Encoding utf8 -Value @(
        '# Static index',
        '',
        '| Package | Kind | Version | What it does | Install |',
        '| --- | --- | --- | --- | --- |',
        '| oc-title | plugin | - | Static fixture row. | Add `oc-title` to your `plugins`. |',
        '| oc-collections | repo | — | The index itself. | — |',
        ''
    )
    $ocTitleManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..' 'packages' 'oc-title' 'package.json') -Raw | ConvertFrom-Json
    Set-RegistryDoc 'oc-title.json' 'oc-title' $ocTitleManifest.version
    $staticStaleFixture = Join-Path $temp 'static-index-stale.md'
    Set-Content -LiteralPath $staticStaleFixture -Encoding utf8 -Value @(
        '# Static index, one row missing from the registry',
        '',
        '| Package | Kind | Version | What it does | Install |',
        '| --- | --- | --- | --- | --- |',
        '| rea-shim | CLI | - | Static fixture row. | `npx -y rea-shim` |',
        '| oc-collections | repo | — | The index itself. | — |',
        ''
    )

    $staleFixture = Join-Path $temp 'shelf-stale.md'
    Set-Content -LiteralPath $staleFixture -Encoding utf8 -Value (Set-VersionCell $shelfText 'oc-flight-deck' '`9.9.9`')

    $previousFixtures = $env:CHECK_INDEX_REGISTRY_FIXTURES
    $env:CHECK_INDEX_REGISTRY_FIXTURES = $registryDir
    try {
        $registryCases = @(
            [pscustomobject]@{
                Key     = 0
                What    = 'shelf table, every pin published'
                Path    = $shelfFixture
                Args    = @()
                Exit    = 0
                Summary = '^registry: checked=3 failed=0$'
                Needles = @('PASS oc-bifrost.*@nathwn12/oc-bifrost', 'PASS oc-flight-deck', 'PASS oc-harness-setup', 'SKIP oc-talk', 'SKIP oc-collections')
            }
            [pscustomobject]@{
                Key     = 1
                What    = 'shelf table, not-yet-released pin'
                Path    = $staleFixture
                Args    = @()
                Exit    = 1
                Summary = '^registry: checked=3 failed=1$'
                Needles = @('FAIL oc-flight-deck.*version 9\.9\.9 not published')
            }
            [pscustomobject]@{
                Key     = 2
                What    = '--package names a target row'
                Path    = $shelfFixture
                Args    = @('--package', 'oc-flight-deck')
                Exit    = 0
                Summary = '^registry: checked=1 failed=0$'
                Needles = @('PASS oc-flight-deck')
            }
            [pscustomobject]@{
                Key     = 3
                What    = '--package names an absent row'
                Path    = $shelfFixture
                Args    = @('--package', 'oc-not-in-the-table')
                Exit    = 1
                Summary = $null
                Needles = @("FAILED: no index row for package 'oc-not-in-the-table'")
            }
            [pscustomobject]@{
                Key     = 4
                What    = '--package names a non-target row'
                Path    = $shelfFixture
                Args    = @('--package', 'oc-talk')
                Exit    = 1
                Summary = $null
                Needles = @('not an installation target')
            }
            [pscustomobject]@{
                Key     = 5
                What    = 'static index, manifest version published'
                Path    = $staticFixture
                Args    = @()
                Exit    = 0
                Summary = '^registry: checked=1 failed=0$'
                Needles = @('PASS oc-title', 'SKIP oc-collections')
            }
            [pscustomobject]@{
                Key     = 6
                What    = 'static index, --package names a static row'
                Path    = $staticFixture
                Args    = @('--package', 'oc-title')
                Exit    = 0
                Summary = '^registry: checked=1 failed=0$'
                Needles = @('PASS oc-title')
            }
            [pscustomobject]@{
                Key     = 7
                What    = 'static index, manifest version absent from registry'
                Path    = $staticStaleFixture
                Args    = @('--package', 'rea-shim')
                Exit    = 1
                Summary = $null
                Needles = @('FAIL rea-shim.*HTTP 404')
            }
        )
        $shelfResults = @($registryCases | ForEach-Object -Parallel {
            $key = $_.Key
            $what = $_.What
            $pth = $_.Path
            $argvIn = @(@($_.Args) | Where-Object { $_ -ne $null })
            $wantExit = $_.Exit
            $wantSummary = $_.Summary
            $needles = @(@($_.Needles) | Where-Object { $_ -ne $null })
            $fc = $using:fakeCheck
            $lines = @()
            $f = 0
            $caseArgv = @('--registry') + $argvIn + @('-Path', $pth)
            $caseOut = @(& pwsh -NoProfile -File $fc @caseArgv 2>&1)
            $caseExit = $LASTEXITCODE
            $lines += ('shelf registry ({0}): exit={1}' -f $what, $caseExit)
            $caseOut | Where-Object { $_ -match '^(PASS|FAIL|SKIP|FAILED|INFO|registry:)' } | ForEach-Object { $lines += ('  ' + $_) }
            if ($caseExit -ne $wantExit) {
                $lines += ('FAIL: shelf registry {0} exited {1}, expected {2}' -f $what, $caseExit, $wantExit)
                $f++
            }
            foreach ($needle in $needles) {
                if (@($caseOut | Where-Object { $_ -match $needle }).Count -eq 0) {
                    $lines += ('FAIL: shelf registry {0} never showed {1}' -f $what, $needle)
                    $f++
                }
            }
            if ($wantSummary -and @($caseOut | Where-Object { $_ -match $wantSummary }).Count -eq 0) {
                $lines += ('FAIL: shelf registry {0} did not produce the expected summary' -f $what)
                $f++
            }
            [pscustomobject]@{ Key = $key; Lines = $lines; Fail = $f }
        } -ThrottleLimit 8)
        foreach ($sr in ($shelfResults | Sort-Object Key)) {
            $sr.Lines | ForEach-Object { Write-Output $_ }
            $fail += $sr.Fail
        }
    } finally {
        if ($null -eq $previousFixtures) {
            Remove-Item Env:\CHECK_INDEX_REGISTRY_FIXTURES -ErrorAction SilentlyContinue
        } else {
            $env:CHECK_INDEX_REGISTRY_FIXTURES = $previousFixtures
        }
    }
} finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Output ('selftest failed={0}' -f $fail)
exit $(if ($fail -eq 0) { 0 } else { 1 })
