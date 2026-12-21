# CIMC Studio V1.0.1 停止基本定时器与 DAC DMA 验收

## 复现

在 Windows 1.0.0 安装版中，V1 和 V2 均通过原始 Keil HEX 复现。固件使用 168 MHz HCLK、TIM6 TRGO 和 DMA1 Stream5 循环驱动 PA4 上的 DAC。停止键接 PA7，恢复键接 PC4。这是此固件的测试接线，可以编辑。

按停止键后，两种板卡都在 `0x080039FA` 中止，诊断为 `TIMER5：未实现的寄存器读取 0x40001020`。反汇编显示，`HAL_TIM_Base_Stop` 正在读取 TIM6 基址加 `0x20` 的 CCER 位置，尚未清除计数使能位，也没有执行下一行的 `HAL_DAC_Stop_DMA`。工作台服务仍能响应。

## 修正范围

工作台的 TIMER5、TIMER6 对应 STM32 的 TIM6、TIM7。HAL 启动时检查 SMCR，停止时检查 CCER。基本定时器没有从模式或输出通道，模型对这两个偏移的读取返回零。写入保留的 CCER 位置和读取其他未支持的地址仍会报错。有输出通道的定时器继续读取实际通道寄存器。

## 测试结果

1. 用同一份 HEX 在两种板卡上分别测试停止两次、恢复，再执行两轮停止与恢复。读取固件内存、TIM6、DAC 和 DMA 状态，确认每次按键之间已扫描到松开。测试未改动固件或任务调度。
2. 停止后，TIM6 的 CEN、DAC 的 EN1 和 DMAEN1、DMA 流的 EN 均为零，计数器和剩余传输量保持不变。恢复后使能位均置位，剩余传输量和输出采样值继续变化。固件的毫秒计数持续推进。
3. 已停止时再次取消 DMA 传输，固件驱动记录 `HAL_DMA_ERROR_NO_XFER`，本例重新启动后清零。该返回状态与 1.0.0 的寄存器访问故障相互独立。
4. 在 Edge 工作台操作 V1，观察 OLED 的 DAC 状态从 1 变为 0 再恢复为 1，停止期间串口继续输出。
5. `tests/test_timers.py`、`tests/test_dma.py`、`tests/test_dac_batch.py` 共 50 项通过。覆盖 TIM6 和 TIM7 的读零行为、无效读写诊断，以及 V1 和 V2 上 DAC 循环 DMA 的停启。串口协议测试另有 12 项通过。

这里记录的是本机软件仿真结果，未做实体开发板电气或时序测试。

## 正式版发行验收

[正式版 v1.0.1](https://github.com/Epiphany-Lucky/cimc-simulator/releases/tag/v1.0.1) 对应提交 [4e742d1](https://github.com/Epiphany-Lucky/cimc-simulator/commit/4e742d12dc6e7840d6a58b34197926f85b730761)。[构建与安装验收](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/50796167447)通过后，[发布工作流](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/50802675581)使用同批五个包生成发行附件，逐项核对 SHA-256。Windows 测试通过 280 项，跳过 10 项 Linux 会话测试。[同一提交的 Ubuntu 测试](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/50796166025)通过全部 290 项。

### 原始固件停启测试

每轮按下停止键，等 TIM6 和 DAC 停止后松开，观察计数器及 DAC 数据保持稳定。随后按恢复键，确认计数器更新且 DAC 采样值继续变化。全程检查固件执行和时钟计数，遇到仿真中止则判定失败。以下为各包的完整停启轮数。

| 运行环境 | V1 | V2 |
| --- | ---: | ---: |
| Windows 正式安装版 | 3 | 3 |
| Windows 便携版 | 3 | 3 |
| Windows HTML 本地包 | 3 | 3 |
| Ubuntu WSL 中的 DEB 文件载荷 | 3 | 3 |
| Ubuntu WSL 中的 Linux 便携版 | 3 | 3 |

以上 30 轮全部通过。Windows 正式安装版另外连续运行了 V1、V2 各 50 轮。每 10 轮在停止后再发一次停止请求，共 10 次。两个板卡模型均持续执行，重复停止期间计数器、更新次数、DAC 输出和保持寄存器均未变化。另在 Edge 中导入两份工程，实测两块板的 OLED 均依次显示 `DAC=1`、`DAC=0`、`DAC=1`。

### 安装与其他回归

- Windows 完成独立测试安装、桌面启动、重装、卸载和用户文件保留测试。本机正式版原位升级后，核对安装位置、程序版本、工作台重启状态、内核文件和定时器源码。
- Linux 两个包的内核与工作台文件一致。Ubuntu 22.04 和 Debian 12 完成安装、固件运行、启动退出及卸载测试。WSL 另验证了 14 个定时器的中断、看门狗、V2 启动、串口、Ping 和中文 UDP 回显。
- HTML 本地包首轮串口测试中，收发字节与预期相同，界面行数为 3，预期为 2。按相同条件重跑通过。等待上一条应答显示后再清屏，追加三次测试均通过。第一次行数差异的原因未确定，本版未修改串口逻辑。

### 应用内升级与旧版清理

本机从 1.0.0 升级到 1.0.1。首次检查时 GitHub 限制了匿名请求，使用已登录的 GitHub CLI 取得公开版本列表，其他步骤由 1.0.0 原版内核源码和界面执行。点击下载并验证了 86,142,610 字节安装器的 SHA-256，安装并重启成功。限流解除后，用未经修改的 1.0.0 便携版内核匿名检查更新，识别到 1.0.1 正式版，四类应用内更新文件的摘要均与发布附件匹配。

[Packages 发布及回拉校验](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/50803439858)通过。远端已移除 1.0.0 的五个安装附件、一份校验清单和两个旧 Packages 版本，保留源码标签、发布公告和验收记录。详见[清理报告](releases/cleanup-v1.0.1.json)。本地删除 8 个已确认的旧分发文件和 2 个空目录后，复查了当前五个发行包的摘要。
