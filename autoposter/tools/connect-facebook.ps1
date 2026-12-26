# Turns a temporary Facebook token into a long-lived Page token and copies the
# finished FB_PAGES secret to the clipboard. Nothing is saved to disk.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$graph = 'https://graph.facebook.com/v26.0'
$repo = 'kavikeshwera/wm'
$appId = '1055486989394453'   # Meta app: Auto Publish
$pageName = '50 State Wire'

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
    Write-Host 'Connect 50 State Wire to the news autoposter' -ForegroundColor Cyan
    Write-Host 'What you paste is hidden and is not saved on this computer.'
    Write-Host ''
    Write-Host 'Step 1. In the page that opens: Generate Access Token, tick only 50 State Wire, copy the token.'
    Start-Process "https://developers.facebook.com/tools/explorer/$appId/?version=v26.0"
    $short = Read-Secret 'Paste the token here (right-click), then Enter'
    Write-Host ''
    Write-Host 'Step 2. In the page that opens: click Show next to App secret and copy it.'
    Start-Process "https://developers.facebook.com/apps/$appId/settings/basic/"
    $appSecret = Read-Secret 'Paste the App secret here, then Enter'

    $long = (Invoke-Graph 'oauth/access_token' @{
        grant_type = 'fb_exchange_token'; client_id = $appId; client_secret = $appSecret; fb_exchange_token = $short
    }).access_token

    $pages = @((Invoke-Graph 'me/accounts' @{ fields = 'id,name,access_token,tasks'; limit = 100; access_token = $long }).data)
    if ($pages.Count -eq 0) { throw 'No Pages came back. Generate the token again and tick your Page in the Facebook window.' }

    # Chosen by exact name, so a client Page can never be connected by mistake.
    $page = @($pages | Where-Object { $_.name -eq $pageName })[0]
    if (-not $page) { throw "$pageName was not in the list. Generate the token again and tick $pageName." }
    if ($page.tasks -notcontains 'CREATE_CONTENT') { throw 'Your account is not allowed to create posts on this Page.' }

    $info = (Invoke-Graph 'debug_token' @{ input_token = $page.access_token; access_token = "$appId|$appSecret" }).data
    if ($info.scopes -notcontains 'pages_manage_posts') { throw 'The token has no pages_manage_posts permission. Add it in Graph API Explorer and try again.' }
    if ($info.expires_at -and $info.expires_at -ne 0) { Write-Host 'Warning: this Page token has an expiry date.' -ForegroundColor Yellow }

    $result = @{ news = @{ id = $page.id; token = $page.access_token } } | ConvertTo-Json -Compress
    Set-Clipboard -Value $result

    Write-Host ''
    Write-Host ('Connected: ' + $page.name) -ForegroundColor Green
    Write-Host 'Step 3. The finished secret is on your clipboard. In the GitHub page that opens:'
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
