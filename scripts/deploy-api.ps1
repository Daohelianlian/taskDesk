param(
  [string]$SshKey,
  [string]$Server = 'root@49.234.180.30',
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $SshKey) {
  $envFile = Join-Path $root '.env'
  if (Test-Path -LiteralPath $envFile) {
    $SshKey = & node "--env-file=$envFile" -p "process.env.TASKDESK_DEPLOY_SSH_KEY || ''"
    if ($LASTEXITCODE) { throw '无法读取 TaskDesk 本机 .env' }
  } else {
    $SshKey = $env:TASKDESK_DEPLOY_SSH_KEY
  }
  if ([string]::IsNullOrWhiteSpace($SshKey)) { throw '请在 .env 设置 TASKDESK_DEPLOY_SSH_KEY，或通过 -SshKey 指定文件' }
}
$key = (Resolve-Path -LiteralPath $SshKey).Path
$sshOptions = @('-i', $key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=12')
if ($Check) {
  $command = @'
set -e
test -f /data/app/taskdesk/current/server/main.mjs
node --env-file=/data/app/taskdesk/.env - <<'NODE'
const env = process.env;
const configured = names => names.every(name => env[name]?.trim());
const status = names => configured(names) ? '已配置' : '缺少配置';
const attachmentStore = env.TASKDESK_ATTACHMENT_STORE || 'local';
console.log('TaskDesk 远端版本和配置文件可读');
console.log('MySQL: ' + status(['TASKDESK_MYSQL_USER', 'TASKDESK_MYSQL_PASSWORD']));
console.log('Apple Web Push: ' + status(['TASKDESK_VAPID_PUBLIC', 'TASKDESK_VAPID_PRIVATE']));
console.log('超级管理员首次开通: ' + (configured(['TASKDESK_INITIAL_ADMIN_PASSWORD']) ? '已配置' : '以已有账号为准'));
if (attachmentStore === 'qiniu-public') {
  console.log('附件: 七牛令牌上传和 HTTPS 直链，' + status([
    'TASKDESK_QINIU_BUCKET', 'TASKDESK_QINIU_DOMAIN', 'TASKDESK_QINIU_TOKEN_URL',
    'TASKDESK_QINIU_TOKEN_PASSWORD', 'TASKDESK_QINIU_UPLOAD_URL',
  ]));
} else if (attachmentStore === 'qiniu') {
  console.log('附件: 七牛私有签名，' + status([
    'TASKDESK_QINIU_BUCKET', 'TASKDESK_QINIU_DOMAIN', 'TASKDESK_QINIU_ACCESS_KEY', 'TASKDESK_QINIU_SECRET_KEY',
  ]));
} else {
  console.log('附件: 本机磁盘');
}
console.log('百炼语音转写: ' + status(['TASKDESK_DASHSCOPE_ENDPOINT', 'TASKDESK_DASHSCOPE_API_KEY']));
NODE
'@
  & ssh @sshOptions $Server $command
  if ($LASTEXITCODE) { throw "检查 TaskDesk 后端配置失败 ($LASTEXITCODE)" }
  return
}
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$release = [DateTime]::UtcNow.ToString('yyyyMMddHHmmss') + '-' + $suffix
$name = "taskdesk-$release.tgz"
$archive = Join-Path ([System.IO.Path]::GetTempPath()) $name
$remote = "/tmp/$name"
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
