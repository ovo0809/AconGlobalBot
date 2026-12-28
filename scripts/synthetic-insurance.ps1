# Local TTS only. Never upload the output. No references are supplied to a recognizer.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$folder=Join-Path $PSScriptRoot '../tmp/insurance-bench/wav'
[void][IO.Directory]::CreateDirectory($folder)
$items=Get-Content (Join-Path $PSScriptRoot '../tests/fixtures/insurance-review.json') -Raw -Encoding utf8 | ConvertFrom-Json
$format=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($item in $items) {
  $voice=if($item.reference -match '^[A-Za-z]'){
    if ($item.role -eq 'advisor'){'Microsoft David Desktop'}else{'Microsoft Zira Desktop'}
  }elseif ($item.role -eq 'advisor'){'Microsoft Zhiwei'}else{'Microsoft Hanhan'}
  $s=[System.Speech.Synthesis.SpeechSynthesizer]::new()
  try{
    $s.SelectVoice($voice)
    $out=Join-Path $folder ($item.id+'.wav')
    $s.SetOutputToWaveFile($out,$format)
    $s.Speak([string]$item.reference)
    $s.SetOutputToNull()
    # System.Speech writes a WAVEFORMATEX header. Convert to the Demo's strict PCM header.
    $bytes=[IO.File]::ReadAllBytes($out)
    if([BitConverter]::ToUInt32($bytes,16) -eq 18 -and [Text.Encoding]::ASCII.GetString($bytes,38,4) -eq 'data'){
      $pcm=[byte[]]::new($bytes.Length-2)
      [Array]::Copy($bytes,$pcm,36)
      [Array]::Copy($bytes,38,$pcm,36,$pcm.Length-36)
      [BitConverter]::GetBytes([int]($pcm.Length-8)).CopyTo($pcm,4)
      $pcm[16]=16
      [IO.File]::WriteAllBytes($out,$pcm)
    }
    Write-Output "$($item.id) $voice $((Get-Item -LiteralPath $out).Length)"
  }finally{$s.Dispose()}
}
