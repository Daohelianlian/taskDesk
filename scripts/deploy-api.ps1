param(
  [Parameter(Mandatory = $true)][string]$SshKey,
  [string]$Server = 'root@49.234.180.30'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$key = (Resolve-Path -LiteralPath $SshKey).Path
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$release = [DateTime]::UtcNow.ToString('yyyyMMddHHmmss') + '-' + $suffix
$name = "taskdesk-$release.tgz"
$archive = Join-Path ([System.IO.Path]::GetTempPath()) $name
$remote = "/tmp/$name"
$sshOptions = @('-i', $key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=12')
try {
  & tar -C $root -czf $archive package.json package-lock.json server deploy
  if ($LASTEXITCODE) { throw "创建发布包失败 ($LASTEXITCODE)" }
  & scp @sshOptions $archive "${Server}:$remote"
  if ($LASTEXITCODE) { throw "上传发布包失败 ($LASTEXITCODE)" }
  $command = "tar -xOzf '$remote' deploy/remote-release.sh | tr -d '\r' | bash -s -- '$remote' '$release'"
  & ssh @sshOptions $Server $command
  if ($LASTEXITCODE) { throw "部署 TaskDesk 后端失败 ($LASTEXITCODE)" }
} finally {
  if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
}
