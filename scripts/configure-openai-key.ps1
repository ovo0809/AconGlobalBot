[CmdletBinding()]
param(
    [string]$EnvPath = '',
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$Account,
    [string]$OrganizationId = '',
    [string]$ProjectId = '',
    [string]$StatusPath = ''
)

Set-StrictMode -Version Latest
$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if ([string]::IsNullOrEmpty($EnvPath)) { $EnvPath = Join-Path $projectRoot '.env.local' }
if ([string]::IsNullOrEmpty($StatusPath)) { $StatusPath = Join-Path $projectRoot 'tmp\openai-key-config-status.json' }

function ConvertTo-AeconnSecureString {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Value)

    $secure = [Security.SecureString]::new()
    foreach ($character in $Value.ToCharArray()) { $secure.AppendChar($character) }
    $secure.MakeReadOnly()
    return $secure
}

function ConvertFrom-AeconnSecureString {
    param([Parameter(Mandatory = $true)][Security.SecureString]$Value)

    $pointer = [IntPtr]::Zero
    try {
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    }
    finally {
        if ($pointer -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        }
    }
}

function Test-AeconnOpenAIKeyText {
    param([AllowEmptyString()][string]$Value)

    if ([string]::IsNullOrEmpty($Value)) { return $false }
    if ($Value -match '\s') { return $false }
    return $Value -cmatch '^(?:sk-proj-|sk-svcacct-|sk-)[A-Za-z0-9_-]{16,}$'
}

function Invoke-AeconnAtomicReplace {
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination
    )

    if (-not [IO.File]::Exists($Destination)) {
        [IO.File]::Move($Source, $Destination)
        return
    }
    if ($null -eq ('Aeconn.Security.NativeFile' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Aeconn.Security {
    public static class NativeFile {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool MoveFileEx(string existingFile, string newFile, int flags);
    }
}
'@
    }
    $replaceExistingAndWriteThrough = 9
    if (-not [Aeconn.Security.NativeFile]::MoveFileEx($Source, $Destination, $replaceExistingAndWriteThrough)) {
        throw 'Atomic replacement failed.'
    }
}

function Get-AeconnEnvValue {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Lines,
        [Parameter(Mandatory = $true)][string]$Name,
        [switch]$RequireSingle
    )

    $prefix = $Name + '='
    [string[]]$values = @()
    foreach ($line in $Lines) {
        if ($line.Length -ge $prefix.Length -and $line.Substring(0, $prefix.Length) -ceq $prefix) {
            $values += $line.Substring($prefix.Length)
        }
    }
    if ($RequireSingle -and $values.Count -ne 1) {
        throw 'Configuration validation failed. No changes were saved.'
    }
    return $values
}

function Assert-AeconnBudgetLimits {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Lines)

    $expected = [ordered]@{
        AI_CASE_BUDGET_USD = '8'
        AI_DAILY_BUDGET_USD = '40'
        AI_MONTHLY_BUDGET_USD = '160'
    }
    foreach ($entry in $expected.GetEnumerator()) {
        $values = [string[]]@(Get-AeconnEnvValue -Lines $Lines -Name ([string]$entry.Key) -RequireSingle)
        if (-not [string]::Equals($values[0], [string]$entry.Value, [StringComparison]::Ordinal)) {
            throw 'Budget protection does not match the approved limits. No changes were saved.'
        }
    }
}

function Set-AeconnEnvSettings {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Lines,
        [Parameter(Mandatory = $true)][Collections.Specialized.OrderedDictionary]$Settings
    )

    $seen = @{}
    [string[]]$result = @()
    foreach ($line in $Lines) {
        $name = $null
        foreach ($candidate in $Settings.Keys) {
            if ($line.StartsWith(([string]$candidate + '='), [StringComparison]::Ordinal)) {
                $name = [string]$candidate
                break
            }
        }
        if ($null -eq $name) {
            $result += $line
            continue
        }
        if (-not $seen.ContainsKey($name)) {
            $result += ($name + '=' + [string]$Settings[$name])
            $seen[$name] = $true
        }
    }

    $hadTrailingEmptyLine = $result.Count -gt 0 -and $result[$result.Count - 1] -eq ''
    if ($hadTrailingEmptyLine) {
        if ($result.Count -eq 1) { $result = @() }
        else { $result = @($result[0..($result.Count - 2)]) }
    }
    foreach ($name in $Settings.Keys) {
        if (-not $seen.ContainsKey([string]$name)) {
            $result += ([string]$name + '=' + [string]$Settings[$name])
        }
    }
    if ($hadTrailingEmptyLine) { $result += '' }
    return $result
}

