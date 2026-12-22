# Windows PowerShell 5.1. Query only. Never save login values or raw COM responses.
[CmdletBinding()]
param(
    [ValidateSet('Check','Once','Watch','Demo')][string]$Mode='Check',
    [ValidateSet('Test','Live')][string]$Environment='Test',
    [ValidateRange(300,86400)][int]$IntervalSeconds=300
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'

function Read-PscRecords([string]$Text, [switch]$Accounts) {
    if (!$Text -or $Text.Length -gt 8388608 -or $Text -notmatch '^\s*(?:<[^<>]+>\s*)+$') { throw 'format' }
    $rows = [Collections.Generic.List[object]]::new()
    foreach ($part in [regex]::Matches($Text,'<([^<>]+)>')) {
        $fields=@{}
        foreach ($pair in $part.Groups[1].Value.Split('|')) {
            $split=$pair.IndexOf('=')
            if ($split -lt 1) { throw 'field' }
            $key=$pair.Substring(0,$split)
            if ($key -notmatch '^[A-Za-z0-9_]+$' -or $fields.ContainsKey($key)) { throw 'duplicate' }
            $fields[$key]=$pair.Substring($split+1).Replace('&lt;','<').Replace('&gt;','>').Replace('&bar;','|').Replace('&equ;','=').Replace('&amp;','&').Trim()
        }
        $rows.Add($fields)
    }
    if (!$Accounts) {
        $h=$rows[0]
        if ($h['rc'] -ne '1' -or $h['count'] -notmatch '^\d{1,5}$' -or [int]$h['count'] -ne $rows.Count-1) {throw 'incomplete'}
        $rows.RemoveAt(0)
    }
    foreach ($row in $rows) { $row }
}

function Get-PscSnapshot($Api,[string]$Account,[string]$Date,[string]$Kind) {
    $positions=@(Read-PscRecords ($Api.Stock_QueryPosition($Account,[int]$Date,1)))
    $executions=@(Read-PscRecords ($Api.Stock_QueryMatch($Account,1)))
    $inventory=@(foreach ($p in $positions) {
        if ($p['F1'] -notmatch '^[0-9]{4,6}[A-Z]?$' -or $p['F3'] -notmatch '^\d+$') {throw 'position'}
        [ordered]@{ code=$p['F1']; name=$p['F21']; session=$p['F0']; shares=$p['F3']; cost=$p['F20']
            credit=($p['F9'] -notmatch '^0+$' -or $p['F15'] -notmatch '^0+$') }
    })
    $fills=@(foreach ($r in $executions) {
        if ($r['F2'] -notmatch '^[0-9]{4,6}[A-Z]?$' -or $r['F9'] -ne $Date) {throw 'trade'}
        # F13 is the trading account identifier. Do not export it.
        [ordered]@{ code=$r['F2']; name=$r['F16']; date=$r['F9']; time=$r['F10']; session=$r['F1']
            side=$r['F3']; kind=$r['F4']; price=$r['F5']; qty=$r['F6']; amount=$r['F7']
            fees=$r['F11']; tax=$r['F12']; fill=$r['F15'] }
    })
    [ordered]@{schema='duangu.psc.1'; environment=$Kind; date=$Date; captured=[DateTime]::UtcNow.ToString('o')
        positions=$inventory; trades=$fills}
}

function Find-PscComponent {
    $root=[Microsoft.Win32.Registry]::ClassesRoot
    foreach ($name in $root.GetSubKeyNames()) {
        if ($name -notmatch '^DJTradeObj\w*\.TradeApp\w*(\.\d+)?$') {continue}
        $key=$root.OpenSubKey("$name\CLSID")
        if (!$key) {continue}
        $clsid=$key.GetValue(''); $key.Close()
        $server=$root.OpenSubKey("CLSID\$clsid\InprocServer32")
        if (!$server) {continue}
        $file=[Environment]::ExpandEnvironmentVariables([string]$server.GetValue('')).Trim('"')
        $server.Close()
        if ([IO.Path]::GetFileName($file) -ieq 'apiWLS.dll' -and (Test-Path -LiteralPath $file -PathType Leaf)) {
            return $name
        }
    }
}

function Get-PscDate {
    [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow,'Taipei Standard Time').ToString('yyyyMMdd')
}

if ($Mode -eq 'Demo') {
    # Exercise the same COM method signatures and response parser, with synthetic rows only.
    $fake=New-Object PSObject
    $fake | Add-Member ScriptMethod Stock_QueryPosition {
        param($account,$day,$force)
        if($force -ne 1 -or $account -ne 'FAKE' -or !$day){throw 'position parameters'}
        '<rc=1|count=1><F0=0|F1=2330|F3=100|F9=0|F15=0|F20=95|F21=範例&amp;測試>'
    }
    $fake | Add-Member ScriptMethod Stock_QueryMatch {
        param($account,$force)
        if($force -ne 1 -or $account -ne 'FAKE'){throw 'match parameters'}
        '<rc=1|count=1><F0=20250102|F1=1|F2=2330|F3=1|F4=0|F5=95|F6=100|F7=9500|F8=PRIVATE|F9=20250102|F10=095200|F11=10|F12=0|F13=PRIVATE|F15=123|F16=範例>'
    }
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    Get-PscSnapshot $fake 'FAKE' '20250102' 'Test' | ConvertTo-Json -Depth 6
    return
}
$prog=Find-PscComponent
if (!$prog) {
    Write-Host '未找到統一 API 的 apiWLS.dll / TradeApp。請向營業員申請元件，並核對 Windows PowerShell 位元版本。未登入。'
    return
}
Write-Host "找到元件 $prog。"
if ($Mode -eq 'Check') { return }
$folder=Join-Path $env:LOCALAPPDATA 'Canggu\PSC'

Write-Host "環境 $Environment。請確認使用統一核發的主機與相符的測試或正式帳號。只查詢，不下單。"
Write-Host "本機預覽含庫存與成交明細，使用後請自行刪除。儲存資料夾 $folder"
$hostName=(Read-Host '依券商通知輸入 TradeDAS，沒有核發資料請直接按 Enter 退出').Trim()
if ($hostName -notmatch '^(https://)?[A-Za-z0-9.-]+(:\d{1,5})?(/[a-zA-Z0-9_.-]+)*/?$') { return }
if ((Read-Host "請先與營業員核對主機 $hostName 。確認後輸入 $Environment") -cne $Environment) { return }
$api=$null; $started=$false; $userId=''; $secret=$null
try {
    $api=New-Object -ComObject $prog
    $userId=(Read-Host '統一 API 登入代號').Trim()
    if (!$userId) {return}
    $secret=Read-Host '統一 API 密碼（僅供本次元件登入）' -AsSecureString
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        [int]$code=0; [string]$message=''
        $started=($api.Init2($hostName,$userId,[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr),[ref]$code,[ref]$message) -eq 1)
    } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secret.Dispose() }
    if (!$started) {Write-Warning "登入失敗，錯誤代碼 $code。請核對券商提供的連線設定，未自動重試。";return}
    # Request full synchronous responses for trade and data queries.
    [void]$api.SetEchoType(2,0)
    [void]$api.SetEchoType(3,0)
    $accountList=if ($api.PSObject.Methods['GetAccountList']) {$api.GetAccountList()} else {$api.GetAccountList}
    $accounts=@(Read-PscRecords $accountList -Accounts | Where-Object {$_['Type'] -eq '1' -and $_['ID']})
    if (!$accounts.Count) {throw 'accounts'}
    for($i=0;$i -lt $accounts.Count;$i++) {
        $id=$accounts[$i]['ID']
        Write-Host ($i+1) '證券帳戶末三碼' $id.Substring([Math]::Max(0,$id.Length-3))
    }
    [int]$pick=Read-Host '輸入要讀取的帳戶序號'
    if ($pick -lt 1 -or $pick -gt $accounts.Count) {return}
    $account=$accounts[$pick-1]['ID']
    [void][IO.Directory]::CreateDirectory($folder)
    # A separate file per session prevents an open preview from silently switching accounts.
    $target=Join-Path $folder ("preview-"+$Environment+"-"+[Guid]::NewGuid().ToString('N').Substring(0,10)+".json")
    Write-Host "請在端股選取 $target"
    do {
        $day=Get-PscDate
        $data=Get-PscSnapshot $api $account $day $Environment
        if ($day -ne (Get-PscDate)) {throw 'day'}
        $tmp=$target+'.tmp'
        try {
            [IO.File]::WriteAllText($tmp,($data | ConvertTo-Json -Depth 6 -Compress),[Text.UTF8Encoding]::new($false))
            if ([IO.File]::Exists($target)) {[IO.File]::Replace($tmp,$target,[NullString]::Value)} else {[IO.File]::Move($tmp,$target)}
        } finally { if ([IO.File]::Exists($tmp)) {[IO.File]::Delete($tmp)} }
        Write-Host '已更新本機預覽' (Get-Date -Format 'HH:mm:ss')
        if ($Mode -ne 'Watch') {break}
        Start-Sleep -Seconds $IntervalSeconds
    } while ($true)
} catch {
    Write-Warning '元件、帳戶或查詢回傳格式異常。已停止讀取，請核對統一提供的版本與規格，勿傳送原始紀錄。'
    exit 1
} finally {
    if ($started) {try {[void]$api.Fini2($userId)} catch {}}
    if ($api) {[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($api)}
}
