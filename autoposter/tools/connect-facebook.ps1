# Turns a temporary Facebook token into a long-lived Page token and copies the
# finished FB_PAGES secret to the clipboard. Nothing is saved to disk.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$graph = 'https://graph.facebook.com/v26.0'
$repo = 'kavikeshwera/wm'

function Read-Secret($label) {
    $s = Read-Host $label -AsSecureString
    $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}

function Invoke-Graph($path, $query) {
    $pairs = foreach ($k in $query.Keys) { $k + '=' + [Uri]::EscapeDataString([string]$query[$k]) }
    try { Invoke-RestMethod -Uri ($graph + '/' + $path + '?' + ($pairs -join '&')) }
    catch {
        $detail = $_.ErrorDetails.Message
        if (-not $detail) { $detail = $_.Exception.Message }
        throw "Facebook said: $detail"
    }
}

try {
    Write-Host ''
    Write-Host 'Connect your Facebook Page to the news autoposter' -ForegroundColor Cyan
    Write-Host 'Follow SETUP.md first. What you paste is hidden.'
    Write-Host ''
    $appId = (Read-Host 'App ID').Trim()
    $appSecret = Read-Secret 'App secret'
    $short = Read-Secret 'User token from Graph API Explorer'

    $long = (Invoke-Graph 'oauth/access_token' @{
        grant_type = 'fb_exchange_token'; client_id = $appId; client_secret = $appSecret; fb_exchange_token = $short
    }).access_token

    $pages = @((Invoke-Graph 'me/accounts' @{ fields = 'id,name,access_token,tasks'; limit = 100; access_token = $long }).data)
    if ($pages.Count -eq 0) { throw 'No Pages came back. Generate the token again and tick your Page in the Facebook window.' }

    Write-Host ''
    for ($i = 0; $i -lt $pages.Count; $i++) { Write-Host ('  {0}. {1}' -f ($i + 1), $pages[$i].name) }
    $n = 0
    while ($n -lt 1 -or $n -gt $pages.Count) { [void][int]::TryParse((Read-Host 'Number of the Page to post news to'), [ref]$n) }
    $page = $pages[$n - 1]
    if ($page.tasks -notcontains 'CREATE_CONTENT') { throw 'Your account is not allowed to create posts on this Page.' }

    $info = (Invoke-Graph 'debug_token' @{ input_token = $page.access_token; access_token = "$appId|$appSecret" }).data
    if ($info.scopes -notcontains 'pages_manage_posts') { throw 'The token has no pages_manage_posts permission. Add it in Graph API Explorer and try again.' }
    if ($info.expires_at -and $info.expires_at -ne 0) { Write-Host 'Warning: this Page token has an expiry date.' -ForegroundColor Yellow }

    $result = @{ news = @{ id = $page.id; token = $page.access_token } } | ConvertTo-Json -Compress
    Set-Clipboard -Value $result

    Write-Host ''
    Write-Host ('Connected: ' + $page.name) -ForegroundColor Green
    Write-Host 'The secret is on your clipboard. GitHub opens now:'
    Write-Host '  Name:   FB_PAGES'
    Write-Host '  Secret: press Ctrl+V, then click Add secret'
    Start-Process "https://github.com/$repo/settings/secrets/actions/new"
    [void](Read-Host 'Press Enter after you saved it, to clear the clipboard')
    Set-Clipboard -Value ' '
}
catch {
    Write-Host ''
    Write-Host $_.Exception.Message -ForegroundColor Red
    [void](Read-Host 'Press Enter to close')
}
