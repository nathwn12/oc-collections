param(
    [string]$Path
)
$ErrorActionPreference = 'Stop'

$argv = @($args)
$structuralFlag = $argv -contains '--structural'
$registryFlag = $argv -contains '--registry'
if ($structuralFlag -and $registryFlag) {
    Write-Output 'FAILED: choose --structural or --registry, not both'
    exit 2
}
$mode = if ($registryFlag) { 'registry' } else { 'structural' }

$packageFilter = $null
for ($i = 0; $i -lt $argv.Count; $i++) {
    $arg = $argv[$i]
    if ($arg -in @('--structural', '--registry')) { continue }
    if ($arg -eq '--package') {
        if ($i + 1 -ge $argv.Count) {
            Write-Output 'FAILED: --package needs a package name'
            exit 2
        }
        $packageFilter = $argv[$i + 1]
        $i++
        continue
    }
    Write-Output ("FAILED: unknown argument '{0}'" -f $arg)
    exit 2
}
if ($packageFilter -and $mode -ne 'registry') {
    Write-Output 'FAILED: --package is only meaningful with --registry'
    exit 2
}

$readme = if ($Path) { $Path } else { Join-Path $PSScriptRoot '..' 'README.md' }
$ua = @{ 'User-Agent' = 'oc-collections-index-check/1.0' }

$Omitted = @{}

$ArtifactKinds = @('plugin', 'cli', 'mcp', 'mcp-server', 'server', 'library', 'tool')

. (Join-Path $PSScriptRoot 'index-registry.ps1')

function Get-PackageLabel([string]$name) {
    if ($name -match '^@[^/]+/(.+)$') { return $Matches[1] }
    return $name
}

function Get-WorkspaceInventory {
    $rootDir = Join-Path $PSScriptRoot '..'
    $names = New-Object System.Collections.Generic.List[string]
    $versions = @{}
    $manifests = @{}
    $rootPkg = Get-Content (Join-Path $rootDir 'package.json') -Raw | ConvertFrom-Json
    $rootLabel = Get-PackageLabel $rootPkg.name
    $names.Add($rootLabel)
    $versions[$rootLabel] = $rootPkg.version
    $manifests[$rootLabel] = $rootPkg.name
    foreach ($base in @('packages', 'archive')) {
        $dir = Join-Path $rootDir $base
        if (-not (Test-Path $dir)) { continue }
        foreach ($child in @(Get-ChildItem $dir -Directory)) {
            $manifest = Join-Path $child.FullName 'package.json'
            if (-not (Test-Path $manifest)) { continue }
            $pkg = Get-Content $manifest -Raw | ConvertFrom-Json
            $label = Get-PackageLabel $pkg.name
            $names.Add($label)
            $versions[$label] = $pkg.version
            $manifests[$label] = $pkg.name
        }
    }
    return [pscustomobject]@{
        Inventory = @($names | Sort-Object -Unique)
        Versions  = $versions
        Manifests = $manifests
    }
}

$rows = @()
foreach ($line in Get-Content -LiteralPath $readme) {
    if ($line -notmatch '^\|') { continue }
    $cells = $line.Trim().Trim('|').Split('|')
    if ($cells.Count -lt 2) { continue }
    $name = $cells[0].Trim()
    if ($name -in @('Repo', 'Package') -or $name -match '^[-: ]+$') { continue }
    $rows += [pscustomobject]@{ Name = $name; Line = $line; Cells = $cells }
}

if ($rows.Count -eq 0) {
    Write-Output ("FAILED: no index rows recognised in {0}" -f $readme)
    exit 1
}

