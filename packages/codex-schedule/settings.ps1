Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http

$configPath = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.schedule-git.json'
$form = New-Object Windows.Forms.Form
$urlBox = New-Object Windows.Forms.TextBox
$userBox = New-Object Windows.Forms.TextBox
$tokenBox = New-Object Windows.Forms.TextBox
$save = New-Object Windows.Forms.Button
$test = New-Object Windows.Forms.Button
$status = New-Object Windows.Forms.Label
$timer = New-Object Windows.Forms.Timer
$script:probe = $null

# 初始化后台进程。凭据通过标准输入传递。
function New-LocalProcess($program, $arguments)
{
  $info = New-Object Diagnostics.ProcessStartInfo

  $info.FileName = $program
  $info.Arguments = $arguments
  $info.WorkingDirectory = $PSScriptRoot
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
  $info.EnvironmentVariables['GCM_INTERACTIVE'] = 'never'

  return $info
}

# 只接受无凭据、无重定向参数的 Gitee HTTPS 仓库地址。
function Get-RepositoryUrl
{
  $value = $urlBox.Text.Trim()

  if ($value -notmatch '\Ahttps://gitee\.com/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+/?\z' -or
      $value -match '/\.{1,2}(/|$)')
  {
    throw '请输入 Gitee HTTPS 仓库地址，例如 https://gitee.com/owner/calendar.git。'
  }

  return $value.TrimEnd('/')
}

# 令牌仅通过 HTTPS 请求头发给固定的 Gitee 用户接口。
function Get-GiteeUsername($token)
{
  $handler = New-Object Net.Http.HttpClientHandler
  $client = $null
  $response = $null
  $login = $null

  try
  {
    $handler.AllowAutoRedirect = $false
    $client = New-Object Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(6)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd('GitScheduleSettings/1.0')
    $client.DefaultRequestHeaders.Authorization = New-Object Net.Http.Headers.AuthenticationHeaderValue('token', $token)
    $response = $client.GetAsync('https://gitee.com/api/v5/user').GetAwaiter().GetResult()
    if ($response.IsSuccessStatusCode)
    {
      $login = ($response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json).login
      if ($login -match '\A[a-zA-Z0-9_.-]+\z')
      {

        return $login
      }
    }
  }
  catch
  {
  }
  finally
  {
    if ($response)
    {
      $response.Dispose()
    }
    if ($client)
    {
      $client.Dispose()
    }
    else
    {
      $handler.Dispose()
    }
  }

  return $null
}

