# 慕课工坊 / MOOC Studio

Windows 数字人课程制作客户端。以 PPT 页面组织讲稿、配音、人物素材、字幕与合成版本；本地保存课件和成片，通过自建云服务统一调用模型与管理额度。

当前版本 **0.1.0：可运行的制作闭环与试点服务**。已实现本地真实视频合成、桌面编辑和云端任务/计费基础。真实人物模型未用客户素材验证，默认不开放购买。功能边界和验收状态见 [实施记录](docs/IMPLEMENTATION.md)。

多轨剪辑快捷键、跨页选择和任务计时说明见 [课程剪辑台与任务记录](docs/TIMELINE.md)。

服务器媒体工具版本、口型合成和中断恢复见 [视频生成与恢复](docs/MEDIA.md)。

## 启动

已有本地试用包时，可以直接打开 `win-unpacked` 文件夹中的「慕课工坊.exe」。从源码使用一键启动脚本时，请先按下文安装依赖和媒体工具，然后运行 `npm run package:dir` 和 `npm run build:server`。

### 在服务器使用 IndexTTS 2 和 HeyGem

在服务器桌面双击 `启动服务器本地模型.cmd`。在“设置与连接”登录本机后台，连接地址为 `http://127.0.0.1:8787`，初始管理员邮箱和密码在项目根目录的 `.env`。在讲师档案中导入本人或获授权的清晰参考录音，即可试听或生成逐页配音。连接本地插件后，IndexTTS 2 直接读取这段录音。制作整页数字人样片时，再导入正面讲师视频或照片，HeyGem 会根据生成的配音驱动口型。普通照片和视频在成片中保留原背景。

在服务器的 `.env` 设置 `MOOC_MODEL_PLUGIN=local-presenter`，填写 `INDEXTTS_DIR`、`INDEXTTS_PYTHON`、`HEYGEM_DIR` 和 `HEYGEM_PYTHON` 的绝对路径，并在 `ENABLED_VERIFIED_MODELS` 加入 `index-tts2,heygem-local`。插件使用服务器的磁盘和 GPU，模型任务计费为 0。配音任务复用已加载的权重，切换至 HeyGem 前释放显存。本机只用在线服务时，`MOOC_MODEL_PLUGIN` 留空。

#### 给课程换配音或口型权重

在服务器打开「模型与预算」可看到模型目录的绝对路径。插件共用已安装引擎的 Python 环境、配置和辅助模型。IndexTTS 2 直接调用原生推理接口，HeyGem 直接调用视频处理器。

| 用途 | 默认目录（相对于服务器项目） | 可添加的单个文件 |
| --- | --- | --- |
| 配音 | `.data/models/index-tts2/` | 与当前 IndexTTS 2 架构及配置兼容的完整 GPT 主权重 `.pth` |
| 口型 | `.data/models/heygem-local/` | 与当前 HeyGem anylang 架构兼容的 DINet 主权重 `.pth`，含 `face_G` |

1. 将来自可信来源的对应权重复制到该子目录。大文件可先用 `.part` 后缀复制，完成后改成 `.pth`。
2. 打开课程，在「模型与预算」点「刷新模型目录」，选择文件名，点「保存更改」。下一次试听或生成会使用所选权重。选择「随引擎安装的默认权重」可恢复原配置。
3. 课程与生成批次按文件内容识别所选权重。改名仍可识别。需要继续旧批次时，保留当时使用的权重。更新项目可直接拉取 GitHub，模型目录独立保存在服务器。

分词器、声码器、人脸检测等组件由引擎提供，每个架构安装一次。换同架构的主权重只需放文件；接入另一种架构要为它增加相应的加载和推理代码。要更换根目录，在服务器 `.env` 设置 `MOOC_MODELS_DIR` 并重启后台。

### 从 GitHub 更新 Windows 模型服务器

在服务器项目目录一次性运行 `git config --local core.hooksPath deploy/windows/hooks` 和 `git config --local pull.ff only`，然后双击 `启动服务器本地模型.cmd`。此入口使用 Node.js 24+ 和项目的 Electron 依赖，优先采用 `.data/runtime` 中的 Node。首次部署需要按下文安装 npm 依赖、Electron 和换页组件。