if ($mode -eq 'structural') {
    $fail = 0
    $checked = 0
    $names = @()

    foreach ($row in $rows) {
        $name = $row.Name
        $checked++
        if ($name -notmatch '^[a-z0-9][a-z0-9._-]*$') {
            Write-Output ("FAIL {0,-20} name is not well-formed" -f $name)
            $fail++
            continue
        }
        $names += $name
        Write-Output ("PASS {0,-20} name well-formed" -f $name)
    }

    $tree = Get-WorkspaceInventory
    $inventory = $tree.Inventory
    $versions = $tree.Versions
    $manifests = $tree.Manifests

    foreach ($row in $rows) {
        $name = $row.Name
        if ($name -notmatch '^[a-z0-9][a-z0-9._-]*$') { continue }
        $cell = if ($row.Cells.Count -ge 3) { $row.Cells[2].Trim() } else { '' }
        $pin = if ($cell -match '`([^`]+)`') { $Matches[1] } else { $null }
        $published = if ($manifests.ContainsKey($name)) { $manifests[$name] } else { $name }
        $scope = (Get-RegistryScope $published).Scope
        if ($scope -eq 'released') {
            if ($cell -match '(\d+\.\d+\.\d+)') {
                Write-Output ("FAIL {0,-20} version cell carries a version literal ({1}); versions live in package.json" -f $name, $Matches[1])
                $fail++
            } elseif (-not $versions.ContainsKey($name)) {
                Write-Output ("FAIL {0,-20} versions itself here but has no workspace manifest" -f $name)
                $fail++
            } else {
                Write-Output ("PASS {0,-20} static index row (version in package.json)" -f $name)
            }
        } elseif ($cell -match '\d+\.\d+\.\d+') {
            Write-Output ("FAIL {0,-20} shows version {1} but this monorepo does not release it" -f $name, $cell)
            $fail++
        }
    }

    foreach ($name in @($Omitted.Keys | Sort-Object)) {
        if ($name -notin $inventory) {
            Write-Output ("FAIL {0,-20} declared omitted but missing from the tree" -f $name)
            $fail++
        }
    }

    $expected = @($inventory | Where-Object { -not $Omitted.ContainsKey($_) })
    $actual = @($names | Sort-Object -Unique)

    $doubleClaim = @($actual | Where-Object { $Omitted.ContainsKey($_) })
    foreach ($name in $doubleClaim) {
        Write-Output ("FAIL {0,-20} table row for an omitted package ({1})" -f $name, $Omitted[$name])
        $fail++
    }

    $shown = @($actual | Where-Object { -not $Omitted.ContainsKey($_) })
    $missing = @($expected | Where-Object { $_ -notin $shown })
    $extra = @($shown | Where-Object { $_ -notin $expected })
    $duplicates = @($names | Group-Object | Where-Object { $_.Count -gt 1 } | ForEach-Object { $_.Name })

    foreach ($name in $missing) {
        Write-Output ("FAIL {0,-20} missing from the table" -f $name)
        $fail++
    }
    foreach ($name in $extra) {
        Write-Output ("FAIL {0,-20} table names no such package" -f $name)
        $fail++
    }
    foreach ($name in $duplicates) {
        Write-Output ("FAIL {0,-20} duplicate table row" -f $name)
        $fail++
    }

    Write-Output ("structural: rows={0} packages={1} omitted={2} missing={3} extra={4} failed={5}" -f $rows.Count, $expected.Count, $Omitted.Count, $missing.Count, $extra.Count, $fail)
    exit $(if ($fail -eq 0) { 0 } else { 1 })
}

function Get-HttpStatus([string]$url) {
    try {
        $r = Invoke-WebRequest -Uri $url -Method Get -MaximumRedirection 5 -TimeoutSec 30 -UseBasicParsing -Headers $ua
        return [int]$r.StatusCode
    } catch {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    }
}

function Get-NpmMetadata([string]$Name) {
    $dir = $env:CHECK_INDEX_REGISTRY_FIXTURES
    if ($dir) {
        $file = Join-Path $dir ((($Name -replace '^@', '').Replace('/', '__')) + '.json')
        if (-not (Test-Path -LiteralPath $file)) { return [pscustomobject]@{ Code = 404; Meta = $null } }
        return [pscustomobject]@{ Code = 200; Meta = (Get-Content -LiteralPath $file -Raw | ConvertFrom-Json) }
    }
    $url = "https://registry.npmjs.org/$Name"
    $code = Get-HttpStatus $url
    if ($code -ne 200) { return [pscustomobject]@{ Code = $code; Meta = $null } }
    $meta = (Invoke-WebRequest -Uri $url -UseBasicParsing -Headers $ua -TimeoutSec 30).Content | ConvertFrom-Json
    return [pscustomobject]@{ Code = 200; Meta = $meta }
}

