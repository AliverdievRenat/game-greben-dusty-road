param(
    [string[]]$ImagePaths,
    [string]$Prompt,
    [string]$PromptFile,
    [string]$OutFile
)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
if ($PromptFile) { $Prompt = [IO.File]::ReadAllText($PromptFile, [System.Text.Encoding]::UTF8) }
$headers = @{ Authorization = "Bearer neurogate-local" }
$contentItems = @(@{ type = "text"; text = $Prompt })
foreach ($f in $ImagePaths) {
    $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($f))
    $ext = [IO.Path]::GetExtension($f).ToLower()
    $mime = if ($ext -eq ".png") { "image/png" } else { "image/jpeg" }
    $contentItems += @{ type = "image_url"; image_url = @{ url = "data:$mime;base64,$b64" } }
}
foreach ($m in @("image", "gemini:3.5-flash-lite", "sambanova:llama-4-maverick")) {
    $payload = @{ model = $m; messages = @(@{ role = "user"; content = $contentItems }); max_tokens = 2500 } | ConvertTo-Json -Depth 10 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:8765/v1/chat/completions" -Method POST -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bytes -UseBasicParsing -TimeoutSec 120
        $ms = New-Object System.IO.MemoryStream
        $r.RawContentStream.CopyTo($ms)
        $json = [System.Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json
        [IO.File]::WriteAllText($OutFile, ("MODEL: " + $json.model + "`n" + $json.choices[0].message.content), [System.Text.Encoding]::UTF8)
        Write-Output "OK -> $OutFile"
        exit 0
    } catch {
        Write-Output "Model $m failed: $($_.Exception.Message)"
    }
}
exit 1
