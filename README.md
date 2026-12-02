# TaskDesk 任务工作台

TaskDesk 是服装设计部的工作台，支持手机网页、添加到主屏幕后使用的 PWA 和 PC 网页。老板娘和设计负责人可以维护人员资料、按部门查看工作量、派单和验收。员工可以处理自己的任务，提交说明、录音、照片和短视频。

## 线上入口

- 工作台 [TaskDesk](https://web-j.escnsoft.com/taskdesk/#/)
- API 健康检查 [TaskDesk API](https://api-erpapp.escnsoft.com/taskdesk/health)
- COS 存储桶 `web-j-1306092557`，地域 `ap-shanghai`，对象前缀 `taskdesk/`
- 服务目录 `/data/app/taskdesk`，PM2 进程 `taskdesk-api`，监听 `127.0.0.1:3412`
- Nginx 将 `/taskdesk/` 转发到 TaskDesk。独立配置片段位于 `/etc/nginx/snippets/taskdesk.conf`。
- MySQL 固定使用 `taskdesk` 库。旧磁盘附件位于 `/data/app/taskdesk/data/attachments`。启用七牛后，新附件写入 `taskdesk/attachments/` 对象键前缀。
- 开机由 `taskdesk-pm2.service` 启动 TaskDesk。发布脚本只重启 `taskdesk-api`。

## 人员资料与登录

- 超级管理员的登录名为 `admin`，首次登录后须修改临时密码。在「人员管理 → 新增人员」可以开通老板娘、设计负责人和员工。用手机号开通的账号以手机号作为临时密码。
- 在「人员管理」开通或编辑员工时，直接填写部门名称。输入时可点选相似的已有名称。系统复用仅有全半角、空白或英文字母大小写差异的部门名称。团队任务及派单选人按已保存的部门显示。
- 老板娘和设计负责人都可以在员工资料中选择「重置密码」。重置后手机和 PC 的旧登录都会失效。员工用手机号作临时密码登录，设置新密码后继续使用。
- 同一账号最多同时登录一台手机和一个 PC 浏览器。手机网页和主屏幕 PWA 算手机端。同类设备再次登录立即使旧会话失效，旧设备在下次请求、回到前台或定时检测时回到登录页。一个浏览器中切换账号也会解除旧账号在该浏览器上的推送绑定。

## iPhone 试用

1. 用 iOS 16.4 或更新版本的 Safari 打开工作台，从分享菜单选择「添加到主屏幕」。如果看到「作为网页 App 打开」选项，保留开启。
2. 由老板娘或设计负责人在「人员管理」开通员工账号。初始密码为员工手机号，首次登录需要设置新密码。密码重置后同样需要重新设置。
3. 用员工账号从主屏幕打开工作台，点首页「开启」授权通知。在电脑浏览器登录管理者账号，为该员工派发样例任务。锁屏应收到通知，角标加一。
4. 点通知进入详情并开始处理，核对角标。交稿后只有当前确认人收到通知。让发起人退回，再在同一单内重新提交。
5. 在同一台 iPhone 退出员工账号，登录另一员工并开启通知。分别给两名员工派单，核对屏幕和角标只显示当前账号的消息。
6. 用同一账号同时登录一台手机和一个 PC 浏览器。换第二台手机登录，检查第一台手机退出并停止通知，PC 仍可用。再用第二个 PC 浏览器登录，检查第一个 PC 退出，第二台手机仍可用。

员工角标统计待处理和待修改。管理者角标统计待自己确认。附件每次最多 3 个，每个不超过 15 MB。

## 本地开发

使用 Node.js 22.13 或更高版本。本机服务和发布脚本读取项目根目录的 `.env`。文件由 Git 忽略，在其他电脑初始化时可用 `.env.example` 作模板。

在 `.env` 中设置 `TASKDESK_INITIAL_ADMIN_PASSWORD`，启动服务时建立 `admin` 账号。初始化值只用于首次开通。使用首次设置的新密码登录后，可在人员管理开通两位管理者。

```powershell
npm ci
npm start
```

浏览器打开 [本地工作台](http://127.0.0.1:3412/taskdesk/#/)。执行 `npm run smoke` 会启动隔离的本地实例，走查首登改密、忘记密码重置、部门名称去重、手机和 PC 会话、推送隔离、任务权限、PNG 压缩、七牛签名和百炼调用格式。

## 配置业务附件和语音转写

- 七牛设置 `TASKDESK_ATTACHMENT_STORE=qiniu-public`，用 AIRPA 现有接口取得上传令牌。TaskDesk 后端将附件写入 `upload-tools` 桶的 `taskdesk/attachments/`，每个对象使用随机文件名。工单接口仍校验查看权限，取得的 `https://upload.escnsoft.com` 附件链接可直接访问。旧磁盘附件继续从工单接口读取。
- 本机 `.env` 已填 `TASKDESK_QINIU_BUCKET`、`TASKDESK_QINIU_DOMAIN`、`TASKDESK_QINIU_TOKEN_URL`、`TASKDESK_QINIU_TOKEN_PASSWORD` 和 `TASKDESK_QINIU_UPLOAD_URL`。配置字段见 `.env.example`。
- 现有上传令牌允许 MP3 音频和 MP4 视频。其他受支持的音视频在上传前由 FFmpeg 转换，兼容的图片、MP3 和 MP4 直接上传。本机 `TASKDESK_FFMPEG_PATH` 指向已校验的 AIRPA 工具文件。上线时在服务器配置本机可执行的 FFmpeg，或使用服务器 PATH 上的 `ffmpeg`。
- 百炼设置 `TASKDESK_DASHSCOPE_ENDPOINT` 和 `TASKDESK_DASHSCOPE_API_KEY`。本机已通过北京公共非实时接口实际转写，可按账号使用同地域的工作空间专属地址。模型为 `qwen-audio-3.1-asr-flash`。配置缺失或服务不可用时，仍可保留原录音并手动填写。

2026-12-02 从本地 TaskDesk 工单上传了合成 PNG、M4A 和 MOV。三个样例均进入 TaskDesk 前缀，PNG 字节与原件一致，音视频分别转成 MP3 和 MP4，无签名 HTTPS 链接均返回 HTTP 200。手机尺寸页面能打开图片缩略图、原图、音频和视频。样例对象键记在本机 `.taskdesk/qiniu-validation-GL7VgL/uploaded.json`。

## 发布前端

发布脚本读取本机 `.env` 中的 `TASKDESK_COS_SECRET_ID` 和 `TASKDESK_COS_SECRET_KEY`，核对目标前缀归属，把 `web/` 下的静态文件上传到 `taskdesk/`，并最后上传首页。

```powershell
npm run deploy:web -- --check
npm run deploy:web
```

只检查存储前缀时使用 `npm run deploy:web -- --check`。发布后核对工作台首页、`manifest.webmanifest` 和 `sw.js`。Service Worker 作用域为 `/taskdesk/`。

## 发布后端

脚本从本机 `.env` 的 `TASKDESK_DEPLOY_SSH_KEY` 获取 SSH 私钥路径，保留 SSH 主机校验。也可以传入 `-SshKey` 指定文件。

```powershell
# 先在本机确认 SSH 连通及服务器端配置状态
./scripts/deploy-api.ps1 -Check
```

检查命令只显示配置是否存在，已有超级管理员账号以实际登录为准。新版首次开通时，在 TaskDesk 的远端 `/data/app/taskdesk/.env` 填写 `TASKDESK_INITIAL_ADMIN_PASSWORD`。开通后即可从远端配置移除该初始值。七牛和百炼分别按前面的说明启用。

确认前后端配置后，再执行后端和前端的发布命令。Git 推送只更新代码仓库。本机 `.env` 用于本地调试和发布连接，线上服务使用远端自己的 `.env`。

```powershell
./scripts/deploy-api.ps1
```

脚本上传独立版本，检查 MySQL 和本地 HTTP，再检查 HTTPS API 和 AIRPA 的健康入口。部署服务复用 `/data/app/taskdesk/.env`。首次上线前确认超级管理员初始值、七牛令牌与 FFmpeg、语音转写配置，以及前端 COS 发布权限，再连续发布 API 和前端。启用设备限制后，旧版会话需要重新登录，已有人员、部门和任务继续可用。上线后按上面的 iPhone 流程核对真实推送。

## 首次发布验证

2026-12-02 已通过 COS 静态资源、HTTPS API、跨域、MySQL 任务流程和 AIRPA 健康检查。线上工作台已通过 WebKit 的 iPhone 尺寸模拟，Service Worker 已激活。另用浏览器走查了录音、图片和短视频上传，并用模拟推送验证 Service Worker 显示通知。

2026-12-02 用户在 iPhone 真机上确认，新任务通知可以送达锁屏，主屏幕 TaskDesk 图标上的数字角标会随新任务逐条累加。

Chromium 测试可以注册订阅，现有服务器连接 Google FCM 超时。