# 写入仓库地址。令牌单独由 Git Credential Manager 保存。
function Save-Settings
{
  $url = Get-RepositoryUrl
  $user = $userBox.Text.Trim()
  $token = $tokenBox.Text
  $info = $null
  $process = $null
  $temporary = $configPath + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'

  try
  {
    if ($token)
    {
      if ($user -match '[\r\n\x00]' -or $token -match '[\r\n\x00]')
      {
        throw '凭据格式无效。'
      }
      if (!$user)
      {
        $user = Get-GiteeUsername $token
        if (!$user)
        {

          return $false
        }
      }
      $gitPath = git --exec-path
      $helper = 'manager'

      if (!(Test-Path -LiteralPath (Join-Path $gitPath 'git-credential-manager.exe')) -and
          (Test-Path -LiteralPath (Join-Path $gitPath 'git-credential-manager-core.exe')))
      {
        $helper = 'manager-core'
      }
      $info = New-LocalProcess 'git' "-c credential.helper= -c credential.helper=$helper credential approve"
      $info.RedirectStandardInput = $true
      $info.RedirectStandardOutput = $true
      $info.RedirectStandardError = $true
      $process = [Diagnostics.Process]::Start($info)
      $process.StandardInput.Write("url=$url`nusername=$user`npassword=$token`n`n")
      $process.StandardInput.Close()
      if (!$process.WaitForExit(8000))
      {
        $process.Kill()
        throw 'Git 凭据管理器保存超时，请检查本机 Git 安装。'
      }
      if ($process.ExitCode -ne 0 -or $process.StandardError.ReadToEnd().Trim())
      {
        throw 'Git 凭据管理器未确认保存，请检查本机 Git 安装。'
      }
    }
    $json = @{ url = $url } | ConvertTo-Json
    [IO.File]::WriteAllText($temporary, $json, (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($configPath))
    {
      if ([IO.File]::ReadAllText($configPath) -ne $json)
      {
        [IO.File]::Replace($temporary, $configPath, [NullString]::Value)
      }
    }
    else
    {
      [IO.File]::Move($temporary, $configPath)
    }

    return $true
  }
  finally
  {
    if ($process)
    {
      $process.Dispose()
    }
    if ([IO.File]::Exists($temporary))
    {
      [IO.File]::Delete($temporary)
    }
  }
}

$form.Text = '日程插件设置'
$form.ClientSize = New-Object Drawing.Size(580, 280)
$form.Font = New-Object Drawing.Font('Microsoft YaHei UI', 10)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false

foreach ($field in @(
  @{ Label = 'Gitee 仓库地址'; Box = $urlBox; Y = 18 },
  @{ Label = '用户名（选填）'; Box = $userBox; Y = 61 },
  @{ Label = 'Gitee 访问令牌'; Box = $tokenBox; Y = 104 }
))
{
  $label = New-Object Windows.Forms.Label
  $label.Text = $field.Label
  $label.SetBounds(20, ($field.Y + 4), 127, 25)
  $field.Box.SetBounds(155, $field.Y, 405, 28)
  $form.Controls.Add($label)
  $form.Controls.Add($field.Box)
}
$tokenBox.UseSystemPasswordChar = $true
$hint = New-Object Windows.Forms.Label
$hint.Text = 'Codex 与日程托盘共用此设置。用户名留空时用令牌查询 Gitee 账号。'
$hint.SetBounds(20, 145, 540, 26)
$save.Text = '保存设置'
$save.SetBounds(155, 180, 115, 34)
$test.Text = '测试连接'
$test.SetBounds(282, 180, 115, 34)
$status.SetBounds(20, 229, 540, 44)
$form.Controls.AddRange(@($hint, $save, $test, $status))
$form.AcceptButton = $test
$timer.Interval = 250

try
{
  $urlBox.Text = (Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).url
}
catch
{
  $status.Text = '请填写仓库地址。'
}

$save.Add_Click({
  try
  {
    if (Save-Settings)
    {
      $tokenBox.Clear()
      $status.Text = '设置已保存，可以测试连接。'
    }
    else
    {
      $status.Text = '无法识别 Gitee 账号。请检查令牌权限，或填写用户名后重试。'
    }
  }
  catch
  {
    $status.Text = '保存失败，请检查仓库地址、凭据输入和 Git Credential Manager。'
  }
})

$test.Add_Click({
  $saved = $null
  $info = $null

  try
  {
    $saved = (Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).url
    if ((Get-RepositoryUrl) -ne $saved -or $tokenBox.Text)
    {
      $status.Text = '请先保存当前设置。'

      return
    }
    if ($env:SCHEDULE_GIT_URL -and $env:SCHEDULE_GIT_URL -ne $saved)
    {
      $status.Text = 'SCHEDULE_GIT_URL 正在覆盖仓库地址，请清除该覆盖后再测试。'

      return
    }
    $info = New-LocalProcess 'node' 'test-settings.mjs'
    $script:probe = [Diagnostics.Process]::Start($info)
    $save.Enabled = $false
    $test.Enabled = $false
    $status.Text = '正在验证 main 分支的读取权限…'
    $timer.Start()
  }
  catch
  {
    $status.Text = '测试无法启动，请检查已保存的地址以及 Node.js 是否可用。'
  }
})

$timer.Add_Tick({
  if (!$script:probe.HasExited)
  {

    return
  }
  $timer.Stop()
  switch ($script:probe.ExitCode)
  {
    0
    {
      $status.Text = '连接成功。可在日程托盘刷新，或在 Codex 中查询。'
    }
    2 { $status.Text = '连接成功，但仓库尚无 main 分支。' }
    default { $status.Text = '读取 main 失败，请检查网络、Gitee 凭据和仓库权限。' }
  }
  $script:probe.Dispose()
  $script:probe = $null
  $save.Enabled = $true
  $test.Enabled = $true
})

try
{
  [void]$form.ShowDialog()
}
finally
{
  $timer.Dispose()
  if ($script:probe)
  {
    $script:probe.Dispose()
  }
  $form.Dispose()
}
