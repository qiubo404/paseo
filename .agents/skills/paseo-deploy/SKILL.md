---
name: paseo-deploy
description: 本机桌面版修改、构建、替换部署，以及旧版本与任务残留清理，用于将修改部署到当前使用的客户端或排查重复应用和搜索入口
---

# 本机桌面版部署

将修改部署到用户当前使用的桌面应用，验证实际运行结果，将本机应用包、系统注册和搜索入口收敛到当前这一份，并清理本次构建与任务残留

## 范围与运行实例

- 项目指本技能所在的 Paseo 仓库；先读项目 [AGENTS.md](../../../AGENTS.md) 和 [开发文档](../../../docs/development.md)，按改动范围读取相关文档
- 以运行进程的完整路径、应用 `Contents/Info.plist`、后台监听进程和实际连接结果确定目标，不能默认使用 `/Applications/Paseo.app`
- 本项目定制版（Paseo Review）固定安装在 `~/Applications/Paseo Review.app`，从这里运行；`scripts/build-review-desktop.sh` 的输出目录 `tmp/ai/screenshot-review/build` 只放构建产物，不从中运行
- `~/.local/bin/paseo` 是指向安装位置内 `Contents/Resources/bin/paseo` 的软链（与应用设置中「安装 CLI」创建的一致），其他工具和 AI 依赖它调用 CLI，不能指向构建目录
- 正式使用的后台位于 `~/.paseo`、端口 `6767`；项目开发环境使用独立的 `.dev/paseo-home`，不能混用
- 保留已有源码改动、项目、会话和设置；本机部署不扩大为远端主机升级或公开发布，公开发布另按用户请求使用 `$paseo-release-beta` 或 `$paseo-release-stable`
- 重启共享后台会影响运行中的会话，必须有用户授权；已有明确授权可沿用，不因超时自行重启

## 本机固定签名

- 完整构建用 `bash scripts/build-review-desktop.sh`。只更新前端时用 `bash scripts/build-review-desktop.sh --web-only`，脚本会先校验已安装版本，在 staging 副本内替换 `app-dist` 并重新签名。两种构建共用同一输出目录，构建前处理上次遗留的 staging 包。
- 签名使用当前用户登录钥匙串中的 `Paseo Review Local Code Signing`。公钥证书指纹在 `~/Library/Application Support/Paseo Review Signing/identity.sha1`，该目录不属于部署缓存。系统可能不将本机自签证书列为受信任身份，使用 `node scripts/sign-review-desktop.mjs check` 检查固定身份。避免设置系统根信任。
- 切换前对构建包、切换后对安装包分别执行 `node scripts/sign-review-desktop.mjs verify "$APP"`，其中 `APP` 是目标包的绝对路径。保留主程序及所有 Helper 的标识和证书约束，覆盖时带上已签名的可执行文件与签名目录。前端更新只需同步 `Contents/Resources/app-dist`、`Contents/MacOS/Paseo Review` 和 `Contents/_CodeSignature`。
- 若指纹缺失、证书过期、私钥不可用或签名校验失败，停止切换并保留可用安装。禁止自动创建新身份、改写指纹或退回临时签名（包括 `codesign -s -`）。换证或迁移机器需明确告知用户可能重新触发隐私授权。不要清空系统隐私授权记录。

## 构建与切换

1. 修改前记录当前应用完整路径、版本、bundle ID、关键文件摘要、后台及客户端 PID，并建立本次清理清单，记录本次产生的应用包、构建输出及临时任务目录路径
2. 按改动运行项目要求的检查，构建实际依赖的工作区；只运行相关测试文件，不运行全量测试
3. staging、回滚副本及临时测试环境只用于本次切换窗口，不将完整 `.app`、备份归档、临时缓存或模型副本长期留在构建目录、备份目录或 `tmp/ai/`；创建时即纳入清理清单
4. 切换即用新构建替换固定安装位置的应用，不改变安装路径；切换后确认 `~/.local/bin/paseo` 仍指向安装位置且 `paseo --version` 可用，再验证保留应用的签名、版本、进程启动路径，以及客户端和后台实际运行的功能；编译成功或 PID 变化不能单独证明部署生效
5. 验证成功后立即执行下方旧版本及任务残留清理，再报告部署完成；失败时先恢复可用版本，不能误删唯一可用应用

## 旧版本与重复入口清理

- 默认只保留当前使用的一份应用，不主动长期保留完整旧版本、回滚包、重复构建包或应用别名入口；只有用户明确要求时才保留额外版本
- 逐一核对候选路径及其 `Info.plist` 中的 bundle ID，区分当前应用、旧副本和其他独立产品；不能按名称模糊删除，也不能整体清空 `tmp/ai`
- 检查候选包是否仍被客户端、后台或 supervisor 占用，包括 `lsof` 的映射文件；占用不等于安全删除，先核实资源路径及后续加载依赖，无法安全清理时明确报告尚未完成，不能擅自中断会话
- 删除确认可清理的旧包前，按完整路径注销其 LaunchServices 注册；同时清除已不存在的历史路径注册，不能只处理磁盘上还能找到的副本
- 只处理目标应用的注册，不重置全机 LaunchServices 或 Spotlight 数据库；从注册输出提取路径时去掉末尾的十六进制标记，例如 `(0x76dc)`
- 清理后重新注册当前保留应用；验证本次生成的 staging、backup 和 build 目录中没有额外完整应用包

macOS 使用以下工具核对目标应用，bundle ID 从当前应用读取，不能硬编码为另一个发行版的 ID

```bash
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "旧应用完整路径"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "当前应用完整路径"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -dump
mdfind 'kMDItemCFBundleIdentifier == "实际的 bundle ID"'
```

## 任务与构建残留清理

- 部署验证通过后，按本次清理清单删除构建与验证产生的全部临时残留，包括 `scripts/build-review-desktop.sh` 输出的 `tmp/ai/screenshot-review/`（`build/`、`electron-builder.json` 等），以及本次任务在 `tmp/ai/` 下生成的 `npm-cache`、测试 `paseo-home` 与 `models` 副本、回滚备份归档、调试日志、中间截图和空目录（含本次产生的空 `.tmp/`）
- 只删除本次记录在清单中的路径，不整体清空 `tmp/ai`，不误删其他并行任务文件、用户明确要求保留的产物，以及正常源码和 `node_modules`
- 删除前确认目标路径未被客户端、后台或测试进程占用；若因占用或用户保留要求未能清理，记录具体路径与原因并在交付中说明

## 完成条件

- 文件系统按 bundle ID 扫描，只剩当前这一份完整应用；扫描覆盖系统及用户 Applications 目录、项目构建和备份目录，以及搜索和系统注册发现的其他路径
- LaunchServices 中目标应用只注册当前路径，失效路径也已清除
- Spotlight 查询只返回当前应用；索引尚未更新时继续核实并说明状态，不能宣称搜索入口已清干净
- 本次部署清单中的构建产物与任务残留已清理完成，项目 `tmp/ai/` 中无本次遗留的缓存、测试运行目录、模型副本、备份归档或空目录；未清理项已说明路径与原因
- 当前应用签名有效、关键文件和用户配置未被清理修改，客户端及后台连接正常；未经授权的后台重启次数为零
- 交付说明保留的版本和完整路径、旧版本与任务残留的清理结果、实际验证结果及任何未完成项