$fail = 0
$checked = 0
$matched = 0
$filterLabel = if ($packageFilter) { Get-PackageLabel $packageFilter } else { $null }
$inventory = Get-WorkspaceInventory
$manifests = $inventory.Manifests
$manifestVersions = $inventory.Versions

foreach ($row in $rows) {
    $label = Get-PackageLabel $row.Name
    if ($filterLabel -and $label -ne $filterLabel) { continue }

    $kindCell    = if ($row.Cells.Count -ge 2) { $row.Cells[1].Trim() } else { '' }
    $versionCell = if ($row.Cells.Count -ge 3) { $row.Cells[2].Trim() } else { '' }
    $pin = if ($versionCell -match '`([^`]+)`') { $Matches[1].Split('@')[-1] } else { $null }
    if (-not $pin -and ($ArtifactKinds -contains $kindCell) -and $manifestVersions.ContainsKey($label)) {
        $pin = $manifestVersions[$label]
    }
    if (-not $pin -or ($ArtifactKinds -notcontains $kindCell)) {
        Write-Output ("SKIP {0,-16} kind={1} version-cell='{2}'  not an installation target" -f $label, $kindCell, $versionCell)
        continue
    }
    $matched++
    $checked++
    $published = if ($manifests.ContainsKey($label)) { $manifests[$label] } else { $label }

    $result = Get-NpmMetadata $published
    if ($result.Code -ne 200) {
        Write-Output ("FAIL {0,-16} npm  HTTP {1}  {2}" -f $label, $result.Code, $published)
        $fail++
        continue
    }
    $meta = $result.Meta
    $pinPublished = $meta.versions.PSObject.Properties.Name -contains $pin
    if ($pinPublished) {
        Write-Output ("PASS {0,-16} npm  registry OK - {1} published  {2}" -f $label, $pin, $published)
    } else {
        Write-Output ("FAIL {0,-16} npm  version {1} not published  {2}" -f $label, $pin, $published)
        $fail++
    }
    $scope = Get-RegistryScope $published
    if ($scope.Scope -eq 'unknown') {
        Write-Output ("FAIL {0,-16} npm  not classified in the registry scope table ({1})" -f $label, $scope.Reason)
        $fail++
    } elseif ($scope.Scope -eq 'external') {
        if (-not $pinPublished) {
            Write-Output ("INFO {0,-16} npm  claimed version missing; repository metadata not asserted ({1})" -f $label, $scope.Reason)
        } else {
            Write-Output ("PASS {0,-16} npm  existence and claimed version OK; repository metadata not asserted ({1})" -f $label, $scope.Reason)
        }
    } elseif (-not $pinPublished) {
        Write-Output ("INFO {0,-16} npm  repository metadata not asserted until {1} is published" -f $label, $pin)
    } else {
        $repoUrl = if ($meta.repository -is [string]) { $meta.repository } else { $meta.repository.url }
        if (-not (Test-RepositoryMetadata $published $repoUrl)) {
            Write-Output ("FAIL {0,-16} npm  repository does not name oc-collections: {1} ({2})" -f $label, $repoUrl, $scope.Reason)
            $fail++
        }
    }
}

if ($packageFilter -and $matched -eq 0) {
    $known = @($rows | Where-Object { (Get-PackageLabel $_.Name) -eq $filterLabel }).Count
    if ($known -gt 0) {
        Write-Output ("FAILED: row for package '{0}' is not an installation target (no version pin or manifest version)" -f $packageFilter)
    } else {
        Write-Output ("FAILED: no index row for package '{0}'" -f $packageFilter)
    }
    exit 1
}

Write-Output ("registry: checked={0} failed={1}" -f $checked, $fail)
exit $(if ($fail -eq 0) { 0 } else { 1 })
