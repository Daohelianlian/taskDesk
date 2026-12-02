# TaskDesk 任务工作台

TaskDesk 是服装设计部的工作台，支持手机网页、添加到主屏幕后使用的 PWA 和 PC 网页。老板娘和设计负责人可以维护人员资料、按部门查看工作量、派单和验收。员工可以处理自己的任务，提交说明、录音、照片和短视频。

## 线上入口

- 工作台 [TaskDesk](https://web-j.escnsoft.com/taskdesk/#/)
- API 健康检查 [TaskDesk API](https://api-erpapp.escnsoft.com/taskdesk/health)
- 2026-12-02 已上线版本 `3966d59`，对应 GitHub `main` 中的功能提交。
- COS 存储桶 `web-j-1306092557`，地域 `ap-shanghai`，对象前缀 `taskdesk/`
- 服务目录 `/data/app/taskdesk`，PM2 进程 `taskdesk-api`，监听 `127.0.0.1:3412`
- Nginx 将 `/taskdesk/` 转发到 TaskDesk。独立配置片段位于 `/etc/nginx/snippets/taskdesk.conf`。
- MySQL 固定使用 `taskdesk` 库。旧磁盘附件位于 `/data/app/taskdesk/data/attachments`。线上新附件写入七牛 `upload-tools` 桶的 `taskdesk/attachments/` 前缀。
- 开机由 `taskdesk-pm2.service` 启动 TaskDesk。发布脚本只重启 `taskdesk-api`。

## 人员资料与登录

- 线上已开通超级管理员 `admin`。首次登录后须修改临时密码，新密码至少 10 个字符。在「人员管理 → 新增人员」可以开通老板娘、设计负责人和员工。用手机号开通的账号以手机号作为临时密码。
- 在「人员管理」开通或编辑员工时，直接填写部门名称。输入时可点选相似的已有名称。系统复用仅有全半角、空白或英文字母大小写差异的部门名称。团队任务及派单选人按已保存的部门显示。
- 老板娘和设计负责人都可以在员工资料中选择「重置密码」。重置后手机和 PC 的旧登录都会失效。员工用手机号作临时密码登录，设置新密码后继续使用。
- 同一账号最多同时登录一台手机和一个 PC 浏览器。手机网页和主屏幕 PWA 算手机端。同类设备再次登录立即使旧会话失效，旧设备在下次请求、回到前台或定时检测时回到登录页。一个浏览器中切换账号也会解除旧账号在该浏览器上的推送绑定。

## 派单、交稿与验收

- 管理者从首页底部点「新建任务」，按部门选员工，查看对方手上的未完成任务。支持打字或按住说话，任务标题会自动生成，也可修改。截止日期可选。
- 员工只看自己的任务，可以开始处理、反馈阻塞和提交成果。管理者能看团队进度。新任务由派单人确认成果，退回时须填写说明或附上修改意见，员工在原任务里重新提交。
- 管理者可以转派未完成任务。转派后回到待处理状态，新执行人能看到此前的任务记录。
- 新派单、退回、确认完成和阻塞补充通知执行人，转派通知新执行人。员工交稿通知当前确认人，反馈阻塞通知发起人。通知只发给对应账号的有效订阅。

## iPhone 试用

1. 用 iOS 16.4 或更新版本的 Safari 打开工作台，从分享菜单选择「添加到主屏幕」。如果看到「作为网页 App 打开」选项，保留开启。
2. 由老板娘或设计负责人在「人员管理」开通员工账号。初始密码为员工手机号，首次登录需要设置新密码。密码重置后同样需要重新设置。
3. 用员工账号从主屏幕打开工作台，点首页「开启」授权通知。在电脑浏览器登录管理者账号，为该员工派发样例任务。锁屏应收到通知，角标加一。
4. 点通知进入详情并开始处理，核对角标。交稿后只有当前确认人收到通知。让发起人退回，再在同一单内重新提交。
5. 在同一台 iPhone 退出员工账号，登录另一员工并开启通知。分别给两名员工派单，核对屏幕和角标只显示当前账号的消息。
6. 用同一账号同时登录一台手机和一个 PC 浏览器。换第二台手机登录，检查第一台手机退出并停止通知，PC 仍可用。再用第二个 PC 浏览器登录，检查第一个 PC 退出，第二台手机仍可用。

员工角标统计待处理和待修改。管理者角标统计待自己确认。附件每次最多 3 个，每个不超过 15 MB。

## 后续功能验收清单

| 核对项 | 期望结果 |
| --- | --- |
| 人员开通和找回密码 | `admin` 可开通两位管理者，管理者可开通员工。首登改密后进入工作台，重置密码会使该员工原有两端会话失效。 |
| 部门和工作量 | 手填新部门后可在人员资料中搜索复用，两位管理者选择同一员工时都能看到该员工的任务。 |
| 派单和验收 | 两位管理者各派一单给同一员工。员工分别交稿，各工单只能由对应确认人通过或退回。 |
| 附件和转写 | 附图可预览，录音能转写并保留原录音附件，视频可打开播放。转写失败时可手动填写说明。 |
| 一对一通知 | 用正式员工账号验证锁屏派单、打开任务、角标变化、交稿通知和退回通知，再核对同一台设备换账号后的通知隔离。 |
| 手机和 PC 会话 | 同账号可同时使用一台手机和一个 PC 浏览器。换第二台同类设备登录时，旧会话失效，另一端仍可用。 |

## 本地开发

使用 Node.js 22.13 或更高版本。本机服务和发布脚本读取项目根目录的 `.env`。文件由 Git 忽略，在其他电脑初始化时可用 `.env.example` 作模板。

在 `.env` 中设置 `TASKDESK_INITIAL_ADMIN_PASSWORD`，启动服务时建立 `admin` 账号。初始化值只用于首次开通。使用首次设置的新密码登录后，可在人员管理开通两位管理者。

```powershell
npm ci
npm start
```

浏览器打开 [本地工作台](http://127.0.0.1:3412/taskdesk/#/)。执行 `npm run smoke` 会启动隔离的本地实例，走查首登改密、忘记密码重置、部门名称去重、手机和 PC 会话、推送隔离、任务权限、PNG 压缩、七牛签名和百炼调用格式。

## 配置业务附件和语音转写

- 线上使用 `TASKDESK_ATTACHMENT_STORE=qiniu-public`，复用 AIRPA 的七牛上传令牌。TaskDesk 写入 `upload-tools` 桶的 `taskdesk/attachments/`，对象名随机生成。工单接口校验权限后发出预览地址，拿到 `https://upload.escnsoft.com` 直链的人可以访问该对象。旧磁盘附件继续走工单接口。
- 七牛配置项包括 `TASKDESK_QINIU_BUCKET`、`TASKDESK_QINIU_DOMAIN`、`TASKDESK_QINIU_TOKEN_URL`、`TASKDESK_QINIU_TOKEN_PASSWORD` 和 `TASKDESK_QINIU_UPLOAD_URL`，见 `.env.example`。
- 浏览器对 PNG 尝试无损重压缩，结果更小时才替换。JPEG 和 HEIC 保留原文件。七牛令牌模式存储 MP3 和 MP4，其他受支持的音视频由 FFmpeg 转换。生产使用 `/data/app/taskdesk/tools/ffmpeg`，本机可通过 `TASKDESK_FFMPEG_PATH` 指定自己的可执行文件。
- 百炼通过 `TASKDESK_DASHSCOPE_ENDPOINT` 和 `TASKDESK_DASHSCOPE_API_KEY` 配置，使用 `qwen-audio-3.1-asr-flash`。录制单段语音最长 90 秒。转写服务不可用时，仍可附上录音并手动填写。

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

检查命令只显示配置状态。线上 `admin` 已开通，初始化项已从生产配置移除。全新环境才需要在远端 `/data/app/taskdesk/.env` 配置 `TASKDESK_INITIAL_ADMIN_PASSWORD`。账号开通后可移除该值。

确认前后端配置后，再执行后端和前端的发布命令。Git 推送只更新代码仓库。本机 `.env` 用于本地调试和发布连接，线上服务使用远端自己的 `.env`。

```powershell
./scripts/deploy-api.ps1
```

脚本上传独立版本，检查 MySQL 和本地 HTTP，再检查 HTTPS API 和 AIRPA 的健康入口。部署服务复用 `/data/app/taskdesk/.env`。首次上线前确认超级管理员初始值、七牛令牌与 FFmpeg、语音转写配置，以及前端 COS 发布权限，再连续发布 API 和前端。启用设备限制后，旧版会话需要重新登录，已有人员、部门和任务继续可用。上线后按上面的 iPhone 流程核对真实推送。

## 发布验证记录

- 正式版 `3966d59` 已核对线上静态文件校验值、手机和 PC 登录入口、API 与 MySQL 健康状态。AIRPA 健康检查为 HTTP 200。
- 本地已用合成 PNG、M4A 和 MOV 完成工单上传和预览。线上主机已验证 M4A 转 MP3、MOV 转 MP4 和读取七牛上传令牌，三类样例直链均为 HTTP 200。线上主机也已用合成语音完成一次实际百炼转写。
- 先前演示版已在 iPhone 真机验证锁屏派单和角标。正式版已做本地模拟推送与浏览器会话验证，真机仍需按上方清单用正式账号复验。先前 Chromium 环境可注册订阅，服务端连接 Google FCM 曾超时。
