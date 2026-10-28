param([string]$Out = "$env:TEMP\talk-said.tsv", [int]$Rate = 1)
# Speaks a conference talk without pauses between sentences (the way a speaker
# runs on), for Live Captions to hear; logs when each part was spoken (Unix ms).
# Run beside scripts/captions-trace.ps1, then replay its trace through `replays_a_captions_trace`.
Add-Type -AssemblyName System.Speech
$talk = @(
  "Especially me. I work with founders and startups, many of them I'm sure are in this room today",
  "and I think they have the best seat in the house because these are the users who are constantly pushing the boundaries",
  "of what is possible with the models and products today. So what I want to talk about is memory,",
  "and not memory the way we usually think about it, as a place where you store facts and look them up later,",
  "but memory as something that changes how the model behaves over time. When you sleep, your brain replays the day",
  "and keeps what matters, and I think agents need something very similar if they are going to work with us for weeks instead of minutes."
)
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.Rate = $Rate
$log = New-Object System.Collections.Generic.List[string]
foreach ($part in $talk) {
  $log.Add("$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())`t$part")
  $voice.Speak($part)
}
[IO.File]::WriteAllLines($Out, $log)
"$($talk.Count) parts -> $Out"
