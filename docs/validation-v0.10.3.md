# CIMC Studio 0.10.3 状态响应验收

## 异机报告

受影响的电脑运行 0.10.2。15 秒采样内，健康接口成功 8 次，中位耗时 3 ms。状态接口超时 6 次，另外两次耗时 230 ms 和 1471 ms。两次成功快照均处于运行状态，HCLK 为 168 MHz，诊断为空，指令数从 11,025,728 增至 13,384,512。

## 修复与复测

仿真工作线程与状态和操作请求原先共用无排队保证的可重入锁。线程在繁忙片段结束后会立即竞争锁。本版让已等待的线程按到达顺序进入，保留嵌套复位、挂载镜像和生成完整状态的锁内语义。

Windows 源码环境用原始 DEMO1 HEX 和六根 PD8～PD13 跳线进行四路状态读取压力对照。人为保持连续繁忙片段，模拟快速重新抢占锁的条件。每组 32 次请求全部返回。原锁中位 42.5 ms，最大 84 ms，FIFO 锁中位 18 ms，最大 38 ms。数据在 artifacts/.demo1-20261204/engine-fairness-stress.json。这组测试验证锁排队的影响，受影响电脑的 1.5 秒超时未在本机重现，更新后的异机表现仍待现场复测。

独立进行四轮各 20 秒的常规 Windows HTTP 对照。原锁 356 次状态请求的中位耗时为 49.21 ms，P95 为 171.43 ms。FIFO 锁 426 次请求的中位耗时为 26.05 ms，P95 为 39.34 ms。两组均完成原始 DEMO1 的 168 MHz 流水灯运行，均无 1.5 秒超时。证据见 artifacts/.demo1-0103-independent/normal-http-ab.json。

公开软件版本见 [0.10.3 发行页](https://github.com/Epiphany-Lucky/cimc-simulator/releases/tag/v0.10.3)。

## 发行验收

标签 v0.10.3 对应源码 a0fb983dd791adb01d5e12598264c89407f5a8ac。五份分发文件来自同一 CI，发行草稿和公开版与 CI 产物及 SHA-256 清单逐一核对。[所选 CI](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/47328443477)

Windows 原生安装、便携和 HTML 本地包均运行原始 DEMO1 HEX。原生工作台先完成 32 次并发读取，再并发执行 16 次读取和暂停。这两组状态读取最大 66.4 ms 和 86.7 ms，暂停用时 40.4 ms，恢复后指令继续增长。记录见 artifacts/v0103-ci-wpf.json。

同一 Linux 便携包在 Ubuntu WSL 用原始 DEMO1 完成 89 次状态读取，最长 18.27 ms。六灯完整循环，原 PROJECT1、V2 Bootloader/App、网口及便携启动器的回归均通过。证据见 artifacts/v0103-same-linux-wsl.json。

本机通过内置更新流程从已安装的 0.10.2 升至 0.10.3。下载的 Windows 安装包 SHA-256 为 `997939f076c52c06d3c36976df33a0973b0f692e9462e72883b67b6f2975a60d`。更新沿用原安装目录和卸载注册项，新工作台重启成功，使用原始 DEMO1 的安装版复测通过。记录见 `artifacts/v0103-production-upgrade.json` 和 `artifacts/v0103-snapshot-browser-installed.json`。

Windows 和 Linux 的 GitHub Packages 分发均已重新拉取并核对校验和。GitHub 已清理 6 个旧 Release 附件和 2 个旧 Package 版本。本机已清理并核对 10 个旧构建、包或下载文件及 2 个空下载缓存目录。[Packages 验收](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/47333028512) · [远端清理记录](releases/cleanup-v0.10.3.json)
