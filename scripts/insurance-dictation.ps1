# Optional local benchmark. Only the synthetic wav/ directory, never client recordings.
param([switch]$Reverse)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$root=Join-Path $PSScriptRoot '../tmp/insurance-bench'
$inputDirectory=Join-Path $root 'wav'
$outputPath=Join-Path $root $(if($Reverse){'reverse.json'}else{'comparison.json'})
$vocabulary=Get-Content (Join-Path $PSScriptRoot '../lib/insurance-vocabulary.json') -Raw -Encoding utf8 | ConvertFrom-Json

function Invoke-OfflineDictation {
    param(
        [Parameter(Mandatory)] [string]$WavePath,
        [Parameter(Mandatory)] [string]$CultureName, [switch]$Hint
    )

    $recognizer = $null
    $parts = [System.Collections.Generic.List[string]]::new()
    try {
        $culture = [System.Globalization.CultureInfo]::GetCultureInfo($CultureName)
        $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new($culture)
        $recognizer.InitialSilenceTimeout = [TimeSpan]::FromSeconds(5)
        $recognizer.BabbleTimeout = [TimeSpan]::FromSeconds(3)
        $recognizer.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(500)
        $recognizer.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(750)
        $grammar=[System.Speech.Recognition.DictationGrammar]::new()
        $recognizer.LoadGrammar($grammar)
        if ($Hint) { $grammar.SetDictationContext($vocabulary.prompt, '') }
        $recognizer.SetInputToWaveFile($WavePath)

        while ($true) {
            $result = $recognizer.Recognize()
            if ($null -eq $result) { break }
            $text = $result.Text.Trim()
            if ($text) { $parts.Add($text) }
        }
        return ($parts -join ' ').Trim()
    } catch {
        # Some Windows recognizers throw "No audio input is supplied" when a
        # second Recognize() call reaches EOF. Preserve phrases already heard.
        if ($parts.Count -gt 0 -and $_.Exception.Message -like '*No audio input*') { return ($parts -join ' ').Trim() }
        Write-Warning "Offline recognition failed for '$([System.IO.Path]::GetFileName($WavePath))' ($CultureName): $($_.Exception.Message)"
        return ''
    } finally {
        if ($null -ne $recognizer) { $recognizer.Dispose() }
    }
}

if (-not [System.IO.Directory]::Exists($inputDirectory)) {
    throw "WAV directory does not exist: $inputDirectory"
}

$waveFiles = Get-ChildItem -LiteralPath $inputDirectory -File -Filter '*.wav' | Sort-Object `
    @{ Expression = {
        $match = [regex]::Match($_.BaseName, '^\d+')
        if ($match.Success) { [int64]$match.Value } else { [int64]::MaxValue }
    } }, `
    @{ Expression = { $_.BaseName }; Ascending = $true }

$output = foreach ($waveFile in $waveFiles) {
    # Fixed language split, specified in the TTS fixture. No reference text is loaded.
    $culture=if([int]$waveFile.BaseName -le 14){'zh-TW'}else{'en-US'}
    if($Reverse){
        $after=Invoke-OfflineDictation -WavePath $waveFile.FullName -CultureName $culture -Hint
        $before=Invoke-OfflineDictation -WavePath $waveFile.FullName -CultureName $culture
    }else{
        $before=Invoke-OfflineDictation -WavePath $waveFile.FullName -CultureName $culture
        $after=Invoke-OfflineDictation -WavePath $waveFile.FullName -CultureName $culture -Hint
    }
    [ordered]@{
        id = $waveFile.BaseName
        hash = (Get-FileHash -LiteralPath $waveFile.FullName -Algorithm SHA256).Hash
        before = $before
        after = $after
    }
}

ConvertTo-Json -InputObject @($output) -Depth 3 | Set-Content -LiteralPath $outputPath -Encoding utf8
Write-Output $outputPath