以后在该目录运行 `git pull --ff-only`。拉到新提交后，Git 钩子会在 `.data/workstation` 构建新版。构建通过后，运行中的后台会等当前生成任务结束再换版；重新打开客户端即可使用新版界面。构建失败时继续使用上一次成功的构建，修复依赖后可运行 `node scripts/workstation.mjs build` 重试。后台日志保存在 `.data/workstation/backend.log`，`/health` 的 `commit` 字段可与 `git rev-parse HEAD` 核对。服务器的 `.env`、课程、音色和模型权重均独立于 Git 跟踪的源码。

### 在本机试做一页 AI 配音和口型样片

双击 [启动客户端和本地后台.bat](启动客户端和本地后台.bat)。这个入口使用已打包的客户端和本机 Node.js 24+，需要保留项目的 `node_modules` 和 `dist-server`。首次运行会在项目根目录生成 `.env` 和随机管理员密码。后台只监听本机，生成期间保持命令窗口打开。按 Ctrl+C 可停止后台。

| 服务 | 填入项目根目录 `.env` 的字段 | 用途 |
| --- | --- | --- |
| 阿里云百炼，华北 2（北京） | `DASHSCOPE_API_KEY` 填百炼 Key，`SFM_WORKSPACE_ID` 填同一个业务空间详情里的 ID | CosyVoice 3.5 Flash 用参考录音复刻音色，再用逐页讲稿生成配音。[创建百炼密钥](https://help.aliyun.com/zh/model-studio/get-api-key) · [声音复刻](https://help.aliyun.com/zh/model-studio/voice-clone-design-http-api) |
| 火山引擎 AI MediaKit | `VOLC_MEDIAKIT_API_KEY` 填 AI MediaKit 控制台创建的专用 Key | “视频口型对齐”接收单人人物视频和配音。后台使用官方临时上传地址传送素材，无需公网服务器、对象存储或火山 AK/SK。[创建 MediaKit 密钥](https://console.volcengine.com/imp/ai-mediakit/settings) · [口型指南](https://docs.volcengine.com/docs/intelligent-processing/lip-sync-guide?lang=zh) |

1. 保存 `.env`，关闭原后台窗口并重新双击 BAT。此测试入口默认在当前进程放行 Flash 和 MediaKit，启动本身不提交模型任务。
2. 在客户端“设置与连接”连接 `http://127.0.0.1:8787`（如修改过端口，以启动窗口为准），用 `.env` 中的 `BOOTSTRAP_ADMIN_EMAIL` 和初始 `BOOTSTRAP_ADMIN_PASSWORD` 登录。在“额度与账单 → 试点额度管理”给本机构分配测试额度。该额度用于本地预算，两家供应商会按各自账号的用量单独结算。
3. 新建一页课程，导入一张课件图片，粘贴一两句讲稿。在“讲师档案”导入10–20 秒清晰单人录音和正脸 MP4，另外导入有呼吸或眨眼的动态待机视频。选 CosyVoice Flash，点击“创建专属音色”。
4. 在课程页面选择“左右分栏”和 MediaKit 口型模型，点击“生成本页样片”确认预算。后台将讲稿交给百炼配音，再将音频与人物视频交给火山对口型。客户端在本地合入课件和字幕。全课各页生成后即可导出成片。

环境：Windows x64、Node.js 24+、npm。课件渲染使用已安装的 PowerPoint 或 LibreOffice；PDF 和图片可直接导入。

```powershell
npm ci
npx install-electron --no
npm run setup:media
npm run setup:joins
npm run dev
```

如果 Electron 下载连接慢，可以在当前 PowerShell 会话设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 后重试安装；安装器会核对包内 SHA256。应用不会静默安装 Office 或其他系统软件。

从源码构建 Windows 换页组件需要 Python 3.11–3.13 x64；`setup:joins` 使用独立环境打包 OpenCV。试用包已包含组件，使用客户端时无需安装 Python。

当前本地试用包随附经过 SHA256 校验的 FFmpeg / FFprobe 9.0.2，启动时自动发现；设置中仍可指定其他工具路径。源代码不提交二进制，`npm run setup:media` 可恢复固定版本；第三方原始许可证与构建来源随包保存。未运行此脚本的开发环境可回退到 npm 测试工具。

```powershell
npm run build
npm start
npm run package:dir
npm run package:win
```

`package:dir` 在 `package.json` 的 `build.directories.output` 目录下生成 `win-unpacked/慕课工坊.exe`。`package:win` 生成 NSIS 安装包。当前打包配置输出未签名试用包，正式签名需要发行方证书，见部署说明。

## 讲师、版式与成片

在「课程制作 → 画面设置」中，直接拖动预览里的 PPT 调整位置，拖动任一角点等比缩放。新课程默认使用白色画布。「画布底色」可选择颜色，「从预览取色」可直接点击课件上的颜色。将 PPT 缩小靠左后，可以把讲师拖入右侧留白。保存后用于当前页，也可以保存为版式或应用到全课。

旧版生成的含讲师或烧录字幕的页面需要重新合成。在对应页面点击「生成本页样片」，报价窗口会列出可复用的音频和人物视频。原配音和口型素材仍有效时，新增费用为 0 元，本机即可生成修正后的成片。

讲师档案分别接受人物照片、人物动作视频、动态待机视频和音色。两类视频均先导入本地，最长 5 分钟。已有透明背景的 VP9 WebM 直接使用原文件，其他受支持的透明视频在本地按原尺寸转换。普通视频导入后，如需用于透明人物合成，在对应卡片点「移除视频背景」，确认费用后才会上传到火山 MediaKit。建议为动态待机选择首尾姿态相近、带轻微呼吸或眨眼的 3–8 秒循环镜头，可在卡片中循环预览。待机参考与讲师照片来自不同人时，可点「用照片与参考生成待机」，让照片中的讲师复现参考动作。单页 MediaKit 口型支持最长 5 分钟。

打开「动作素材」，从讲师档案的透明人物动作视频中设置入点、出点，或选用识别建议。命名后点击「保存选段」，即可在下方逐段预览，挑选合适的片段并点击「将原选段加入动作库」。已有独立透明片段可直接点击「导入透明视频片段」。本地入库不消耗模型额度。「打开保存位置」可定位到本工程的透明 WebM 文件。

在库内视频中暂停到手抬起、点头到位等目标姿态，点击「将预览当前帧设为关键帧」。也可以输入素材内的秒数。新加入轨道的标记使用这个关键帧，默认值为片段第一帧。若需云端优化起势与收势，可在已保存选段中另选「生成动作素材」并确认预算。云端生成的版本与制作时的待机形象绑定。[视觉模型配置](docs/VISUAL-GATEWAY.md)

在课程制作中点击「仅生成本页配音」，或在「批量生成」里选择「仅生成配音」。试听后，从动作库把片段拖到人物动作轨。选中刻度，可在右侧输入页内或全课秒数，时间按 25 fps 对齐。例如把素材内 0.80 秒的抬手关键帧放在全课 67 秒，就在「全课动作时刻」输入 67。完成编排后点击「按配音生成视频」。仅移动动作标记可复用已有配音，改动讲稿、读音或语速后须先更新配音。

整页口型生成后，MediaKit 对返回的人物视频再抠像，客户端验证实际透明度和时长后将人物叠到课件上。人物口型上传沿用待机视频的原始画幅。抠像按视频短边分档，720p、1080p、1440p、2160p 档的试用报价依次为每分钟 1、1.5、3、4 元，复用已有透明素材不重复提交。后台启用 mediakit-matte-portrait-video、mediakit-lipsync 和 mediakit-remove-image-background，使用同一 VOLC_MEDIAKIT_API_KEY；本地联合启动器已包含这三个模型。更新后请关闭旧后台再运行 BAT。图片驱动路线也对最终人物片段抠像。[火山视频抠像接口](https://docs.volcengine.com/docs/intelligent-processing/matte-portrait-video?lang=zh)

课程制作的实时预览支持直接拖动讲师，移出画布后可在画面设置中移回中央。预览下的多轨工作台显示全课视频主轨、逐句口播和人物动作。拖动主轨页面可调整页序；合成配音的句子可在句间或跨页插入，句子会自动靠齐。拖动时间尺可定位，播放键同步预览画面和已有声音，双击句子单独预听。尚未生成配音的句子按估时静音预演。整页真人录音和演示原声连续播放，句界为估算，保留原声顺序。可以切换当前页、缩放时间轴或展开工作台。把动作库中的成品拖到口播对应位置可安排手势；删除动作库条目会同时清除本工程引用它的标记。

在「画面设置」填写版式名称并点「保存版式」，即可在同一工作区的其他课程中从「共享版式」选用。点击模板会套用到当前页，点「应用画面设置到全课」可覆盖本课各页的画面设置，再点顶部「保存」。选中共享版式后，「保存版式」更新模板，「另存为新版式」保留两份。其他课程已套用的画面会保留原设置。旧课程和导入工程中的自定义版式会自动加入共享列表。

预览和导出共用 1920 × 1080 布局坐标。课件页可多选删除或只保留所选页。讲稿换行取“换行气口”，整页音频只驱动一次人物生成。整课导出的页间转场默认 240 毫秒，可设为 0–2000 毫秒，音轨和章节时间保持连续。同一位置和大小的待机讲师跨页时，客户端自动用页尾已有停顿生成透明过渡；时间轴预览、整课导出和随课导出的逐页视频共用该片段。更换讲师、改变构图或停顿不足时使用普通页面转场。新成片只在元数据和来源记录中保留合成说明。

## 无云账号也能验证本地闭环

1. 新建课程，导入 PPTX、PDF 或图片。PPT 备注会绑定到对应页面。
2. 在“画面设置”选择“纯课件配音”；导入本页真人录音。
3. 按需生成单页样片，试听配音或预览画面。
4. 可直接批量制作所有页面，完成后导出 MP4、SRT、WAV、章节表和 `.mooc` 工程包。

未连接云端时，AI 生成不会伪装成成功。浏览器的 `npm run dev:web` 只是可编辑设计预览，不具备桌面文件和模型能力。

## 云端服务

```powershell
npm run setup:cloud
# 在编辑器中配置 .env；不要把 API Key 发到聊天或提交到 Git。
npm run server
```

初始管理员邮箱默认 `admin@example.local`，随机密码保存在 `.env`。桌面端连接 `http://127.0.0.1:8787` 后登录。管理员可建立作者账号并分配试点机构额度。

本机开发使用 SQLite；生产通过 `DATABASE_URL` 使用 PostgreSQL，并要求 HTTPS `PUBLIC_BASE_URL`。模型密钥只放服务端。生产部署与接口见 [部署文档](docs/DEPLOYMENT.md)。

配好服务端凭据并开通服务权限后，按试点验收情况在 `ENABLED_VERIFIED_MODELS` 启用相应模型。声音复刻和 TTS 使用百炼，口型与视频人像抠图使用 MediaKit。Dreamactor 和 OmniHuman 支持火山直连或机构网关。直连需要视觉服务 AK/SK 和可访问的素材链接。自选动作使用从课程素材生成的参考视频，内置预设读取对应的六秒动作模板。见 [视觉模型接入](docs/VISUAL-GATEWAY.md)。

## 源码检查与构建

```powershell
npm run typecheck
npm run build
```

## 工程组织

| 目录 | 内容 |
| --- | --- |
| `src` | React 桌面界面、浏览器设计预览 |
| `shared` | 领域类型、版本指纹、分段、SSML、价格与校验 |
| `desktop` | Electron 安全桥、本地 SQLite、导入、FFmpeg 和生产编排 |
| `server` | 鉴权、账户、事务计费、持久任务、对象存储和模型适配 |
| `deploy` | 云端 Docker 与 PostgreSQL 部署配置 |

本地工程默认位于 Electron 用户数据目录下的 `workspace`，可用 `MOOC_DATA_DIR` 指定开发/测试数据目录。课程删除是归档，历史素材不立即销毁。
