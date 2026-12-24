$script:RegistryScope = [ordered]@{
    '@nathwn12/oc-bifrost' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-bifrost; published by this repo''s release workflow.'
    }
    'oc-discord-rpc' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-discord-rpc; published by this repo''s release workflow.'
    }
    'oc-flight-deck' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-flight-deck; published by this repo''s release workflow.'
    }
    'oc-harness-setup' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-harness-setup; published by this repo''s release workflow.'
    }
    'oc-phone-link' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-phone-link; published by this repo''s release workflow.'
    }
    'oc-plugin-view' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-plugin-view; published by this repo''s release workflow.'
    }
    '@nathwn12/janua' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/janua; published by this repo''s release workflow.'
    }
    'oc-talk' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-talk; published by this repo''s release workflow.'
    }
    'oc-title' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/oc-title; published by this repo''s release workflow.'
    }
    'rea-shim' = [pscustomobject]@{
        Scope  = 'released'
        Reason = 'packages/rea-shim; published by this repo''s release workflow.'
    }
}

function Get-RegistryScope([string]$PackageName) {
    if ($script:RegistryScope.Contains($PackageName)) { return $script:RegistryScope[$PackageName] }
    return [pscustomobject]@{
        Scope  = 'unknown'
        Reason = 'not classified in scripts/index-registry.ps1; classify it before checking it.'
    }
}

function Test-RepositoryMetadata([string]$PackageName, [string]$Repository) {
    $entry = Get-RegistryScope $PackageName
    if ($entry.Scope -eq 'external') { return $true }
    if ($entry.Scope -ne 'released') { return $false }
    return [bool]($Repository -match 'github\.com[/:]nathwn12/oc-collections')
}