function Write-AeconnStatusFile {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][bool]$Saved,
        [Parameter(Mandatory = $true)][string]$Account,
        [string]$OrganizationId = '',
        [string]$ProjectId = ''
    )

    $fullPath = [IO.Path]::GetFullPath($Path)
    $directory = [IO.Path]::GetDirectoryName($fullPath)
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    $temporary = Join-Path $directory ('.status.' + [guid]::NewGuid().ToString('N') + '.tmp')
    $status = [ordered]@{
        saved = $Saved
        cancelled = -not $Saved
        account = $Account
        project = $ProjectId
        org = $OrganizationId
        time = [DateTimeOffset]::UtcNow.ToString('o')
    }
    try {
        [IO.File]::WriteAllText($temporary, ($status | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
        Invoke-AeconnAtomicReplace -Source $temporary -Destination $fullPath
    }
    catch {
        throw 'Status could not be saved securely.'
    }
    finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
    return ([pscustomobject]$status)
}

function Save-AeconnOpenAIKeyConfiguration {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$EnvPath,
        [Parameter(Mandatory = $true)][Security.SecureString]$ApiKey,
        [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$Account,
        [string]$OrganizationId = '',
        [string]$ProjectId = '',
        [Parameter(Mandatory = $true)][string]$StatusPath,
        [switch]$SimulateReplaceFailure
    )

    $plainKey = $null
    $temporary = $null
    $envSaved = $false
    try {
        $fullEnvPath = [IO.Path]::GetFullPath($EnvPath)
        if (-not [IO.File]::Exists($fullEnvPath)) {
            throw 'Configuration file was not found. No changes were saved.'
        }
        $plainKey = ConvertFrom-AeconnSecureString -Value $ApiKey
        if (-not (Test-AeconnOpenAIKeyText -Value $plainKey)) {
            throw 'The API key format is invalid. No changes were saved.'
        }

        $content = [IO.File]::ReadAllText($fullEnvPath)
        $newline = if ($content.Contains("`r`n")) { "`r`n" } else { "`n" }
        $lines = @([regex]::Split($content, "`r`n|`n|`r"))
        Assert-AeconnBudgetLimits -Lines $lines

        $existingKeys = @(Get-AeconnEnvValue -Lines $lines -Name 'OPENAI_API_KEY')
        if ($existingKeys | Where-Object { [string]::Equals($_, $plainKey, [StringComparison]::Ordinal) }) {
            throw 'The new API key must be different from the existing key. No changes were saved.'
        }

        $settings = [ordered]@{
            OPENAI_API_KEY = $plainKey
            LLM_PROVIDER = 'mock'
            VOICE_PROVIDER = 'mock'
            RECORDING_PROVIDER = 'mock'
            MAIL_MODE = 'dry_run'
        }
        $updatedLines = @(Set-AeconnEnvSettings -Lines $lines -Settings $settings)
        $updated = [string]::Join($newline, $updatedLines)
        $directory = [IO.Path]::GetDirectoryName($fullEnvPath)
        $temporary = Join-Path $directory ('.env.' + [guid]::NewGuid().ToString('N') + '.tmp')
        [IO.File]::WriteAllText($temporary, $updated, [Text.UTF8Encoding]::new($false))
        if ($SimulateReplaceFailure) {
            throw 'Configuration could not be replaced securely. No changes were saved.'
        }
        try {
            Invoke-AeconnAtomicReplace -Source $temporary -Destination $fullEnvPath
        }
        catch {
            throw 'Configuration could not be replaced securely. No changes were saved.'
        }
        $temporary = $null
        $envSaved = $true

        try {
            Write-AeconnStatusFile -Path $StatusPath -Saved $true -Account $Account -OrganizationId $OrganizationId -ProjectId $ProjectId | Out-Null
        }
        catch {
            throw 'The API key was saved, but the status file could not be updated.'
        }
        return ([pscustomobject][ordered]@{
            saved = $true
            cancelled = $false
            account = $Account
            project = $ProjectId
            org = $OrganizationId
            time = [DateTimeOffset]::UtcNow.ToString('o')
        })
    }
    catch {
        if ($_.Exception.Message -in @(
            'Configuration file was not found. No changes were saved.',
            'The API key format is invalid. No changes were saved.',
            'Budget protection does not match the approved limits. No changes were saved.',
            'Configuration validation failed. No changes were saved.',
            'The new API key must be different from the existing key. No changes were saved.',
            'Configuration could not be replaced securely. No changes were saved.',
            'The API key was saved, but the status file could not be updated.'
        )) {
            throw $_.Exception.Message
        }
        if ($envSaved) {
            throw 'The API key was saved, but the status file could not be updated.'
        }
        throw 'Configuration could not be saved securely. No changes were saved.'
    }
    finally {
        if ($null -ne $temporary -and [IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
        $plainKey = $null
    }
}

function Show-AeconnOpenAIKeyDialog {
    param(
        [Parameter(Mandatory = $true)][string]$EnvPath,
        [Parameter(Mandatory = $true)][string]$Account,
        [string]$OrganizationId,
        [string]$ProjectId,
        [Parameter(Mandatory = $true)][string]$StatusPath
    )

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()

    $form = [Windows.Forms.Form]::new()
    $form.Text = 'Aeconn - OpenAI API configuration'
    $form.ClientSize = [Drawing.Size]::new(620, 355)
    $form.FormBorderStyle = [Windows.Forms.FormBorderStyle]::FixedDialog
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.StartPosition = [Windows.Forms.FormStartPosition]::CenterScreen
    $form.TopMost = $true

    $title = [Windows.Forms.Label]::new()
    $title.Text = 'Configure a new OpenAI API key'
    $title.Font = [Drawing.Font]::new('Segoe UI', 15, [Drawing.FontStyle]::Bold)
    $title.Location = [Drawing.Point]::new(24, 20)
    $title.AutoSize = $true
    $form.Controls.Add($title)

    $metadata = [Windows.Forms.Label]::new()
    $metadata.Text = "Account: $Account`r`nOrganization: $(if ($OrganizationId) { $OrganizationId } else { '(not supplied)' })`r`nProject: $(if ($ProjectId) { $ProjectId } else { '(not supplied)' })"
    $metadata.Location = [Drawing.Point]::new(27, 65)
    $metadata.Size = [Drawing.Size]::new(565, 65)
    $form.Controls.Add($metadata)

    $keyLabel = [Windows.Forms.Label]::new()
    $keyLabel.Text = 'Paste the new API key (the key remains hidden):'
    $keyLabel.Location = [Drawing.Point]::new(27, 139)
    $keyLabel.AutoSize = $true
    $form.Controls.Add($keyLabel)

    $keyBox = [Windows.Forms.TextBox]::new()
    $keyBox.Location = [Drawing.Point]::new(30, 163)
    $keyBox.Size = [Drawing.Size]::new(560, 28)
    $keyBox.UseSystemPasswordChar = $true
    $keyBox.ShortcutsEnabled = $true
    $form.Controls.Add($keyBox)

    $confirmation = [Windows.Forms.CheckBox]::new()
    $confirmation.Text = 'I confirm this key is from the specified Charles account and an organization with API credit.'
    $confirmation.Location = [Drawing.Point]::new(30, 208)
    $confirmation.Size = [Drawing.Size]::new(560, 42)
    $form.Controls.Add($confirmation)

    $save = [Windows.Forms.Button]::new()
    $save.Text = 'Save securely'
    $save.Location = [Drawing.Point]::new(360, 282)
    $save.Size = [Drawing.Size]::new(110, 36)
    $form.Controls.Add($save)

    $cancel = [Windows.Forms.Button]::new()
    $cancel.Text = 'Cancel'
    $cancel.Location = [Drawing.Point]::new(480, 282)
    $cancel.Size = [Drawing.Size]::new(110, 36)
    $form.Controls.Add($cancel)

    $dialogState = [pscustomobject]@{ Saved = $false }
    $save.Add_Click({
        if (-not $confirmation.Checked) {
            [Windows.Forms.MessageBox]::Show('Confirm the account and credited organization before saving.', 'Confirmation required', 'OK', 'Warning') | Out-Null
            return
        }
        $secure = $null
        try {
            if (-not (Test-AeconnOpenAIKeyText -Value $keyBox.Text)) {
                throw 'The API key format is invalid. No changes were saved.'
            }
            $secure = ConvertTo-AeconnSecureString -Value $keyBox.Text
            Save-AeconnOpenAIKeyConfiguration -EnvPath $EnvPath -ApiKey $secure -Account $Account -OrganizationId $OrganizationId -ProjectId $ProjectId -StatusPath $StatusPath | Out-Null
            $keyBox.Clear()
            $dialogState.Saved = $true
            [Windows.Forms.MessageBox]::Show('The new key was saved. Providers remain in mock mode and mail remains dry-run.', 'Saved', 'OK', 'Information') | Out-Null
            $form.Close()
        }
        catch {
            $keyBox.Clear()
            if ($_.Exception.Message -eq 'The API key was saved, but the status file could not be updated.') {
                $dialogState.Saved = $true
                [Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Saved with warning', 'OK', 'Warning') | Out-Null
                $form.Close()
            }
            else {
                [Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Not saved', 'OK', 'Error') | Out-Null
            }
        }
        finally {
            $secure = $null
        }
    })
    $cancel.Add_Click({ $form.Close() })
    $form.Add_FormClosed({
        $keyBox.Clear()
        if (-not $dialogState.Saved) {
            try { Write-AeconnStatusFile -Path $StatusPath -Saved $false -Account $Account -OrganizationId $OrganizationId -ProjectId $ProjectId | Out-Null } catch { }
        }
    })
    $form.AcceptButton = $save
    $form.CancelButton = $cancel
    $form.Add_Shown({ $keyBox.Focus() })
    [void]$form.ShowDialog()
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        Show-AeconnOpenAIKeyDialog -EnvPath $EnvPath -Account $Account -OrganizationId $OrganizationId -ProjectId $ProjectId -StatusPath $StatusPath
    }
    catch {
        [Console]::Error.WriteLine('The secure configuration window could not be opened.')
        exit 1
    }
}
